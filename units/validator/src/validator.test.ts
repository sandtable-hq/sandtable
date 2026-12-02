import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import {
  NodeError,
  StackManifestSchema,
  PARTY_HINT,
  SANDTABLE_USERS,
  parseSpec,
  type LedgerApi,
  type LedgerRight,
  type NetworkSpec,
  type NetworkState,
  type NodeAccess,
  type RuntimeDriver,
  type StackManifest,
  type StepContext,
  type StepDef,
  type UnitState,
  type ValidatorUnitSpec,
} from "@sandtable/model";
import { ADMIN_USER, READER_USER, VALIDATOR_OFFSETS, contributeValidator, secretVariable, validatorKind, waitReadyStep } from "./index.ts";

// ---------------------------------------------------------------------------------------------
// Fixtures

// The pinned stack manifest. Contributions do not read it, but every input carries one.
const stack = await (async (): Promise<StackManifest> => {
  const dir = join(import.meta.dirname, "..", "..", "..", "stacks");
  const [name] = (await readdir(dir)).filter((file) => file.endsWith(".json") && !file.endsWith(".qualification.json"));
  return StackManifestSchema.parse(JSON.parse(await readFile(join(dir, name ?? ""), "utf8")));
})();

function specOf(validators: string[]): NetworkSpec {
  const parsed = parseSpec({
    apiVersion: "sandtable/v1",
    name: "t1",
    stack: stack.id,
    runtime: { portBase: 21000 },
    units: [{ id: "global", kind: "sv" }, ...validators.map((id) => ({ id, kind: "validator" }))],
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  return parsed.value;
}

const spec = specOf(["bank-a", "bank-b"]);
const bankA: ValidatorUnitSpec = { id: "bank-a", kind: "validator" };
const at = "2026-11-30T18:00:00.000Z";

function unitState(extra: Partial<UnitState> = {}): UnitState {
  return { instanceId: "u-bank-a", kind: "validator", intent: "running", block: 1, parties: {}, seed: {}, ...extra };
}

function stateWith(units: Record<string, UnitState>): NetworkState {
  return { stateVersion: 1, instanceId: "n-1", createdAt: at, appliedSpecRevision: null, units, departed: [], ready: null };
}

// Node access with just enough behavior for these steps. Methods the steps do not use reject.
class FakeNodes implements NodeAccess {
  issued = 0;
  svReachable = true;
  // Answers of the validator app's readiness, one per call; the last one repeats.
  readyAnswers: (boolean | NodeError)[] = [true];
  participantReady: boolean | NodeError = true;
  participantId = "bank-a::1220abcd";
  operatorParty = "st-banka-1::1220abcd";
  readerRights: LedgerRight[] | null = null;
  calls: string[] = [];

  svApp() {
    return {
      ready: async () => this.svReachable,
      issueOnboardingSecret: async () => {
        if (!this.svReachable) throw new NodeError("unreachable", "connection refused");
        this.issued++;
        return `secret-${this.issued}`;
      },
    };
  }

  scan() {
    return { ready: async () => true, validatorLicenses: async () => [] };
  }

  validatorApp(unit: string) {
    return {
      ready: async () => {
        this.calls.push(`ready ${unit}`);
        const answer = this.readyAnswers.length > 1 ? this.readyAnswers.shift() : this.readyAnswers[0];
        if (answer instanceof NodeError) throw answer;
        return answer ?? false;
      },
      operatorParty: async () => this.operatorParty,
    };
  }

  ledger(unit: string, actor: { userId: string }): LedgerApi {
    this.calls.push(`ledger ${unit} as ${actor.userId}`);
    const methods: Partial<LedgerApi> = {
      ready: async () => {
        if (this.participantReady instanceof NodeError) throw this.participantReady;
        return this.participantReady;
      },
      participantId: async () => this.participantId,
      rights: async (userId) => {
        if (userId !== READER_USER || this.readerRights === null) throw new NodeError("not-found", `user ${userId} not found`, "USER_NOT_FOUND");
        return this.readerRights;
      },
      createUser: async (input) => {
        this.calls.push(`create ${input.id}`);
        if (this.readerRights !== null) return { created: false };
        this.readerRights = [...input.rights];
        return { created: true };
      },
      grantRights: async (_userId, rights) => {
        this.calls.push("grant");
        this.readerRights = [...(this.readerRights ?? []), ...rights];
      },
    };
    return new Proxy(methods, {
      get: (target, key) => (key in target ? target[key as keyof LedgerApi] : () => Promise.reject(new Error(`not faked: ${String(key)}`))),
    }) as LedgerApi;
  }
}

// Unit steps never use the runtime driver.
const driver = new Proxy({}, { get: () => () => Promise.reject(new Error("unit steps do not use the runtime driver")) }) as RuntimeDriver;

function contextOf(state: NetworkState, nodes: NodeAccess, signal = new AbortController().signal): StepContext {
  return {
    spec,
    specDir: "/nonexistent/project",
    stack,
    state,
    rendered: null,
    driver,
    nodes,
    journal: { append: async () => {} },
    operationId: "op-1",
    signal,
    log: () => {},
  };
}

// Runs a step the way the engine does: probe, act if needed, probe again.
async function run(step: StepDef, ctx: StepContext): Promise<"skipped" | "acted"> {
  if ((await step.probe(ctx)) === "done") return "skipped";
  await step.act(ctx);
  assert.equal(await step.probe(ctx), "done", `${step.id} is not done after acting`);
  return "acted";
}

function stepNamed(steps: StepDef[], suffix: string): StepDef {
  const step = steps.find((candidate) => candidate.id.endsWith(suffix));
  assert.ok(step, `no step ending in ${suffix}`);
  return step;
}

// ---------------------------------------------------------------------------------------------
// contribute

test("a validator contributes a participant, a validator app, two databases, and four endpoints", () => {
  const contribution = contributeValidator({ unit: bankA, spec, stack, portBase: 21100, onboardingSecret: "s3cret" });
  assert.deepEqual(contribution.databases, ["participant-bank-a", "validator-bank-a"]);
  assert.deepEqual(
    contribution.ports.map((port) => [port.name, port.host, port.container, port.protocol, port.auth]),
    [
      ["ledger-api", 21101, 21101, "grpc", "token"],
      ["admin-api", 21102, 21102, "grpc", "none"],
      ["validator-api", 21103, 21103, "http", "token"],
      ["json-api", 21175, 21175, "http", "token"],
    ],
  );
  assert.deepEqual(contribution.env, { SANDTABLE_ONBOARDING_SECRET_BANK_A: "s3cret" });
  assert.deepEqual(contribution.additionalConfig, {
    canton: [
      "canton.participants.bank-a.storage.parameters.max-connections = 8",
      "canton.participants.bank-a.parameters.ledger-api-server.indexer.ingestion-parallelism = 2",
    ],
    splice: [],
  });
  assert.equal(contribution.memoryMiB, 300);
  assert.equal(contribution.databaseConnections, 29);
});

test("the secret is referred to by name and never written into a block", () => {
  const contribution = contributeValidator({ unit: bankA, spec, stack, portBase: 21100, onboardingSecret: "s3cret" });
  const text = JSON.stringify([contribution.canton, contribution.splice]);
  assert.ok(!text.includes("s3cret"));
  assert.ok(contribution.splice?.conf.includes("onboarding.secret = ${?SANDTABLE_ONBOARDING_SECRET_BANK_A}"));
  const without = contributeValidator({ unit: bankA, spec, stack, portBase: 21100, onboardingSecret: null });
  assert.deepEqual(without.env, {});
  assert.deepEqual(without.splice, contribution.splice);
});

test("contribute is pure", () => {
  const input = { unit: bankA, spec, stack, portBase: 21100, onboardingSecret: "s" };
  assert.deepEqual(contributeValidator(input), contributeValidator(input));
});

test("the blocks are the ones the spike ran with ten validators, pool sizes aside", () => {
  const contribution = contributeValidator({ unit: bankA, spec, stack, portBase: 21100, onboardingSecret: "s" });
  // From the E12 network's generated canton/app.conf (spike, F14), without the two pool lines, which
  // moved to the additional configuration.
  assert.equal(
    contribution.canton?.conf,
    `canton.participants.bank-a = \${_participant} {
  storage.config.properties.databaseName = "participant-bank-a"
  monitoring.http-health-server.port = 21100
  monitoring.grpc-health-server.port = 21161
  http-ledger-api.port = 21175
  admin-api.port = 21102
  ledger-api.port = 21101
}
`,
  );
  assert.ok(contribution.splice?.conf.includes('validator-party-hint = "st-banka-1"'));
  assert.ok(contribution.splice?.conf.includes('canton-identifier-config.participant = "bank-a"'));
  assert.ok(contribution.splice?.conf.startsWith("canton.validator-apps.bank-a-validator_backend = ${_validator_backend} {"));
  assert.ok(contribution.canton?.authConf.includes('user-management-service.additional-admin-user-id = "ledger-api-user"'));
  assert.ok(contribution.splice?.authConf.includes('validator-wallet-users.0 = "bank-a"'));
});

test("party hints derived from unit ids have upstream's form", () => {
  for (const id of ["bank-a", "asset-issuer-2", "c1", "x"]) {
    const conf = contributeValidator({ unit: { id, kind: "validator" }, spec, stack, portBase: 21100, onboardingSecret: null }).splice?.conf ?? "";
    const hint = /validator-party-hint = "([^"]+)"/.exec(conf)?.[1] ?? "";
    assert.match(hint, PARTY_HINT);
  }
});

test("offsets are unique and inside the block of 100", () => {
  const offsets = Object.values(VALIDATOR_OFFSETS);
  assert.equal(new Set(offsets).size, offsets.length);
  assert.ok(offsets.every((offset) => offset >= 0 && offset < 100));
});

test("secret variables differ for ids that differ", () => {
  assert.equal(secretVariable("bank-a"), "SANDTABLE_ONBOARDING_SECRET_BANK_A");
  assert.notEqual(secretVariable("bank-a"), secretVariable("banka"));
});

test("the users the steps act as are Sandtable's own", () => {
  assert.ok(SANDTABLE_USERS.includes(ADMIN_USER));
  assert.ok(SANDTABLE_USERS.includes(READER_USER));
});

// ---------------------------------------------------------------------------------------------
// join

test("joining prepares by issuing a secret once, and keeps it", async () => {
  const nodes = new FakeNodes();
  const state = stateWith({ "bank-a": unitState() });
  const { prepare } = validatorKind.steps("join", bankA);
  assert.equal(prepare.length, 1);
  const step = stepNamed(prepare, "issue-onboarding-secret");
  assert.equal(step.class, "safe");
  assert.equal(await run(step, contextOf(state, nodes)), "acted");
  assert.equal(state.units["bank-a"]?.onboardingSecret?.value, "secret-1");
  // Resuming: the secret is there, so nothing is issued again.
  assert.equal(await run(step, contextOf(state, nodes)), "skipped");
  await step.act(contextOf(state, nodes));
  assert.equal(nodes.issued, 1);
  assert.equal(state.units["bank-a"]?.onboardingSecret?.value, "secret-1");
});

test("issuing fails clearly when the SV cannot be reached, and records nothing", async () => {
  const nodes = new FakeNodes();
  nodes.svReachable = false;
  const state = stateWith({ "bank-a": unitState() });
  const step = stepNamed(validatorKind.steps("join", bankA).prepare, "issue-onboarding-secret");
  await assert.rejects(step.act(contextOf(state, nodes)), (error) => error instanceof NodeError && error.reason === "unreachable");
  assert.equal(state.units["bank-a"]?.onboardingSecret, undefined);
});

test("a step without its unit in state says what is missing", async () => {
  const step = stepNamed(validatorKind.steps("join", bankA).prepare, "issue-onboarding-secret");
  await assert.rejects(step.act(contextOf(stateWith({}), new FakeNodes())), /state has no entry for bank-a/);
});

test("waiting asks again until the validator app is ready", async () => {
  const nodes = new FakeNodes();
  nodes.readyAnswers = [new NodeError("unreachable", "refused"), false, true];
  const state = stateWith({ "bank-a": unitState({ onboardingSecret: { value: "s", issuedAt: at } }) });
  // A 1 ms poll keeps the test fast. The join's own step polls every 5 s.
  const wait = waitReadyStep("bank-a", 1);
  assert.equal(await wait.probe(contextOf(state, nodes)), "not-done");
  assert.equal(await run(wait, contextOf(state, nodes)), "acted");
  assert.equal(nodes.calls.filter((call) => call === "ready bank-a").length, 4);
});

test("joining settles by waiting, recording the identity, and creating the reader user", async () => {
  const nodes = new FakeNodes();
  const state = stateWith({ "bank-a": unitState({ onboardingSecret: { value: "s", issuedAt: at } }) });
  const { settle } = validatorKind.steps("join", bankA);
  assert.deepEqual(
    settle.map((step) => step.id),
    ["bank-a:wait-ready", "bank-a:record-identity", "bank-a:create-reader-user"],
  );
  assert.ok(settle.every((step) => step.class === "safe"));
  for (const step of settle) await run(step, contextOf(state, nodes));
  assert.deepEqual(state.units["bank-a"]?.identity, { participantId: "bank-a::1220abcd", operatorParty: "st-banka-1::1220abcd" });
  assert.deepEqual(nodes.readerRights, [{ kind: "readAsAnyParty" }]);
  assert.ok(nodes.calls.every((call) => !call.startsWith("ledger") || call.endsWith(`as ${ADMIN_USER}`)));
});

test("waiting stops at the deadline with the last reason", async () => {
  const nodes = new FakeNodes();
  nodes.readyAnswers = [new NodeError("unreachable", "connection refused")];
  const wait = stepNamed(validatorKind.steps("join", bankA).settle, "wait-ready");
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(
    wait.act(contextOf(stateWith({ "bank-a": unitState() }), nodes, controller.signal)),
    /gave up waiting \(unreachable: connection refused\)/,
  );
});

test("an identity that does not belong to the unit is refused", async () => {
  const nodes = new FakeNodes();
  nodes.participantId = "bank-b::1220abcd";
  const state = stateWith({ "bank-a": unitState() });
  const step = stepNamed(validatorKind.steps("join", bankA).settle, "record-identity");
  await assert.rejects(step.act(contextOf(state, nodes)), /not bank-a's/);
  nodes.participantId = "bank-a::1220abcd";
  nodes.operatorParty = "st-bankb-1::1220abcd";
  await assert.rejects(step.act(contextOf(state, nodes)), /expected a party with the hint st-banka-1/);
  assert.equal(state.units["bank-a"]?.identity, undefined);
});

test("the reader user is granted the right when it exists without it", async () => {
  const nodes = new FakeNodes();
  nodes.readerRights = [{ kind: "readAs", party: "alice::1220" }];
  const step = stepNamed(validatorKind.steps("join", bankA).settle, "create-reader-user");
  assert.equal(await run(step, contextOf(stateWith({}), nodes)), "acted");
  assert.ok(nodes.calls.includes("grant"));
  assert.ok(nodes.readerRights.some((right) => right.kind === "readAsAnyParty"));
  // Already there: nothing to do.
  assert.equal(await run(step, contextOf(stateWith({}), nodes)), "skipped");
});

test("the reader user's probe is unknown when the participant cannot be asked", async () => {
  const nodes = new FakeNodes();
  nodes.ledger = () =>
    new Proxy({} as LedgerApi, {
      get: () => () => Promise.reject(new NodeError("unreachable", "refused")),
    });
  const step = stepNamed(validatorKind.steps("join", bankA).settle, "create-reader-user");
  assert.equal(await step.probe(contextOf(stateWith({}), nodes)), "unknown");
});

// ---------------------------------------------------------------------------------------------
// leave and seed

test("leaving forgets the instance and keeps it as departed", async () => {
  const state = stateWith({
    "bank-a": unitState({ onboardingSecret: { value: "s", issuedAt: at }, identity: { participantId: "bank-a::1220abcd", operatorParty: "st-banka-1::1" } }),
  });
  const { prepare, settle } = validatorKind.steps("leave", bankA);
  assert.deepEqual(prepare, []);
  const depart = stepNamed(settle, "depart");
  assert.equal(depart.class, "destructive");
  assert.ok(depart.loses?.includes("onboarding secret"));
  assert.equal(await run(depart, contextOf(state, new FakeNodes())), "acted");
  assert.equal(state.units["bank-a"], undefined);
  assert.equal(state.departed.length, 1);
  assert.deepEqual(
    { ...state.departed[0], removedAt: "" },
    { id: "bank-a", instanceId: "u-bank-a", kind: "validator", participantId: "bank-a::1220abcd", removedAt: "" },
  );
  assert.equal(await run(depart, contextOf(state, new FakeNodes())), "skipped");
});

test("a validator that never got an identity departs without a participant id", async () => {
  const state = stateWith({ "bank-a": unitState() });
  await run(stepNamed(validatorKind.steps("leave", bankA).settle, "depart"), contextOf(state, new FakeNodes()));
  assert.equal("participantId" in (state.departed[0] ?? {}), false);
});

test("seeding allocates parties, hosts them on their other validators, then creates users, then uploads DARs, after the join", () => {
  const { prepare, settle } = validatorKind.steps("seed", bankA);
  assert.deepEqual(prepare, []);
  assert.deepEqual(
    settle.map((step) => [step.id, step.class]),
    [
      ["bank-a:seed-parties", "safe"],
      ["bank-a:seed-hosting", "safe"],
      ["bank-a:seed-users", "safe"],
      ["bank-a:seed-dars", "safe"],
    ],
  );
});

// ---------------------------------------------------------------------------------------------
// probe

function probeContext(state: NetworkState, nodes: NodeAccess) {
  return { spec, state, nodes, signal: new AbortController().signal };
}

test("probe reports running with identity and endpoints from the unit's block", async () => {
  const state = stateWith({
    "bank-a": unitState({ onboardingSecret: { value: "s", issuedAt: at }, identity: { participantId: "bank-a::1", operatorParty: "st-banka-1::1" } }),
  });
  const observation = await validatorKind.probe(bankA, probeContext(state, new FakeNodes()));
  assert.equal(observation.status, "running");
  assert.equal(observation.participantId, "bank-a::1");
  assert.deepEqual(
    observation.endpoints.map((endpoint) => endpoint.address),
    ["127.0.0.1:21101", "127.0.0.1:21102", "http://127.0.0.1:21103", "http://127.0.0.1:21175"],
  );
});

test("probe reports unknown, never absent, when the node cannot be reached", async () => {
  const nodes = new FakeNodes();
  nodes.readyAnswers = [new NodeError("unreachable", "refused")];
  nodes.participantReady = new NodeError("unreachable", "refused");
  const state = stateWith({ "bank-a": unitState({ onboardingSecret: { value: "s", issuedAt: at } }) });
  const observation = await validatorKind.probe(bankA, probeContext(state, nodes));
  assert.equal(observation.status, "unknown");
  assert.match(observation.detail ?? "", /unreachable/);
});

test("probe reports degraded when one part answers and the other does not", async () => {
  const nodes = new FakeNodes();
  nodes.readyAnswers = [false];
  const state = stateWith({ "bank-a": unitState({ onboardingSecret: { value: "s", issuedAt: at } }) });
  const observation = await validatorKind.probe(bankA, probeContext(state, nodes));
  assert.equal(observation.status, "degraded");
  assert.equal(observation.detail, "the validator app is not ready");
});

test("probe reports parked, not created, and not joined from state", async () => {
  const nodes = new FakeNodes();
  assert.equal((await validatorKind.probe(bankA, probeContext(stateWith({}), nodes))).status, "absent");
  const parked = await validatorKind.probe(bankA, probeContext(stateWith({ "bank-a": unitState({ intent: "stopped" }) }), nodes));
  assert.equal(parked.status, "stopped");
  assert.equal(parked.endpoints.length, 4);
  const fresh = await validatorKind.probe(bankA, probeContext(stateWith({ "bank-a": unitState() }), nodes));
  assert.equal(fresh.status, "absent");
  assert.match(fresh.detail ?? "", /no onboarding secret/);
  assert.deepEqual(nodes.calls, []);
});

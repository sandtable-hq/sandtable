import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import {
  ENDPOINT_NAMES,
  NodeError,
  StackManifestSchema,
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
  type SvUnitSpec,
  type UnitState,
} from "@sandtable/model";
import { ADMIN_USER, READER_USER, SV_ENDPOINTS, contributeSv, svKind, waitReadyStep } from "./index.ts";

// The pinned stack manifest. Contributions do not read it, but every input carries one.
const stack = await (async (): Promise<StackManifest> => {
  const dir = join(import.meta.dirname, "..", "..", "..", "stacks");
  const [name] = (await readdir(dir)).filter((file) => file.endsWith(".json") && !file.endsWith(".qualification.json"));
  return StackManifestSchema.parse(JSON.parse(await readFile(join(dir, name ?? ""), "utf8")));
})();

function specOf(): NetworkSpec {
  const parsed = parseSpec({
    apiVersion: "sandtable/v1",
    name: "t1",
    stack: stack.id,
    runtime: { portBase: 21000 },
    units: [
      { id: "global", kind: "sv" },
      { id: "bank-a", kind: "validator" },
    ],
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  return parsed.value;
}

const spec = specOf();
const sv: SvUnitSpec = { id: "global", kind: "sv" };
const at = "2026-11-30T18:00:00.000Z";

function stateWith(units: Record<string, UnitState>): NetworkState {
  return { stateVersion: 1, instanceId: "n-1", createdAt: at, appliedSpecRevision: null, units, departed: [], ready: null };
}

const svState: UnitState = { instanceId: "u-global", kind: "sv", intent: "running", block: 0, parties: {}, seed: {} };

class FakeNodes implements NodeAccess {
  svAnswers: (boolean | NodeError)[] = [true];
  scanReady: boolean | NodeError = true;
  validatorReady: boolean | NodeError = true;
  participantReady: boolean | NodeError = true;
  readerRights: LedgerRight[] | null = null;

  private static answer(value: boolean | NodeError): Promise<boolean> {
    return value instanceof NodeError ? Promise.reject(value) : Promise.resolve(value);
  }

  svApp() {
    return {
      ready: () => FakeNodes.answer((this.svAnswers.length > 1 ? this.svAnswers.shift() : this.svAnswers[0]) ?? false),
      issueOnboardingSecret: async () => "secret",
    };
  }

  scan() {
    return { ready: () => FakeNodes.answer(this.scanReady), validatorLicenses: async () => [] };
  }

  validatorApp(_unit: string) {
    return { ready: () => FakeNodes.answer(this.validatorReady), operatorParty: async () => "sv::1220abcd" };
  }

  ledger(_unit: string, _actor: { userId: string }): LedgerApi {
    const methods: Partial<LedgerApi> = {
      ready: () => FakeNodes.answer(this.participantReady),
      participantId: async () => "sv::1220abcd",
      rights: async (userId) => {
        if (this.readerRights === null) throw new NodeError("not-found", `user ${userId} not found`);
        return this.readerRights;
      },
      createUser: async (input) => {
        if (this.readerRights !== null) return { created: false };
        this.readerRights = [...input.rights];
        return { created: true };
      },
      grantRights: async (_userId, rights) => {
        this.readerRights = [...(this.readerRights ?? []), ...rights];
      },
    };
    return new Proxy(methods, {
      get: (target, key) => (key in target ? target[key as keyof LedgerApi] : () => Promise.reject(new Error(`not faked: ${String(key)}`))),
    }) as LedgerApi;
  }
}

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

async function run(step: StepDef, ctx: StepContext): Promise<"skipped" | "acted"> {
  if ((await step.probe(ctx)) === "done") return "skipped";
  await step.act(ctx);
  assert.equal(await step.probe(ctx), "done", `${step.id} is not done after acting`);
  return "acted";
}

test("the SV contributes only where upstream's nodes are published, and smaller pools", () => {
  const contribution = contributeSv({ unit: sv, spec, stack, portBase: 21000, onboardingSecret: null });
  assert.equal(contribution.canton, null);
  assert.equal(contribution.splice, null);
  assert.deepEqual(contribution.databases, []);
  assert.deepEqual(contribution.env, {});
  assert.deepEqual(contribution.additionalConfig.canton, [
    "canton.participants.sv.storage.parameters.max-connections = 16",
    "canton.participants.sv.parameters.ledger-api-server.indexer.ingestion-parallelism = 4",
  ]);
  assert.equal(contribution.memoryMiB, 4200);
  assert.equal(contribution.databaseConnections, 227);
});

test("the SV's ports are the spike's: block 0, upstream's numbers inside", () => {
  const contribution = contributeSv({ unit: sv, spec, stack, portBase: 21000, onboardingSecret: null });
  const published = Object.fromEntries(contribution.ports.map((port) => [port.name, `${port.host}:${port.container}`]));
  // From the E12 network's overlay (spike, F14).
  assert.deepEqual(published, {
    [ENDPOINT_NAMES.ledgerApi]: "21001:4901",
    [ENDPOINT_NAMES.adminApi]: "21002:4902",
    [ENDPOINT_NAMES.jsonApi]: "21075:4975",
    "sequencer-public-api": "21008:5008",
    "sequencer-admin-api": "21009:5009",
    "mediator-admin-api": "21007:5007",
    [ENDPOINT_NAMES.scanApi]: "21012:5012",
    [ENDPOINT_NAMES.svApi]: "21014:5014",
    [ENDPOINT_NAMES.validatorApi]: "21003:4903",
    "web-ui": "21080:4000",
  });
  const offsets = SV_ENDPOINTS.map((endpoint) => endpoint.offset);
  assert.equal(new Set(offsets).size, offsets.length);
  assert.ok(offsets.every((offset) => offset >= 0 && offset < 100));
});

test("joining the SV prepares nothing and settles by waiting, recording, and creating the reader", async () => {
  const nodes = new FakeNodes();
  const state = stateWith({ global: { ...svState } });
  const steps = svKind.steps("join", sv);
  assert.deepEqual(steps.prepare, []);
  assert.deepEqual(
    steps.settle.map((step) => step.id),
    ["global:wait-ready", "global:record-identity", "global:create-reader-user"],
  );
  for (const step of steps.settle) await run(step, contextOf(state, nodes));
  assert.deepEqual(state.units.global?.identity, { participantId: "sv::1220abcd", operatorParty: "sv::1220abcd" });
  assert.deepEqual(nodes.readerRights, [{ kind: "readAsAnyParty" }]);
});

test("the SV's wait asks again until the SV app and Scan answer", async () => {
  const nodes = new FakeNodes();
  nodes.svAnswers = [new NodeError("unreachable", "refused"), false, true];
  const wait = waitReadyStep("global", 1);
  assert.equal(await run(wait, contextOf(stateWith({ global: { ...svState } }), nodes)), "acted");
});

test("the SV's wait gives up at the deadline and names what it waited for", async () => {
  const nodes = new FakeNodes();
  nodes.scanReady = false;
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(waitReadyStep("global", 5).act(contextOf(stateWith({}), nodes, controller.signal)), /gave up waiting for Scan/);
});

test("the SV cannot leave, and has no seed steps yet", () => {
  assert.throws(() => svKind.steps("leave", sv), /cannot leave/);
  assert.deepEqual(svKind.steps("seed", sv), { prepare: [], settle: [] });
});

test("probe: running, degraded, and unknown, never absent for a node that does not answer", async () => {
  const state = stateWith({ global: { ...svState } });
  const nodes = new FakeNodes();
  const ctx = { spec, state, nodes, signal: new AbortController().signal };
  const running = await svKind.probe(sv, ctx);
  assert.equal(running.status, "running");
  assert.ok(running.endpoints.some((endpoint) => endpoint.address === "http://127.0.0.1:21012"));
  nodes.scanReady = false;
  assert.equal((await svKind.probe(sv, ctx)).status, "degraded");
  const down = new NodeError("unreachable", "refused");
  nodes.svAnswers = [down];
  nodes.scanReady = down;
  nodes.validatorReady = down;
  nodes.participantReady = down;
  const unknown = await svKind.probe(sv, ctx);
  assert.equal(unknown.status, "unknown");
  assert.equal((await svKind.probe(sv, { ...ctx, state: stateWith({}) })).status, "absent");
});

test("the users the steps act as are Sandtable's own", () => {
  assert.ok(SANDTABLE_USERS.includes(ADMIN_USER));
  assert.ok(SANDTABLE_USERS.includes(READER_USER));
});

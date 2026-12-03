import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  parseSpec,
  type NetworkSpec,
  type NetworkState,
  type NodeAccess,
  type RuntimeDriver,
  type StackManifest,
  type StepContext,
  type StepDef,
} from "@sandtable/model";
import { FakeNodeAccess } from "@sandtable/testkit";
import { darFingerprint, partyFingerprint, seedDarsStep, seedPartiesStep, seedUsersStep } from "./index.ts";

const dirs: string[] = [];
after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function darFile(content: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "st-seed-"));
  dirs.push(dir);
  const path = join(dir, "app-1.0.0.dar");
  await writeFile(path, content);
  return path;
}

function specWith(seed: unknown): NetworkSpec {
  const parsed = parseSpec({
    apiVersion: "sandtable/v1",
    name: "seeded",
    stack: "s",
    units: [
      { id: "global", kind: "sv" },
      { id: "bank-a", kind: "validator" },
    ],
    seed,
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  return parsed.value;
}

function stateOf(): NetworkState {
  return {
    stateVersion: 1,
    instanceId: "n",
    createdAt: "2026-11-30T10:00:00.000Z",
    appliedSpecRevision: null,
    units: { "bank-a": { instanceId: "u", kind: "validator", intent: "running", block: 1, parties: {}, seed: {} } },
    departed: [],
    ready: null,
  };
}

function contextOf(spec: NetworkSpec, state: NetworkState, nodes: NodeAccess, specDir = "/nonexistent/project"): StepContext {
  return {
    spec,
    specDir,
    stack: {} as StackManifest,
    state,
    rendered: null,
    driver: {} as RuntimeDriver,
    nodes,
    journal: { append: async () => undefined },
    operationId: "op",
    signal: new AbortController().signal,
    log: () => undefined,
  };
}

async function run(step: StepDef, ctx: StepContext): Promise<"skipped" | "acted"> {
  if ((await step.probe(ctx)) === "done") return "skipped";
  await step.act(ctx);
  assert.equal(await step.probe(ctx), "done", `${step.id} is done after it acted`);
  return "acted";
}

function world(): FakeNodeAccess {
  const nodes = new FakeNodeAccess({ sv: "global" });
  nodes.addValidator("bank-a");
  return nodes;
}

test("parties are allocated with the alias as hint and recorded; running again changes nothing", async () => {
  const nodes = world();
  const spec = specWith({
    parties: [
      { alias: "alice", on: "bank-a" },
      { alias: "bob", on: "bank-a" },
    ],
  });
  const state = stateOf();
  assert.equal(await run(seedPartiesStep("bank-a"), contextOf(spec, state, nodes)), "acted");
  const unit = state.units["bank-a"];
  assert.ok(unit !== undefined);
  assert.ok(unit.parties["alice"]?.startsWith("alice::"));
  assert.ok(unit.parties["bob"]?.startsWith("bob::"));
  assert.deepEqual(Object.keys(unit.seed), ["party:alice", "party:bob"]);
  assert.equal(unit.seed["party:alice"]?.fingerprint, await partyFingerprint({ alias: "alice", on: "bank-a" }));
  assert.equal(unit.seed["party:alice"]?.status, "done");

  const calls = nodes.callLog().length;
  assert.equal(await run(seedPartiesStep("bank-a"), contextOf(spec, state, nodes)), "skipped");
  assert.equal(nodes.callLog().length, calls, "a rerun asks nothing of the node");
});

test("Sandtable's admin user can act as every seed party on its validator, so the command form can submit", async () => {
  const nodes = world();
  const spec = specWith({ parties: [{ alias: "alice", on: "bank-a" }] });
  const state = stateOf();
  await run(seedPartiesStep("bank-a"), contextOf(spec, state, nodes));
  const alice = state.units["bank-a"]!.parties["alice"]!;
  const admin = nodes.ledger("bank-a", { userId: "ledger-api-user" });
  assert.deepEqual(
    (await admin.rights("ledger-api-user")).filter((right) => right.kind === "actAs"),
    [{ kind: "actAs", party: alice }],
  );
  // The fake checks rights as the node does: the admin right alone does not let it submit.
  const update = await admin.submit({
    actAs: [alice],
    readAs: [],
    synchronizerId: null,
    commandId: "c1",
    commands: [{ kind: "create", templateId: "pkg:Main:Asset", arguments: { owner: alice } }],
  });
  assert.equal(update.header.kind, "transaction");
});

test("a party found already allocated gets the admin user's act-as right when it lacks it, once", async () => {
  const nodes = world();
  const earlier = nodes.allocate("bank-a", "alice");
  const state = stateOf();
  const admin = nodes.ledger("bank-a", { userId: "ledger-api-user" });
  await assert.rejects(
    admin.submit({
      actAs: [earlier],
      readAs: [],
      synchronizerId: null,
      commandId: "c0",
      commands: [{ kind: "create", templateId: "pkg:Main:Asset", arguments: { owner: earlier } }],
    }),
    /cannot act as/,
  );
  await run(seedPartiesStep("bank-a"), contextOf(specWith({ parties: [{ alias: "alice", on: "bank-a" }] }), state, nodes));
  assert.deepEqual(
    (await admin.rights("ledger-api-user")).filter((right) => right.kind === "actAs"),
    [{ kind: "actAs", party: earlier }],
  );
  // The entry changes, so the step runs again: the right is there, and nothing is granted twice.
  await run(seedPartiesStep("bank-a"), contextOf(specWith({ parties: [{ alias: "alice", on: "bank-a", permission: "submission" }] }), state, nodes));
  assert.equal(nodes.callLog().filter((call) => call.endsWith("grantRights")).length, 1);
});

test("a party allocated before a crash is found by its hint, never allocated twice", async () => {
  const nodes = world();
  const earlier = nodes.allocate("bank-a", "alice");
  const spec = specWith({ parties: [{ alias: "alice", on: "bank-a" }] });
  const state = stateOf();
  // The fake refuses a second allocation with the same hint, as Canton does.
  assert.equal(await run(seedPartiesStep("bank-a"), contextOf(spec, state, nodes)), "acted");
  assert.equal(state.units["bank-a"]?.parties["alice"], earlier);
  assert.ok(!nodes.callLog().some((call) => call.includes("allocateParty")));
});

test("users get their rights with aliases resolved on the unit; an edited entry is applied again", async () => {
  const nodes = world();
  const state = stateOf();
  const first = specWith({ parties: [{ alias: "alice", on: "bank-a" }], users: [{ id: "alice-app", on: "bank-a", rights: [{ actAs: "alice" }] }] });
  await run(seedPartiesStep("bank-a"), contextOf(first, state, nodes));
  assert.equal(await run(seedUsersStep("bank-a"), contextOf(first, state, nodes)), "acted");
  const alice = state.units["bank-a"]?.parties["alice"] ?? "";
  const ledger = nodes.ledger("bank-a", { userId: "ledger-api-user" });
  assert.deepEqual(await ledger.rights("alice-app"), [{ kind: "actAs", party: alice }]);
  assert.equal(await run(seedUsersStep("bank-a"), contextOf(first, state, nodes)), "skipped");

  const edited = specWith({
    parties: [{ alias: "alice", on: "bank-a" }],
    users: [{ id: "alice-app", on: "bank-a", rights: [{ actAs: "alice" }, { readAsAnyParty: true }] }],
  });
  assert.equal(await run(seedUsersStep("bank-a"), contextOf(edited, state, nodes)), "acted");
  assert.deepEqual((await ledger.rights("alice-app")).map((right) => right.kind).sort(), ["actAs", "readAsAnyParty"]);
});

test("a user's primary party is set when it is created, and on a user that exists, from the alias on the unit", async () => {
  const nodes = world();
  const state = stateOf();
  const parties = [
    { alias: "alice", on: "bank-a" },
    { alias: "carol", on: "bank-a" },
  ];
  const spec = specWith({ parties, users: [{ id: "alice-app", on: "bank-a", rights: [{ actAs: "alice" }], primaryParty: "alice" }] });
  await run(seedPartiesStep("bank-a"), contextOf(spec, state, nodes));
  const alice = state.units["bank-a"]?.parties["alice"] ?? "";
  const carol = state.units["bank-a"]?.parties["carol"] ?? "";
  assert.equal(await run(seedUsersStep("bank-a"), contextOf(spec, state, nodes)), "acted");
  const ledger = nodes.ledger("bank-a", { userId: "ledger-api-user" });
  const primaryOf = async (id: string): Promise<string | null | undefined> => (await ledger.users()).find((user) => user.id === id)?.primaryParty;
  assert.equal(await primaryOf("alice-app"), alice);
  assert.ok(!nodes.callLog().includes("ledger bank-a setPrimaryParty"), "set when created");

  // An existing user without one, and an edited entry: both get the spec's primary party.
  nodes.createUser("bank-a", "ops", []);
  const edited = specWith({
    parties,
    users: [
      { id: "alice-app", on: "bank-a", rights: [{ actAs: "alice" }], primaryParty: "carol" },
      { id: "ops", on: "bank-a", rights: [], primaryParty: "alice" },
    ],
  });
  const logs: string[] = [];
  assert.equal(await run(seedUsersStep("bank-a"), { ...contextOf(edited, state, nodes), log: (line) => logs.push(line) }), "acted");
  assert.equal(await primaryOf("alice-app"), carol);
  assert.equal(await primaryOf("ops"), alice);
  assert.ok(logs.some((line) => line.includes(`set the primary party of alice-app on bank-a to carol, it was ${alice}`)));
  // Already right: nothing is set again.
  const sets = nodes.callLog().filter((line) => line === "ledger bank-a setPrimaryParty").length;
  delete state.units["bank-a"]?.seed["user:ops"];
  assert.equal(await run(seedUsersStep("bank-a"), contextOf(edited, state, nodes)), "acted");
  assert.equal(nodes.callLog().filter((line) => line === "ledger bank-a setPrimaryParty").length, sets);
});

test("a user whose party is not allocated fails and is recorded as failed", async () => {
  const nodes = world();
  const state = stateOf();
  const spec = specWith({ parties: [{ alias: "alice", on: "bank-a" }], users: [{ id: "alice-app", on: "bank-a", rights: [{ actAs: "alice" }] }] });
  await assert.rejects(seedUsersStep("bank-a").act(contextOf(spec, state, nodes)), /alice-app: the party "alice" is not allocated/);
  assert.equal(state.units["bank-a"]?.seed["user:alice-app"]?.status, "failed");
  assert.match(state.units["bank-a"]?.seed["user:alice-app"]?.detail ?? "", /not allocated/);
});

test("DARs are uploaded with vetting, fingerprinted by their bytes, and uploaded again when they change", async () => {
  const nodes = world();
  const state = stateOf();
  const path = await darFile("first build");
  const spec = specWith({ dars: [{ path, on: ["bank-a"] }] });
  assert.equal(await run(seedDarsStep("bank-a"), contextOf(spec, state, nodes)), "acted");
  assert.equal(state.units["bank-a"]?.seed[`dar:${path}`]?.fingerprint, darFingerprint(new TextEncoder().encode("first build")));
  const ledger = nodes.ledger("bank-a", { userId: "ledger-api-user" });
  assert.equal((await ledger.packages()).length, 1);
  const vetting = await ledger.vetting();
  assert.ok(vetting.some((entry) => entry.participantId.startsWith("bank-a::") && entry.packages.length === 1));
  assert.equal(await run(seedDarsStep("bank-a"), contextOf(spec, state, nodes)), "skipped");

  await writeFile(path, "second build");
  assert.equal(await run(seedDarsStep("bank-a"), contextOf(spec, state, nodes)), "acted");
  assert.equal((await ledger.packages()).length, 2);
});

test("a DAR path is kept as the spec writes it, relative to the spec's folder, and read from that folder", async () => {
  const nodes = world();
  const state = stateOf();
  const project = async (): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "st-seed-project-"));
    dirs.push(dir);
    await mkdir(join(dir, "dist"));
    await writeFile(join(dir, "dist", "app.dar"), "relative build");
    return dir;
  };
  const specDir = await project();
  const spec = specWith({ dars: [{ path: "./dist/app.dar", on: ["bank-a"] }] });
  assert.equal(await run(seedDarsStep("bank-a"), contextOf(spec, state, nodes, specDir)), "acted");
  assert.deepEqual(Object.keys(state.units["bank-a"]?.seed ?? {}), ["dar:./dist/app.dar"]);
  // The same checkout in another folder has the same record, so nothing is uploaded again.
  assert.equal(await seedDarsStep("bank-a").probe(contextOf(spec, state, nodes, await project())), "done");
  // A folder without the file makes the probe unknown, never done.
  assert.equal(await seedDarsStep("bank-a").probe(contextOf(spec, state, nodes, "/nonexistent/project")), "unknown");
});

test("a DAR recorded under its resolved path before keeps its record under the spec's path, without a second upload", async () => {
  const nodes = world();
  const state = stateOf();
  const path = await darFile("old record");
  const specDir = join(path, "..");
  const unit = state.units["bank-a"];
  assert.ok(unit !== undefined);
  unit.seed[`dar:${path}`] = { status: "done", fingerprint: darFingerprint(new TextEncoder().encode("old record")), at: "2026-11-30T10:00:00.000Z" };
  const spec = specWith({ dars: [{ path: "app-1.0.0.dar", on: ["bank-a"] }] });
  const logs: string[] = [];
  assert.equal(await run(seedDarsStep("bank-a"), { ...contextOf(spec, state, nodes, specDir), log: (message) => logs.push(message) }), "acted");
  assert.deepEqual(Object.keys(unit.seed), ["dar:app-1.0.0.dar"]);
  assert.equal(unit.seed["dar:app-1.0.0.dar"]?.at, "2026-11-30T10:00:00.000Z");
  assert.equal((await nodes.ledger("bank-a", { userId: "ledger-api-user" }).packages()).length, 0, "not uploaded again");
  assert.match(logs.join("\n"), /already uploaded/);
});

test("a DAR that cannot be read makes the probe unknown and the step fail", async () => {
  const nodes = world();
  const state = stateOf();
  const spec = specWith({ dars: [{ path: join(tmpdir(), "no-such-file.dar"), on: ["bank-a"] }] });
  assert.equal(await seedDarsStep("bank-a").probe(contextOf(spec, state, nodes)), "unknown");
  await assert.rejects(seedDarsStep("bank-a").act(contextOf(spec, state, nodes)), /1 of bank-a's DARs failed/);
});

test("a DAR named by URL is read from its checked copy and keyed by its URL; one whose sha256 differs from the spec's is not uploaded", async () => {
  const nodes = world();
  const state = stateOf();
  const specDir = await mkdtemp(join(tmpdir(), "st-seed-project-"));
  dirs.push(specDir);
  const bytes = new TextEncoder().encode("downloaded build");
  const sha256 = darFingerprint(bytes);
  await mkdir(join(specDir, ".sandtable", "_downloads"), { recursive: true });
  await writeFile(join(specDir, ".sandtable", "_downloads", `${sha256}.dar`), bytes);
  const url = "https://example.com/app-1.0.0.dar";
  const spec = specWith({ dars: [{ url, sha256, on: ["bank-a"] }] });
  assert.equal(await run(seedDarsStep("bank-a"), contextOf(spec, state, nodes, specDir)), "acted");
  assert.deepEqual(Object.keys(state.units["bank-a"]?.seed ?? {}), [`dar:${url}`]);
  const ledger = nodes.ledger("bank-a", { userId: "ledger-api-user" });
  assert.equal((await ledger.packages()).length, 1);

  await writeFile(join(specDir, "app.dar"), "another build");
  const wrong = specWith({ dars: [{ path: "./app.dar", sha256: "f".repeat(64), on: ["bank-a"] }] });
  await assert.rejects(seedDarsStep("bank-a").act(contextOf(wrong, state, nodes, specDir)), /1 of bank-a's DARs failed/);
  assert.match(state.units["bank-a"]?.seed["dar:./app.dar"]?.detail ?? "", /but the spec says f{64}\. It was not uploaded/);
  assert.equal((await ledger.packages()).length, 1, "not uploaded");
});

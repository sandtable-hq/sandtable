// `sandtable destroy`, `sandtable destroy --orphaned`, and `sandtable list`: deleting a network through
// its daemon, started for as long as it takes, and finding Sandtable's networks by what Docker holds.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { DiscoveredProject } from "@sandtable/model";
import { networkPaths } from "@sandtable/store";
import { EXIT, runCli, type CliIo } from "../src/index.ts";
import { formatBytes, machineNetworks, type MachineDocker } from "../src/networks.ts";
import { SPEC, harness, type Harness } from "../../../packages/services/test/fakes.ts";
import { start } from "./starting.ts";

const cleanups: (() => Promise<void>)[] = [];
after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

async function project(): Promise<Harness> {
  const h = await harness(SPEC);
  cleanups.push(() => h.cleanup());
  return h;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

test("destroy: asks for the network's name, deletes it through a daemon it starts, and removes its folder", { timeout: 120_000 }, async () => {
  const h = await project();
  const up = await start(h, ["start", h.dir, "--yes"]);
  assert.equal(up.code, EXIT.ok, `${up.out}\n${up.err}`);
  const paths = networkPaths(h.dir, "demo");
  assert.ok(await exists(paths.state));
  // Its containers prove they are this network's, by its instance id, as Sandtable labels them.
  const { instanceId } = JSON.parse(await readFile(paths.state, "utf8")) as { instanceId: string };
  h.world.containerLabels = { "sandtable.instance": instanceId };

  // A wrong name deletes nothing, and the plan does not wait for an approval.
  const refused = await start(h, ["destroy", h.dir], { ask: "not-demo" });
  assert.equal(refused.code, EXIT.failed, `${refused.out}\n${refused.err}`);
  assert.match(refused.out, /Destroy the network/);
  assert.match(refused.out, /This deletes:[\s\S]*ledger data, parties, users, and keys/);
  assert.match(refused.out, /Nothing was deleted\./);
  assert.deepEqual(h.world.downs, []);
  assert.ok(await exists(paths.state));
  assert.equal(refused.stopped, refused.started, "the daemon it started is stopped");

  const destroyed = await start(h, ["destroy", h.dir], { ask: "demo" });
  assert.equal(destroyed.code, EXIT.ok, `${destroyed.out}\n${destroyed.err}`);
  assert.match(destroyed.out, /Starting Sandtable for network demo/);
  assert.match(destroyed.out, /done\s+network\/destroy/);
  assert.match(destroyed.out, new RegExp(`Removed ${paths.dir.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}\\.`));
  assert.deepEqual(h.world.downs, [true]);
  assert.equal([destroyed.started, destroyed.stopped].join(), "1,1");
  assert.equal(await exists(paths.dir), false);
  // The spec is the person's, and stays.
  assert.ok(await exists(join(h.dir, "sandtable.json")));

  const again = await start(h, ["destroy", h.dir, "--yes"]);
  assert.equal(again.code, EXIT.ok);
  assert.match(again.out, /Sandtable records no network demo in .*: it was never created here, or it was destroyed already/);
  assert.equal(again.started, 0);
});

test("destroy --orphaned takes no folder", async () => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(["destroy", "--orphaned", "somewhere"], {
    cwd: tmpdir(),
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    fetch: () => Promise.reject(new Error("no daemon")),
    features: [],
    sleep: async () => undefined,
  });
  assert.equal(code, EXIT.usage);
  assert.match(err.join("\n"), /destroy --orphaned takes no folder/);
});

// ---------------------------------------------------------------------------------------------
// list and destroy --orphaned, on a fake Docker and folders in a temporary directory

const container = (project: string, labels: Record<string, string>, state = "exited"): DiscoveredProject["containers"][number] => ({
  name: `${project}-canton`,
  service: "canton",
  id: `${project}-id`,
  state: state as "exited",
  exitCode: 0,
  startedAt: "2026-12-01T10:00:00Z",
  health: null,
  labels,
});

interface Machine {
  docker: MachineDocker & { removed: string[] };
  dir: string;
}

// A machine's networks: one whose folder still has it, one running, one whose spec has another file
// name, one for each way a folder loses it, volumes nothing says the owner of, another tool's project
// whose name happens to start with st-, and an orphan whose project also holds another tool's
// container.
async function machine(): Promise<Machine> {
  const dir = await mkdtemp(join(tmpdir(), "st-machine-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  // `spec`: the spec's file name, sandtable.json unless given, or false for none.
  const folder = async (name: string, options: { spec?: string | false; state?: string | null } = {}): Promise<string> => {
    const root = join(dir, name);
    const stateDir = join(root, ".sandtable", name);
    await mkdir(stateDir, { recursive: true });
    if (options.spec !== false) await writeFile(join(root, options.spec ?? "sandtable.json"), JSON.stringify({ apiVersion: "sandtable/v1", name }));
    if (options.state !== null) await writeFile(join(stateDir, "state.json"), JSON.stringify({ instanceId: options.state ?? `net-${name}` }));
    return stateDir;
  };
  const labelsOf = (name: string, stateDir: string) => ({ "sandtable.network": name, "sandtable.instance": `net-${name}`, "sandtable.dir": stateDir });
  const kept = await folder("kept");
  const running = await folder("running");
  const noSpec = await folder("nospec", { spec: false });
  const noState = await folder("nostate", { state: null });
  const taken = await folder("taken", { state: "net-someone-else" });
  const custom = await folder("custom", { spec: "my-network.json" });
  const mixed = await folder("mixed", { spec: false });
  const foreign = (project: string): DiscoveredProject["containers"][number] => ({
    ...container(project, {}),
    name: `${project}-app`,
    id: `${project}-app-id`,
  });
  const gone = join(dir, "gone", ".sandtable", "gone");
  let projects: DiscoveredProject[] = [
    { project: "st-kept", containers: [container("st-kept", labelsOf("kept", kept))], networks: ["st-kept"], volumes: ["st-kept_postgres"] },
    { project: "st-running", containers: [container("st-running", labelsOf("running", running), "running")], networks: [], volumes: ["st-running_postgres"] },
    { project: "st-nospec", containers: [container("st-nospec", labelsOf("nospec", noSpec))], networks: [], volumes: ["st-nospec_postgres"] },
    { project: "st-nostate", containers: [container("st-nostate", labelsOf("nostate", noState))], networks: [], volumes: [] },
    { project: "st-taken", containers: [container("st-taken", labelsOf("taken", taken))], networks: [], volumes: [] },
    { project: "st-gone", containers: [container("st-gone", labelsOf("gone", gone))], networks: ["st-gone"], volumes: ["st-gone_postgres"] },
    { project: "st-mystery", containers: [], networks: [], volumes: ["st-mystery_postgres"] },
    { project: "st-custom", containers: [container("st-custom", labelsOf("custom", custom))], networks: [], volumes: [] },
    { project: "st-other", containers: [foreign("st-other")], networks: ["st-other"], volumes: ["st-other_data"] },
    { project: "st-mixed", containers: [container("st-mixed", labelsOf("mixed", mixed)), foreign("st-mixed")], networks: [], volumes: [] },
  ];
  const removed: string[] = [];
  return {
    dir,
    docker: {
      removed,
      listProjects: async (prefix) => projects.filter((item) => item.project.startsWith(prefix)),
      volumeSizes: async () => ({ "st-kept_postgres": 772_100_000, "st-running_postgres": 500_000_000, "st-gone_postgres": 1_200_000_000 }),
      removeDiscovered: async (found) => {
        removed.push(found.project);
        projects = projects.filter((item) => item.project !== found.project);
      },
    },
  };
}

async function cli(argv: string[], docker: MachineDocker, ask?: string): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = {
    cwd: tmpdir(),
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    fetch: () => Promise.reject(new Error("list and --orphaned call no daemon")),
    features: [],
    sleep: async () => undefined,
    docker,
    ...(ask === undefined ? {} : { ask: async () => ask }),
  };
  const code = await runCli(argv, io);
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("a network is orphaned only for a reason: its folder or state is gone, the folder records another, or has no spec", async () => {
  const { docker } = await machine();
  const found = new Map((await machineNetworks(docker)).map((network) => [network.network, network]));
  assert.equal(found.get("kept")?.orphaned, null);
  assert.equal(found.get("running")?.orphaned, null);
  assert.match(found.get("gone")?.orphaned ?? "", /its folder .*gone\/\.sandtable\/gone is gone/);
  assert.match(found.get("nostate")?.orphaned ?? "", /state\.json is gone, so Sandtable no longer records it there/);
  assert.match(found.get("taken")?.orphaned ?? "", /now records another network, net-someone-else/);
  assert.match(found.get("nospec")?.orphaned ?? "", /has no spec that names network nospec/);
  // A spec of another file name, as `sandtable start my-network.json` takes, still has it.
  assert.equal(found.get("custom")?.orphaned, null);
  // Another tool's project, whatever its name: not Sandtable's, so not listed at all.
  assert.equal(found.has("other"), false);
  // An orphan that shares its project with a container that is not Sandtable's.
  assert.deepEqual([found.get("mixed")?.orphaned !== null, found.get("mixed")?.unlabeled], [true, ["st-mixed-app"]]);
  // Only volumes: nothing says whose they are, so it is never taken for an orphan.
  assert.deepEqual([found.get("mystery")?.ownerUnknown, found.get("mystery")?.orphaned], [true, null]);
  assert.deepEqual(found.get("kept")?.volumes, [{ name: "st-kept_postgres", bytes: 772_100_000 }]);
  // A volume Docker did not size is unknown, never zero.
  assert.deepEqual(found.get("nospec")?.volumes, [{ name: "st-nospec_postgres", bytes: null }]);
  assert.deepEqual([formatBytes(772_100_000), formatBytes(1_200_000_000), formatBytes(512)], ["772 MB", "1.2 GB", "512 B"]);
});

test("list: every network with its status, volumes, and folder, and what is orphaned", async () => {
  const { docker, dir } = await machine();
  const listed = await cli(["list"], docker);
  assert.equal(listed.code, EXIT.ok, listed.err);
  assert.match(listed.out, /^NETWORK\s+STATUS\s+VOLUMES\s+FOLDER$/m);
  assert.match(listed.out, new RegExp(`^kept\\s+stopped\\s+772 MB\\s+${dir}/kept$`, "m"));
  assert.match(listed.out, /^running\s+running\s+500 MB/m);
  assert.match(listed.out, /^gone\s+stopped\s+1\.2 GB\s+.*\(orphaned: its folder .* is gone\)$/m);
  assert.match(listed.out, /^mystery\s+no containers\s+unknown\s+unknown\s+\(owner unknown: no container says whose it is\)$/m);
  assert.match(listed.out, /^custom\s+stopped\s+0 B\s+\S+\/custom$/m);
  assert.match(listed.out, /^mixed\s+.*\(orphaned: .*has no spec that names network mixed; with containers that are not Sandtable's: st-mixed-app\)$/m);
  assert.doesNotMatch(listed.out, /^other\s/m);
  // The mixed orphan is not among those --orphaned deletes.
  assert.match(listed.out, /9 networks\. sandtable down <folder> stops one .* sandtable destroy --orphaned deletes the 4 orphaned\./);
  const json = await cli(["list", "--json"], docker);
  const networks = JSON.parse(json.out) as { network: string; discovered?: unknown }[];
  assert.equal(networks.length, 9);
  assert.equal(networks[0]?.discovered, undefined);
});

test("destroy --orphaned: lists what it deletes, deletes only orphans after the person agrees, and checks they are gone", async () => {
  const { docker } = await machine();
  // Nobody to ask and no --yes: nothing is deleted.
  const unasked = await cli(["destroy", "--orphaned"], docker);
  assert.equal(unasked.code, EXIT.failed);
  assert.match(unasked.out, /This deletes, with every node's ledger data:/);
  assert.match(
    unasked.out,
    /gone \(st-gone\), from .*: its folder .* is gone\n\s+1 container; volumes st-gone_postgres \(1\.2 GB\), 1\.2 GB of ledger data; networks st-gone/,
  );
  assert.match(unasked.out, /Left alone, because their projects also hold containers that are not Sandtable's: st-mixed \(st-mixed-app\)\./);
  assert.match(unasked.out, /Left alone, because nothing says whose they are: st-mystery/);
  assert.match(unasked.out, /Nothing was deleted: give --yes/);
  assert.deepEqual(docker.removed, []);
  // A wrong answer deletes nothing either.
  assert.equal((await cli(["destroy", "--orphaned"], docker, "yes")).code, EXIT.failed);
  assert.deepEqual(docker.removed, []);

  const deleted = await cli(["destroy", "--orphaned"], docker, "delete");
  assert.equal(deleted.code, EXIT.ok, deleted.err);
  // Never another tool's project, the mixed one, or volumes nothing claims.
  assert.deepEqual(docker.removed.sort(), ["st-gone", "st-nospec", "st-nostate", "st-taken"]);
  const left = await cli(["list"], docker);
  for (const kept of ["kept", "running", "custom", "mixed", "mystery"]) assert.match(left.out, new RegExp(`^${kept}\\s`, "m"), kept);
  assert.doesNotMatch(left.out, /^(gone|nospec|nostate|taken)\s/m);
  const none = await cli(["destroy", "--orphaned", "--yes"], docker);
  assert.equal(none.code, EXIT.ok);
  assert.match(none.out, /No orphaned networks/);
});

test("the CLI's io reads its own spec untouched by destroy --orphaned", async () => {
  // destroy --orphaned never reads or writes a project folder's files: only Docker.
  const { docker, dir } = await machine();
  const before = await readFile(join(dir, "kept", "sandtable.json"), "utf8");
  await cli(["destroy", "--orphaned", "--yes"], docker);
  assert.equal(await readFile(join(dir, "kept", "sandtable.json"), "utf8"), before);
});

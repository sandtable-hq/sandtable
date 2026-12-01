import assert from "node:assert/strict";
import { test } from "node:test";
import { buildComposeProject } from "./builders.ts";
import { FakeClock } from "./clock.ts";
import { FakePostgres, FakeRuntimeDriver, compareVersions } from "./fake-runtime.ts";

const project = buildComposeProject({ project: "st-demo", env: { CONFIG_DIR: "config/aaa" } });

function shared(clock = new FakeClock()): FakeRuntimeDriver {
  const driver = new FakeRuntimeDriver({ clock });
  driver.defineServices("st-demo", [
    { name: "postgres", containerName: "st-demo-postgres", memoryMiB: 1100, config: { image: "postgres" } },
    { name: "canton", containerName: "st-demo-canton", memoryMiB: 2100, stopExitCode: 143 },
    { name: "splice", containerName: "st-demo-splice", memoryMiB: 1500, stopExitCode: 143 },
    { name: "nginx", containerName: "st-demo-nginx", profiles: ["ui"] },
  ]);
  return driver;
}

test("up creates containers once, and again changes nothing", async () => {
  const driver = shared();
  await driver.up(project);
  assert.deepEqual(driver.effectLog(), ["created st-demo-postgres", "created st-demo-canton", "created st-demo-splice"]);
  await driver.up(project);
  assert.equal(driver.effects.length, 3);
  assert.deepEqual(
    (await driver.snapshot("st-demo")).map((run) => `${run.service} ${run.state}`),
    ["postgres running", "canton running", "splice running"],
  );
});

test("a changed configuration recreates what depends on it, and Postgres keeps running", async () => {
  const driver = shared();
  await driver.up(project);
  const postgresId = driver.container("st-demo-postgres")?.id;
  await driver.up({ ...project, env: { CONFIG_DIR: "config/bbb" } });
  assert.deepEqual(driver.effectLog().slice(3), ["recreated st-demo-canton", "recreated st-demo-splice"]);
  assert.equal(driver.container("st-demo-postgres")?.id, postgresId);
});

test("profiles and service lists choose what up starts", async () => {
  const driver = shared();
  await driver.up({ ...project, profiles: ["ui"] }, { services: ["postgres", "nginx"] });
  assert.deepEqual(
    driver.containers().map((run) => run.name),
    ["st-demo-postgres", "st-demo-nginx"],
  );
});

test("stop leaves exit codes, up starts the same containers, down removes them", async () => {
  const driver = shared();
  await driver.up(project);
  const id = driver.container("st-demo-canton")?.id;
  await driver.stop(project);
  assert.deepEqual(
    driver.containers().map((run) => `${run.service} ${run.state} ${run.exitCode}`),
    ["postgres exited 0", "canton exited 143", "splice exited 143"],
  );
  await driver.up(project);
  assert.equal(driver.container("st-demo-canton")?.id, id);
  assert.equal(driver.container("st-demo-canton")?.state, "running");
  await driver.down(project, { volumes: false });
  assert.deepEqual(driver.containers(), []);
});

test("every call is recorded in order with the clock's time", async () => {
  const clock = new FakeClock("2026-03-01T00:00:00.000Z", { stepMs: 1000 });
  const driver = shared(clock);
  await driver.preflight({ neededMiB: 100, ports: [], minCompose: "2.26.0" });
  await driver.up(project);
  await driver.exec("st-demo-postgres", ["true"]);
  assert.deepEqual(driver.callLog(), ["preflight", "up st-demo", "exec st-demo-postgres"]);
  assert.equal(driver.calls[0]?.at, "2026-03-01T00:00:00.000Z");
  assert.deepEqual(driver.calls[2]?.args, ["true"]);
});

test("a scripted up failure throws, and Compose killed mid-recreate leaves a temporary container the next up replaces", async () => {
  const driver = shared();
  await driver.up(project);
  driver.failNextUp({ message: "killed", leaveTemporary: "canton" });
  await assert.rejects(driver.up({ ...project, env: { CONFIG_DIR: "config/bbb" } }), /killed/);
  const leftover = driver.containers().find((run) => run.name.endsWith("_st-demo-canton"));
  assert.ok(leftover, "a container under a temporary name");
  assert.equal(driver.container("st-demo-canton"), undefined);
  await driver.up({ ...project, env: { CONFIG_DIR: "config/bbb" } });
  assert.deepEqual(
    driver.containers().map((run) => run.name),
    ["st-demo-postgres", "st-demo-splice", "st-demo-canton"],
  );
  assert.ok(driver.effectLog().includes(`removed ${leftover.name}`));
});

test("an up held open is aborted by its signal", async () => {
  const driver = shared();
  driver.holdNextUp("st-demo");
  const controller = new AbortController();
  const up = driver.up(project, { signal: controller.signal });
  controller.abort(new Error("deadline"));
  await assert.rejects(up, /deadline/);
  assert.deepEqual(driver.containers(), []);
  const release = driver.holdNextUp();
  const second = driver.up(project);
  release();
  await second;
  assert.equal(driver.containers().length, 3);
});

test("a held up gives up at its timeout, and an aborted signal stops any call", async () => {
  const driver = shared();
  driver.holdNextUp();
  await assert.rejects(driver.up(project, { timeoutMs: 20 }), (error: Error) => error.name === "TimeoutError");
  const aborted = AbortSignal.abort(new Error("cancelled"));
  await assert.rejects(driver.snapshot("st-demo", { signal: aborted }), /cancelled/);
  await assert.rejects(driver.exec("st-demo-postgres", ["true"], { signal: aborted }), /cancelled/);
  await assert.rejects(driver.logs("st-demo-postgres", { tail: 1, signal: aborted }), /cancelled/);
});

test("preflight leaves out the memory of projects a change replaces", async () => {
  const driver = shared();
  await driver.up(project);
  const counted = await driver.preflight({ neededMiB: 0, ports: [], minCompose: "2.26.0" });
  const excluded = await driver.preflight({ neededMiB: 0, ports: [], minCompose: "2.26.0", excludeProjects: ["st-demo"] });
  assert.equal(excluded.availableMiB - counted.availableMiB, 4700);
});

test("containers can crash, and exec in a stopped container fails like Docker", async () => {
  const driver = shared();
  await driver.up(project);
  driver.exitContainer("st-demo-splice", 1);
  assert.equal(driver.container("st-demo-splice")?.exitCode, 1);
  const result = await driver.exec("st-demo-splice", ["true"]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /is not running/);
  assert.match((await driver.exec("nope", [])).stderr, /No such container/);
  await driver.up(project);
  assert.equal(driver.container("st-demo-splice")?.state, "running");
});

test("Postgres through exec keeps a set of databases, and down with volumes empties it", async () => {
  const driver = shared();
  const postgres = driver.usePostgres("st-demo");
  await driver.up(project);
  const psql = ["psql", "-v", "ON_ERROR_STOP=1", "-U", "cnadmin", "-d", "postgres"];
  assert.equal((await driver.exec("st-demo-postgres", [...psql, "-c", 'CREATE DATABASE "participant-bank-a"'])).code, 0);
  const again = await driver.exec("st-demo-postgres", [...psql, "-c", 'CREATE DATABASE "participant-bank-a"']);
  assert.equal(again.code, 1);
  assert.match(again.stderr, /already exists/);
  const listed = await driver.exec("st-demo-postgres", [...psql, "-tAc", "SELECT datname FROM pg_database"]);
  assert.ok(listed.stdout.split("\n").includes("participant-bank-a"));
  // `docker exec` takes a container's id as well as its name, and the shared layout passes the id.
  const id = driver.container("st-demo-postgres")?.id ?? "";
  const byId = await driver.exec(id, [...psql, "-tAc", "SELECT datname FROM pg_database"]);
  assert.ok(byId.stdout.split("\n").includes("participant-bank-a"));
  assert.equal((await driver.exec("st-demo-postgres", [...psql, "-c", 'DROP DATABASE IF EXISTS "participant-bank-a" WITH (FORCE)'])).code, 0);
  assert.equal((await driver.exec("st-demo-postgres", [...psql, "-c", 'DROP DATABASE "gone"'])).code, 1);
  postgres.databases.add("kept");
  await driver.down(project, { volumes: true });
  assert.equal(postgres.databases.has("kept"), false);
  assert.ok(new FakePostgres().exec(["ls"]) === undefined);
});

test("exec handlers and scripted exec results", async () => {
  const driver = shared();
  await driver.up(project);
  driver.onExec((container, argv) => (argv[0] === "hostname" ? { code: 0, stdout: `${container}\n`, stderr: "" } : undefined));
  assert.equal((await driver.exec("st-demo-canton", ["hostname"])).stdout, "st-demo-canton\n");
  driver.failNextExec({ code: 2, stderr: "boom" }, "st-demo-canton");
  assert.deepEqual(await driver.exec("st-demo-canton", ["hostname"]), { code: 2, stdout: "", stderr: "boom" });
  assert.equal((await driver.exec("st-demo-canton", ["hostname"])).code, 0);
});

test("preflight reports memory, busy ports, and an old Compose", async () => {
  const driver = shared();
  await driver.up(project);
  const fine = await driver.preflight({ neededMiB: 1000, ports: [20000], minCompose: "2.26.0" });
  assert.equal(fine.ok, true);
  assert.equal(fine.availableMiB, Math.round(7.65 * 1024) - 4700);
  driver.setBusyPorts([20075]);
  driver.setComposeVersion("2.20.0");
  const refused = await driver.preflight({ neededMiB: 9000, ports: [20075, 20100], minCompose: "2.26.0" });
  assert.equal(refused.ok, false);
  assert.deepEqual(refused.busyPorts, [20075]);
  assert.equal(refused.problems.length, 3);
  driver.setAvailableMiB(20000);
  driver.setBusyPorts([]);
  driver.setComposeVersion("5.3.1");
  assert.equal((await driver.preflight({ neededMiB: 9000, ports: [], minCompose: "2.26.0" })).ok, true);
});

test("merged config is the one set, or computed from the project, and its services drive up", async () => {
  const driver = new FakeRuntimeDriver();
  driver.setMergedConfig("st-demo", (p: typeof project) => ({
    name: p.project,
    services: { canton: { container_name: "st-demo-canton", volumes: [p.env.CONFIG_DIR] }, ui: { profiles: ["ui"] } },
    volumes: { "postgres-data": {} },
  }));
  assert.deepEqual(((await driver.mergedConfig(project)) as { services: object }).services, {
    canton: { container_name: "st-demo-canton", volumes: ["config/aaa"] },
    ui: { profiles: ["ui"] },
  });
  await driver.up(project);
  assert.deepEqual(
    driver.containers().map((run) => run.name),
    ["st-demo-canton"],
  );
  await driver.up({ ...project, env: { CONFIG_DIR: "config/bbb" } });
  assert.deepEqual(driver.effectLog(), ["created st-demo-canton", "recreated st-demo-canton"]);
  assert.deepEqual(driver.volumes("st-demo"), ["st-demo_postgres-data"]);
  await driver.down(project, { volumes: true });
  assert.deepEqual(driver.effectLog().slice(-2), ["removed st-demo-canton", "volume-removed st-demo_postgres-data"]);
  await assert.rejects(driver.mergedConfig(buildComposeProject({ project: "unknown" })), /no configuration/);
});

test("stats, logs, and image digests", async () => {
  const driver = shared();
  await driver.up(project);
  assert.deepEqual(
    (await driver.stats("st-demo")).map((stat) => stat.memoryMiB),
    [1100, 2100, 1500],
  );
  driver.addLogs("st-demo-canton", ["a", "b", "c"]);
  assert.deepEqual(await driver.logs("st-demo-canton", { tail: 2 }), ["b", "c"]);
  await assert.rejects(driver.logs("nope", {}), /No such container/);
  driver.setImageDigest("canton:1", `sha256:${"a".repeat(64)}`);
  assert.deepEqual(await driver.imageDigests(["canton:1", "splice:1"]), { "canton:1": `sha256:${"a".repeat(64)}`, "splice:1": null });
});

test("listeners see what up started", async () => {
  const driver = shared();
  const seen: string[][] = [];
  driver.onUp((_project, started) => seen.push([...started]));
  const effects: string[] = [];
  driver.onEffect((effect) => effects.push(effect.kind));
  await driver.up(project);
  await driver.up(project);
  assert.deepEqual(seen, [["st-demo-postgres", "st-demo-canton", "st-demo-splice"], []]);
  assert.deepEqual(effects, ["created", "created", "created"]);
});

test("versions compare by number", () => {
  assert.ok(compareVersions("5.3.1", "2.26.0") > 0);
  assert.ok(compareVersions("2.24.4", "2.26.0") < 0);
  assert.equal(compareVersions("2.26", "2.26.0"), 0);
});

test("discovery finds a project's containers with the labels of their services, and its volumes", async () => {
  const driver = new FakeRuntimeDriver();
  const labeled = { ...project, project: "st-labels" };
  driver.setMergedConfig("st-labels", {
    name: "st-labels",
    services: { postgres: { container_name: "st-labels-postgres", labels: { "sandtable.dir": "/a", "sandtable.instance": "net-1", count: 3 } } },
    volumes: { postgres: {} },
  });
  await driver.up(labeled);
  assert.deepEqual(
    driver.discover("st-labels").containers.map((container) => [container.name, container.labels]),
    [["st-labels-postgres", { "sandtable.dir": "/a", "sandtable.instance": "net-1" }]],
  );
  assert.deepEqual(driver.discover("st-labels").volumes, ["st-labels_postgres"]);
  assert.deepEqual(driver.discover("st-none"), { containers: [], volumes: [] });
});

test("listProjects is the RuntimeDriver's discovery: every project with the prefix, as discover finds it", async () => {
  const driver = new FakeRuntimeDriver();
  driver.setMergedConfig("st-labels", {
    name: "st-labels",
    services: { postgres: { container_name: "st-labels-postgres", labels: { "sandtable.instance": "net-1" } } },
    volumes: { postgres: {} },
  });
  await driver.up({ ...project, project: "st-labels" });
  const listed = await driver.listProjects("st-");
  assert.ok(listed.some((found) => found.project === "st-labels"));
  const labels = listed.find((found) => found.project === "st-labels");
  assert.deepEqual(
    labels?.containers.map((container) => container.labels),
    [{ "sandtable.instance": "net-1" }],
  );
  assert.deepEqual(labels?.networks, []);
  assert.deepEqual(await driver.listProjects("other-"), []);
  assert.ok(driver.callLog().includes("listProjects st-"));
  await assert.rejects(driver.listProjects("st-", { signal: AbortSignal.abort(new Error("cancelled")) }), /cancelled/);
});

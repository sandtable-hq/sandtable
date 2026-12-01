import assert from "node:assert/strict";
import { test } from "node:test";
import type { ComposeProject } from "@sandtable/model";
import { DEFAULT_TIMEOUTS, FORBIDDEN_COMPOSE_FLAGS } from "./cli.ts";
import { createComposeDriver } from "./compose.ts";
import { failed, fakeRunner, ok, testdata, type RecordedCall, type Rule } from "./fake-runner.ts";
import { CONTAINER_INSPECT_FORMAT, IMAGE_INSPECT_FORMAT, PS_FORMAT } from "./parse.ts";
import { DockerError } from "./run.ts";

const UPSTREAM = "/cache/upstream/stack/localnet";
const NETWORK_DIR = "/work/.sandtable/e12";

const project: ComposeProject = {
  project: "st-e12",
  projectDirectory: UPSTREAM,
  dir: NETWORK_DIR,
  files: [`${UPSTREAM}/compose.yaml`, `${UPSTREAM}/resource-constraints.yaml`, `${NETWORK_DIR}/overlay.yaml`],
  envFiles: [`${UPSTREAM}/compose.env`, `${UPSTREAM}/env/common.env`],
  profiles: ["sv"],
  allProfiles: ["sv", "app-provider", "app-user", "multi-sync"],
  env: { LOCALNET_DIR: UPSTREAM, IMAGE_TAG: "pinned", DOCKER_NETWORK: "st-e12" },
};

const BASE_ENV = { PATH: "/usr/bin:/bin", HOME: "/home/dev" };

// prettier-ignore
const PREFIX = [
  "docker", "compose",
  "-p", "st-e12",
  "--project-directory", UPSTREAM,
  "-f", `${UPSTREAM}/compose.yaml`,
  "-f", `${UPSTREAM}/resource-constraints.yaml`,
  "-f", `${NETWORK_DIR}/overlay.yaml`,
  "--env-file", `${UPSTREAM}/compose.env`,
  "--env-file", `${UPSTREAM}/env/common.env`,
];
const UP_PROFILES = ["--profile", "sv"];
const ALL_PROFILES = ["--profile", "sv", "--profile", "app-provider", "--profile", "app-user", "--profile", "multi-sync"];

const IDS = Object.fromEntries(
  testdata("docker-inspect.out")
    .trim()
    .split("\n")
    .map((line) => [JSON.parse(line).name as string, JSON.parse(line).id as string]),
);

function driverWith(rules: Rule[], extra: Parameters<typeof createComposeDriver>[0] = {}) {
  const fake = fakeRunner(rules);
  return { driver: createComposeDriver({ run: fake.run, baseEnv: BASE_ENV, ...extra }), calls: fake.calls };
}

// Every call any test in this file made, for the checks that hold for all of them.
const everyCall: RecordedCall[] = [];
function recordAll(calls: RecordedCall[]): RecordedCall[] {
  everyCall.push(...calls);
  return calls;
}

test("up: the exact argv, the minimal environment plus the project's variables, the up timeout", async () => {
  const signal = new AbortController().signal;
  const { driver, calls } = driverWith([{ startsWith: ["compose"], answer: ok() }]);
  await driver.up(project, { signal });
  recordAll(calls);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]?.argv, [...PREFIX, ...UP_PROFILES, "up", "-d"]);
  assert.deepEqual(calls[0]?.options.env, { PATH: "/usr/bin:/bin", HOME: "/home/dev", LOCALNET_DIR: UPSTREAM, IMAGE_TAG: "pinned", DOCKER_NETWORK: "st-e12" });
  assert.equal(calls[0]?.options.timeoutMs, DEFAULT_TIMEOUTS.up);
  assert.equal(calls[0]?.options.signal, signal);
  assert.equal(calls[0]?.options.input, undefined);
});

test("up: only some services", async () => {
  const { driver, calls } = driverWith([{ startsWith: ["compose"], answer: ok() }]);
  await driver.up(project, { services: ["postgres", "canton"] });
  recordAll(calls);
  assert.deepEqual(calls[0]?.argv, [...PREFIX, ...UP_PROFILES, "up", "-d", "postgres", "canton"]);
});

test("up: a service name that would be read as a flag is refused before anything runs", async () => {
  const { driver, calls } = driverWith([{ startsWith: ["compose"], answer: ok() }]);
  for (const service of ["-y", "--yes", "--remove-orphans", "", "a b"]) {
    await assert.rejects(driver.up(project, { services: [service] }), /not a valid service name/);
  }
  assert.equal(calls.length, 0);
});

test("stop and down enable every profile, so nothing started earlier is left behind", async () => {
  const { driver, calls } = driverWith([{ startsWith: ["compose"], answer: ok() }]);
  await driver.stop(project);
  await driver.down(project, { volumes: false });
  await driver.down(project, { volumes: true });
  recordAll(calls);
  assert.deepEqual(
    calls.map((call) => call.argv),
    [
      [...PREFIX, ...ALL_PROFILES, "stop"],
      [...PREFIX, ...ALL_PROFILES, "down"],
      [...PREFIX, ...ALL_PROFILES, "down", "--volumes"],
    ],
  );
  assert.deepEqual(
    calls.map((call) => call.options.timeoutMs),
    [DEFAULT_TIMEOUTS.stop, DEFAULT_TIMEOUTS.down, DEFAULT_TIMEOUTS.down],
  );
});

test("mergedConfig runs config --format json with the up profiles and returns the parsed JSON", async () => {
  const merged = { name: "st-e12", services: { canton: { restart: "no" } }, networks: { default: { name: "st-e12" } } };
  const { driver, calls } = driverWith([{ startsWith: ["compose"], answer: ok(JSON.stringify(merged)) }]);
  assert.deepEqual(await driver.mergedConfig(project), merged);
  recordAll(calls);
  assert.deepEqual(calls[0]?.argv, [...PREFIX, ...UP_PROFILES, "config", "--format", "json"]);
  assert.equal(calls[0]?.options.timeoutMs, DEFAULT_TIMEOUTS.config);
});

test("inspectConfig returns what Compose warned about", async () => {
  const stderr = 'time="2026-11-30T18:28:41+01:00" level=warning msg="The \\"SPLICE_DB_PASSWORD\\" variable is not set. Defaulting to a blank string."\n';
  const { driver } = driverWith([{ startsWith: ["compose"], answer: ok('{"name":"st-e12","services":{}}', stderr) }]);
  const { config, warnings } = await driver.inspectConfig(project);
  assert.deepEqual(config, { name: "st-e12", services: {} });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0] ?? "", /SPLICE_DB_PASSWORD\\" variable is not set/);
});

test("mergedConfig: output that is not JSON is an error", async () => {
  const { driver } = driverWith([{ startsWith: ["compose"], answer: ok("services:\n  canton: {}\n") }]);
  await assert.rejects(driver.mergedConfig(project), (error: unknown) => error instanceof DockerError && error.reason === "output");
});

test("a failed Compose call carries the command, the exit code, and stderr", async () => {
  const stderr = "Error response from daemon: driver failed programming external connectivity: port is already allocated\n";
  const { driver } = driverWith([{ startsWith: ["compose"], answer: failed(1, stderr) }]);
  await assert.rejects(driver.up(project), (error: unknown) => {
    assert.ok(error instanceof DockerError);
    assert.equal(error.reason, "exit");
    assert.equal(error.exitCode, 1);
    assert.equal(error.stderr, stderr);
    assert.deepEqual(error.argv, [...PREFIX, ...UP_PROFILES, "up", "-d"]);
    assert.match(error.message, /^docker compose -p st-e12 --project-directory \/cache\/upstream\/stack\/localnet .* up -d exited with code 1\n/);
    assert.match(error.message, /port is already allocated/);
    return true;
  });
});

test("a project the command line cannot carry safely is refused before anything runs", async () => {
  const { driver, calls } = driverWith([{ startsWith: ["compose"], answer: ok() }]);
  const bad: [Partial<ComposeProject>, RegExp][] = [
    [{ project: "SANDTABLE_E12" }, /not a valid Compose project name/],
    [{ project: "-p" }, /not a valid Compose project name/],
    [{ projectDirectory: "upstream/localnet" }, /not an absolute path/],
    [{ files: [] }, /no compose files/],
    [{ files: ["overlay.yaml"] }, /overlay.yaml is not an absolute path/],
    [{ envFiles: ["./compose.env"] }, /not an absolute path/],
    [{ profiles: ["--yes"], allProfiles: ["--yes"] }, /not a valid profile name/],
    [{ profiles: ["sv", "extra"] }, /profile extra is missing from allProfiles/],
    [{ env: { "BAD-NAME": "x" } }, /not a valid variable name/],
    [{ env: { COMPOSE_REMOVE_ORPHANS: "true" } }, /COMPOSE_REMOVE_ORPHANS changes how docker or Compose itself runs/],
    [{ env: { COMPOSE_PROFILES: "extra" } }, /COMPOSE_PROFILES changes how docker or Compose itself runs/],
    [{ env: { DOCKER_HOST: "tcp://elsewhere:2375" } }, /DOCKER_HOST changes how docker or Compose itself runs/],
    [{ env: { PATH: "/tmp" } }, /PATH changes how docker or Compose itself runs/],
  ];
  for (const [change, message] of bad) {
    await assert.rejects(driver.up({ ...project, ...change }), message);
    await assert.rejects(driver.stop({ ...project, ...change }), message);
  }
  assert.equal(calls.length, 0);
});

test("timeouts: defaults, the driver's own, and one call's", async () => {
  const { driver, calls } = driverWith([{ startsWith: ["compose"], answer: ok() }], { timeouts: { up: 1234 } });
  await driver.up(project);
  await driver.up(project, { timeoutMs: 99 });
  await driver.stop(project);
  recordAll(calls);
  assert.deepEqual(
    calls.map((call) => call.options.timeoutMs),
    [1234, 99, DEFAULT_TIMEOUTS.stop],
  );
});

const PS_ARGS = ["ps", "-a", "--filter", "label=com.docker.compose.project=st-e12", "--format", PS_FORMAT];

test("snapshot finds containers by label, including one left under a temporary name", async () => {
  const { driver, calls } = driverWith([
    { startsWith: ["ps"], answer: ok(testdata("docker-ps.out")) },
    { startsWith: ["inspect"], answer: ok(testdata("docker-inspect.out")) },
  ]);
  const runs = await driver.snapshot("st-e12");
  recordAll(calls);
  assert.deepEqual(calls[0]?.argv, ["docker", ...PS_ARGS]);
  // prettier-ignore
  assert.deepEqual(calls[1]?.argv, [
    "docker", "inspect", "--type", "container", "--format", CONTAINER_INSPECT_FORMAT,
    "0d5935195267", "4d58dfd5f84f", "847a0067c1e4", "a57660f0d560", "23888717451e",
  ]);
  assert.ok(calls.every((call) => call.options.timeoutMs === DEFAULT_TIMEOUTS.read));
  assert.deepEqual(
    runs.map((run) => [run.service, run.name, run.state, run.exitCode, run.health]),
    [
      ["canton", "4d58dfd5f84f_st-e12-canton", "exited", 143, null],
      ["canton", "st-e12-canton", "running", 0, "healthy"],
      ["nginx", "st-e12-nginx", "exited", 0, null],
      ["postgres", "st-e12-postgres", "running", 0, "healthy"],
      ["splice", "st-e12-splice", "running", 0, "starting"],
    ],
  );
  assert.equal(runs[1]?.id, IDS["/st-e12-canton"]);
  assert.equal(runs[1]?.startedAt, "2026-11-30T17:28:43.517482093Z");
});

test("snapshot and stats refuse a project name Compose would not accept", async () => {
  const { driver, calls } = driverWith([]);
  await assert.rejects(driver.snapshot("WB E12"), /not a valid Compose project name/);
  await assert.rejects(driver.stats(""), /not a valid Compose project name/);
  assert.equal(calls.length, 0);
});

test("snapshot of a project with no containers inspects nothing", async () => {
  const { driver, calls } = driverWith([{ startsWith: ["ps"], answer: ok("") }]);
  assert.deepEqual(await driver.snapshot("st-e12"), []);
  assert.equal(calls.length, 1);
});

test("snapshot leaves out a container removed between listing and inspecting", async () => {
  const lines = testdata("docker-inspect.out").trim().split("\n");
  const { driver } = driverWith([
    { startsWith: ["ps"], answer: ok(testdata("docker-ps.out")) },
    { startsWith: ["inspect"], answer: failed(1, "Error: No such container: 23888717451e\n", lines.slice(0, 4).join("\n")) },
  ]);
  const runs = await driver.snapshot("st-e12");
  assert.equal(runs.length, 4);
  assert.ok(!runs.some((run) => run.name === "st-e12-nginx"));
});

test("snapshot fails, and does not report an empty project, when Docker cannot be reached", async () => {
  const { driver } = driverWith([{ startsWith: ["ps"], answer: failed(1, testdata("recorded/docker-ps.daemon-down.err")) }]);
  await assert.rejects(
    driver.snapshot("st-e12"),
    (error: unknown) => error instanceof DockerError && error.exitCode === 1 && /500 Internal Server Error/.test(error.stderr),
  );

  const partial = driverWith([
    { startsWith: ["ps"], answer: ok(testdata("docker-ps.out")) },
    { startsWith: ["inspect"], answer: failed(1, "Error: No such container: 23888717451e\nCannot connect to the Docker daemon\n") },
  ]);
  await assert.rejects(partial.driver.snapshot("st-e12"), DockerError);
});

test("stats measures the project's running containers", async () => {
  const { driver, calls } = driverWith([
    {
      startsWith: ["ps"],
      answer: ok(
        testdata("docker-ps.out")
          .split("\n")
          .filter((line) => line.includes('"running"'))
          .join("\n"),
      ),
    },
    { startsWith: ["stats"], answer: ok(testdata("docker-stats.out")) },
  ]);
  const stats = await driver.stats("st-e12");
  recordAll(calls);
  assert.deepEqual(calls[0]?.argv, [
    "docker",
    "ps",
    "-a",
    "--filter",
    "label=com.docker.compose.project=st-e12",
    "--filter",
    "status=running",
    "--format",
    PS_FORMAT,
  ]);
  assert.deepEqual(calls[1]?.argv, ["docker", "stats", "--no-stream", "--format", "{{json .}}", "0d5935195267", "847a0067c1e4", "a57660f0d560"]);
  assert.deepEqual(stats, [
    { name: "st-e12-canton", memoryMiB: 3268, limitMiB: 3826 },
    { name: "st-e12-postgres", memoryMiB: 1529, limitMiB: 2048 },
    { name: "st-e12-splice", memoryMiB: 1522, limitMiB: 2592 },
  ]);
});

test("a container Docker could not measure is listed with null memory, not left out and not 0", async () => {
  const unmeasured =
    '{"BlockIO":"--","CPUPerc":"--","Container":"847a0067c1e4","ID":"847a0067c1e4","MemPerc":"--","MemUsage":"-- / --","Name":"st-e12-splice","NetIO":"--","PIDs":"--"}';
  const { driver } = driverWith([
    {
      startsWith: ["ps"],
      answer: ok('{"ID":"0d5935195267","Names":"st-e12-canton","State":"running"}\n{"ID":"847a0067c1e4","Names":"st-e12-splice","State":"running"}'),
    },
    { startsWith: ["stats"], answer: ok(`${testdata("docker-stats.out").split("\n")[0]}\n${unmeasured}`) },
  ]);
  assert.deepEqual(await driver.stats("st-e12"), [
    { name: "st-e12-canton", memoryMiB: 3268, limitMiB: 3826 },
    { name: "st-e12-splice", memoryMiB: null, limitMiB: null },
  ]);
});

test("stats with nothing running measures nothing", async () => {
  const { driver, calls } = driverWith([{ startsWith: ["ps"], answer: ok("") }]);
  assert.deepEqual(await driver.stats("st-e12"), []);
  assert.equal(calls.length, 1);
});

test("stats lists again once when a container stopped before it was measured", async () => {
  let attempt = 0;
  const { driver, calls } = driverWith([
    { startsWith: ["ps"], answer: ok('{"ID":"0d5935195267","Names":"st-e12-canton","State":"running"}') },
    {
      startsWith: ["stats"],
      answer: () =>
        ++attempt === 1 ? failed(1, "Error response from daemon: No such container: 847a0067c1e4\n") : ok(testdata("docker-stats.out").split("\n")[0]),
    },
  ]);
  assert.deepEqual(await driver.stats("st-e12"), [{ name: "st-e12-canton", memoryMiB: 3268, limitMiB: 3826 }]);
  assert.equal(calls.length, 4);
});

test("exec returns the command's own exit code and output", async () => {
  const { driver, calls } = driverWith([{ startsWith: ["exec"], answer: failed(2, 'psql: error: database "x" does not exist\n') }]);
  const result = await driver.exec("st-e12-postgres", ["psql", "-U", "cnadmin", "-d", "x", "-c", "select 1"]);
  recordAll(calls);
  assert.deepEqual(calls[0]?.argv, ["docker", "exec", "st-e12-postgres", "psql", "-U", "cnadmin", "-d", "x", "-c", "select 1"]);
  assert.deepEqual(calls[0]?.options.env, BASE_ENV);
  assert.equal(calls[0]?.options.timeoutMs, DEFAULT_TIMEOUTS.exec);
  assert.deepEqual(result, { code: 2, stdout: "", stderr: 'psql: error: database "x" does not exist\n' });
});

test("exec with input adds -i and writes it to standard input", async () => {
  const { driver, calls } = driverWith([{ startsWith: ["exec"], answer: ok("CREATE DATABASE\n") }]);
  await driver.exec("st-e12-postgres", ["psql", "-U", "cnadmin"], { input: "create database x;\n", user: "postgres" });
  recordAll(calls);
  assert.deepEqual(calls[0]?.argv, ["docker", "exec", "-i", "--user", "postgres", "st-e12-postgres", "psql", "-U", "cnadmin"]);
  assert.equal(calls[0]?.options.input, "create database x;\n");
});

test("exec fails when Docker itself could not run the command", async () => {
  const { driver } = driverWith([{ startsWith: ["exec"], answer: failed(1, "Error response from daemon: container 0d5935195267 is not running\n") }]);
  await assert.rejects(driver.exec("st-e12-canton", ["true"]), (error: unknown) => error instanceof DockerError && /is not running/.test(error.stderr));
  await assert.rejects(driver.exec("--privileged", ["true"]), /not a valid container name or id/);
});

test("logs: timestamps, since and tail, both streams merged by time", async () => {
  const { driver, calls } = driverWith([{ startsWith: ["logs"], answer: ok(testdata("docker-logs.out"), testdata("docker-logs.err")) }]);
  const lines = await driver.logs("st-e12-canton", { since: "2026-11-30T17:00:00Z", tail: 500 });
  await driver.logs("st-e12-canton", {});
  recordAll(calls);
  assert.deepEqual(calls[0]?.argv, ["docker", "logs", "--timestamps", "--since", "2026-11-30T17:00:00Z", "--tail", "500", "st-e12-canton"]);
  assert.deepEqual(calls[1]?.argv, ["docker", "logs", "--timestamps", "st-e12-canton"]);
  assert.equal(calls[0]?.options.timeoutMs, DEFAULT_TIMEOUTS.logs);
  assert.equal(lines.length, 6);
  assert.match(lines[1] ?? "", /Database connection retry 1$/);
  await assert.rejects(driver.logs("st-e12-canton", { tail: -1 }), /tail must be a non-negative integer/);
  await assert.rejects(driver.logs("st-e12-canton", { since: "--follow" }), /not a valid --since value/);
});

test("logs of a container that does not exist is an error", async () => {
  const { driver } = driverWith([{ startsWith: ["logs"], answer: failed(1, "Error response from daemon: No such container: st-e12-gone\n") }]);
  await assert.rejects(driver.logs("st-e12-gone", {}), DockerError);
});

test("imageDigests: the local digest, null for an image that is not pulled, an error otherwise", async () => {
  const canton = "ghcr.io/digital-asset/decentralized-canton-sync/docker/canton:pinned";
  const { driver, calls } = driverWith([
    { startsWith: ["image", "inspect", "--format", IMAGE_INSPECT_FORMAT, canton], answer: ok(testdata("docker-image-inspect.out")) },
    {
      startsWith: ["image", "inspect", "--format", IMAGE_INSPECT_FORMAT, "busybox:1.36"],
      answer: failed(1, "Error response from daemon: No such image: busybox:1.36\n"),
    },
  ]);
  assert.deepEqual(await driver.imageDigests([canton, "busybox:1.36", canton]), { [canton]: `sha256:${"9ab1".repeat(16)}`, "busybox:1.36": null });
  assert.equal(calls.length, 2);

  const down = driverWith([{ startsWith: ["image"], answer: failed(1, testdata("recorded/docker-image-inspect.daemon-down.err")) }]);
  await assert.rejects(
    down.driver.imageDigests(["busybox:1.36"]),
    (error: unknown) => error instanceof DockerError && /500 Internal Server Error/.test(error.stderr),
  );
});

test("freeDiskMiB: df in a throwaway container that is never pulled and has no network; null when it cannot be read", async () => {
  const image = "postgres:18-test";
  const df = "Filesystem     1024-blocks     Used Available Capacity Mounted on\noverlay           61255492 58123456   3132036      95% /\n";
  const { driver, calls } = driverWith([{ startsWith: ["run"], answer: ok(df) }]);
  assert.equal(await driver.freeDiskMiB?.(image), 3058);
  assert.deepEqual(calls[0]?.argv.slice(1), ["run", "--rm", "--pull", "never", "--network", "none", "--entrypoint", "df", image, "-Pk", "/"]);

  const absent = driverWith([{ startsWith: ["run"], answer: failed(125, "Unable to find image 'postgres:18-test' locally\n") }]);
  assert.equal(await absent.driver.freeDiskMiB?.(image), null, "an image that is not here: unknown, not a refusal");
  await assert.rejects(
    Promise.resolve().then(() => driver.freeDiskMiB?.("-v /:/host alpine")),
    /image reference/,
  );
});

test("no command any test made carries a flag that answers a prompt or removes orphans", () => {
  assert.ok(everyCall.length > 10);
  for (const call of everyCall) {
    for (const flag of FORBIDDEN_COMPOSE_FLAGS) assert.ok(!call.argv.includes(flag), `${flag} in ${call.argv.join(" ")}`);
    assert.ok(!call.argv.some((arg) => arg === "--label" || arg.startsWith("--label=")), "never labels anything");
  }
});

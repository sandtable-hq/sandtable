import assert from "node:assert/strict";
import { createServer, type AddressInfo } from "node:net";
import { test } from "node:test";
import { createComposeDriver } from "./compose.ts";
import { failed, fakeRunner, ok, testdata, type Rule } from "./fake-runner.ts";
import { PS_FORMAT } from "./parse.ts";
import { listPorts, probeLoopbackPort, type PortProbe, type PortStatus } from "./preflight.ts";
import { DockerError } from "./run.ts";

const MIN_COMPOSE = "2.26.0";
const allFree: PortProbe = async () => "free";

function preflightWith(rules: Rule[], probePort: PortProbe = allFree) {
  const fake = fakeRunner(rules);
  return { driver: createComposeDriver({ run: fake.run, baseEnv: {}, probePort }), calls: fake.calls };
}

const healthy: Rule[] = [
  { startsWith: ["info", "--format", "{{json .}}"], answer: ok(testdata("docker-info.out")) },
  { startsWith: ["compose", "version", "--short"], answer: ok(testdata("recorded/docker-compose-version-short.out")) },
  { startsWith: ["stats", "--no-stream", "--format", "{{json .}}"], answer: ok(testdata("docker-stats-all.out")) },
];

// docker-info.out: 8217796608 bytes. docker-stats-all.out: st-e12's three hosts use 6318 MiB, another
// container 512 MiB, and one could not be measured.
const DOCKER_MIB = 7837;
const USED_MIB = 6830;

test("enough memory, a recent Compose, free ports: ok", async () => {
  const { driver, calls } = preflightWith(healthy);
  const result = await driver.preflight({ neededMiB: 900, ports: [21001, 21002], minCompose: MIN_COMPOSE });
  assert.deepEqual(result, { ok: true, dockerMiB: DOCKER_MIB, availableMiB: DOCKER_MIB - USED_MIB, neededMiB: 900, busyPorts: [], problems: [] });
  assert.deepEqual(calls.map((call) => call.argv.slice(1, 3)).sort(), [
    ["compose", "version"],
    ["info", "--format"],
    ["stats", "--no-stream"],
  ]);
});

test("not enough memory once running containers are counted", async () => {
  const { driver } = preflightWith(healthy);
  const result = await driver.preflight({ neededMiB: 5100, ports: [], minCompose: MIN_COMPOSE });
  assert.equal(result.ok, false);
  assert.equal(result.availableMiB, 1007);
  assert.deepEqual(result.problems, [
    "This network needs about 5100 MiB of memory. Docker has 7837 MiB, and running containers already use 6830 MiB, which leaves 1007 MiB. " +
      "Stop other containers, or give Docker more memory in Docker Desktop's settings.",
  ]);
});

test("the network's own running hosts count as available when a change replaces them", async () => {
  const ownIds = ["0d5935195267", "847a0067c1e4", "a57660f0d560"].map((id) => JSON.stringify({ ID: id, Names: id, State: "running" })).join("\n");
  const { driver, calls } = preflightWith([...healthy, { startsWith: ["ps"], answer: ok(ownIds) }]);
  const result = await driver.preflight({ neededMiB: 5100, ports: [], minCompose: MIN_COMPOSE, excludeProjects: ["st-e12"] });
  assert.equal(result.ok, true);
  assert.equal(result.availableMiB, DOCKER_MIB - 512);
  const ps = calls.find((call) => call.argv[1] === "ps");
  assert.deepEqual(ps?.argv, [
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
});

test("Docker not running, recorded with the daemon down", async () => {
  const { driver, calls } = preflightWith([{ startsWith: ["info"], answer: ok(testdata("recorded/docker-info.daemon-down.out")) }, ...healthy.slice(1)]);
  const result = await driver.preflight({ neededMiB: 4500, ports: [], minCompose: MIN_COMPOSE });
  assert.equal(result.ok, false);
  assert.equal(result.dockerMiB, 0);
  assert.equal(result.availableMiB, 0);
  assert.equal(result.problems.length, 1);
  assert.match(
    result.problems[0] ?? "",
    /^Docker is not running, or this user cannot reach it\. Start Docker Desktop and try again\. Docker said: request returned 500/,
  );
  assert.ok(!calls.some((call) => call.argv[1] === "stats"), "memory is not measured without a daemon");
});

test("docker info failing outright", async () => {
  const { driver } = preflightWith([{ startsWith: ["info"], answer: failed(1, testdata("recorded/docker-info.daemon-down.err")) }, ...healthy.slice(1)]);
  const result = await driver.preflight({ neededMiB: 4500, ports: [], minCompose: MIN_COMPOSE });
  assert.match(result.problems[0] ?? "", /^Docker could not be reached: request returned 500 .*\. Start Docker Desktop and try again\.$/);
});

test("Docker that does not answer in time", async () => {
  const timeout = new DockerError({ argv: ["docker", "info"], reason: "timeout" });
  const { driver } = preflightWith([{ startsWith: ["info"], answer: timeout }, ...healthy.slice(1)]);
  const result = await driver.preflight({ neededMiB: 4500, ports: [], minCompose: MIN_COMPOSE });
  assert.deepEqual(result.problems, ["Docker did not answer in time. If Docker Desktop is starting, wait for it and try again."]);
});

test("no docker command: said once", async () => {
  const missing = new DockerError({ argv: ["docker", "info"], reason: "spawn", detail: "spawn docker ENOENT" });
  const { driver } = preflightWith([{ startsWith: [], answer: missing }]);
  const result = await driver.preflight({ neededMiB: 4500, ports: [], minCompose: MIN_COMPOSE });
  assert.deepEqual(result.problems, ["The docker command was not found. Install Docker Desktop, or make sure docker is on the PATH."]);
});

test("Compose older than the stack's minimum, compared as numbers", async () => {
  const run = (version: string) =>
    preflightWith([healthy[0] as Rule, { startsWith: ["compose"], answer: ok(`${version}\n`) }, healthy[2] as Rule]).driver.preflight({
      neededMiB: 100,
      ports: [],
      minCompose: MIN_COMPOSE,
    });
  assert.deepEqual((await run("2.9.0")).problems, [
    "Docker Compose 2.9.0 is older than 2.26.0, the oldest version this stack supports. Update Docker Desktop, or the Compose plugin.",
  ]);
  assert.deepEqual((await run("v2.29.1-desktop.1")).problems, []);
  assert.deepEqual((await run("2.26.0")).problems, []);
});

test("Compose missing", async () => {
  const { driver } = preflightWith([
    healthy[0] as Rule,
    { startsWith: ["compose"], answer: failed(1, "docker: 'compose' is not a docker command.\nSee 'docker --help'\n") },
    healthy[2] as Rule,
  ]);
  const result = await driver.preflight({ neededMiB: 100, ports: [], minCompose: MIN_COMPOSE });
  assert.deepEqual(result.problems, ["Docker Compose is not installed. It comes with Docker Desktop. On Linux, install the docker-compose-plugin package."]);
});

test("busy ports are listed and explained", async () => {
  const status: Record<number, PortStatus> = { 21001: "busy", 21075: "busy", 21003: "denied" };
  const { driver } = preflightWith(healthy, async (port) => status[port] ?? "free");
  const result = await driver.preflight({ neededMiB: 100, ports: [21075, 21001, 21002, 21003, 21001, 0], minCompose: MIN_COMPOSE });
  assert.deepEqual(result.busyPorts, [21001, 21003, 21075]);
  assert.deepEqual(result.problems, [
    "Ports 21001 and 21075 on 127.0.0.1 are in use by other programs. Stop them, or give this network another port base.",
    "Port 21003 on 127.0.0.1 cannot be opened by this user.",
    "0 is not a valid port number.",
  ]);
});

test("one busy port", async () => {
  const { driver } = preflightWith(healthy, async (port) => (port === 25432 ? "busy" : "free"));
  const result = await driver.preflight({ neededMiB: 100, ports: [25432], minCompose: MIN_COMPOSE });
  assert.deepEqual(result.problems, ["Port 25432 on 127.0.0.1 is in use by another program."]);
});

test("port lists read as a sentence", () => {
  assert.equal(listPorts([1]), "1");
  assert.equal(listPorts([1, 2]), "1 and 2");
  assert.equal(listPorts([1, 2, 3]), "1, 2 and 3");
  assert.equal(
    listPorts(Array.from({ length: 12 }, (_, index) => 21000 + index)),
    "21000, 21001, 21002, 21003, 21004, 21005, 21006, 21007, 21008, 21009 and 2 more",
  );
});

test("probing a real loopback port", async () => {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen({ host: "127.0.0.1", port: 0 }, resolve));
  const { port } = server.address() as AddressInfo;
  assert.equal(await probeLoopbackPort(port), "busy");
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  assert.equal(await probeLoopbackPort(port), "free");
  assert.equal(await probeLoopbackPort(0), "invalid");
  assert.equal(await probeLoopbackPort(70000), "invalid");
  assert.equal(await probeLoopbackPort(1.5), "invalid");
});

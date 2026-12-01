// Qualification suite for @sandtable/runtime against a real Docker. Not part of `npm test`.
//
//   node --test e2e/runtime/driver.qual.ts
//
// What it needs and does: Docker running, and `busybox:1.36`, which `up` pulls if it is not present
// (about 2 MB). It creates one throwaway Compose project, `st-qual-runtime-<random>`, with one
// service, one profile-gated service, one named volume, and one port on 127.0.0.1, in a temporary
// directory. It refuses to start if a project with that name exists. At the end it removes that
// project and its volume with `down --volumes`, and nothing else: no other project, network, or
// volume is touched.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { ComposeProject } from "@sandtable/model";
import { createComposeDriver, frozenDefinitionChanges, type ComposeDriver } from "@sandtable/runtime";

const IMAGE = "busybox:1.36";
const PROJECT = `st-qual-runtime-${randomBytes(3).toString("hex")}`;

// Set in this process only. The driver must not pass it to Compose.
process.env["SANDTABLE_QUAL_LEAK"] = "leaked";

let driver: ComposeDriver;
let project: ComposeProject;
let port: number;
let workDir: string;
let created = false;

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen({ host: "127.0.0.1", port: 0 }, resolve));
  const { port: found } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return found;
}

async function until<T>(what: string, timeoutMs: number, read: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

before(async () => {
  driver = createComposeDriver();
  port = await freePort();
  workDir = await mkdtemp(join(tmpdir(), "st-qual-runtime-"));
  const upstream = join(workDir, "upstream");
  const generated = join(workDir, "generated");
  await mkdir(upstream);
  await mkdir(generated);

  // Stands in for an upstream compose file: used as written, through --project-directory.
  await writeFile(
    join(upstream, "compose.yaml"),
    [
      "services:",
      "  web:",
      "    image: busybox:${BUSYBOX_TAG}",
      `    command: ["sh", "-c", "echo out-line; echo err-line >&2; trap 'exit 0' TERM; httpd -f -p 8080 & wait"]`,
      '    ports: ["127.0.0.1:${SANDTABLE_QUAL_PORT}:8080"]',
      "    environment:",
      "      SANDTABLE_QUAL_PASSED: ${SANDTABLE_QUAL_PASSED:-unset}",
      "      SANDTABLE_QUAL_LEAK: ${SANDTABLE_QUAL_LEAK:-absent}",
      '    volumes: ["data:/data"]',
      '    healthcheck: { test: ["CMD", "true"], interval: 1s, retries: 3 }',
      "    stop_grace_period: 2s",
      "  extra:",
      "    image: busybox:${BUSYBOX_TAG}",
      '    profiles: ["extra"]',
      '    command: ["sleep", "3600"]',
      "    stop_grace_period: 1s",
      "volumes:",
      "  data: {}",
      "",
    ].join("\n"),
  );
  await writeFile(join(upstream, "compose.env"), "BUSYBOX_TAG=1.36\n");
  // Stands in for the layout's overlay: labels on services only, restart "no".
  await writeFile(
    join(generated, "overlay.yaml"),
    ["services:", "  web:", '    restart: "no"', "    labels:", "      sandtable.qual: runtime", "  extra:", '    restart: "no"', ""].join("\n"),
  );

  project = {
    project: PROJECT,
    projectDirectory: upstream,
    dir: generated,
    files: [join(upstream, "compose.yaml"), join(generated, "overlay.yaml")],
    envFiles: [join(upstream, "compose.env")],
    profiles: [],
    allProfiles: ["extra"],
    env: { SANDTABLE_QUAL_PASSED: "yes", SANDTABLE_QUAL_PORT: String(port) },
  };

  const existing = await driver.listProjects(PROJECT);
  assert.deepEqual(
    existing.filter((found) => found.project === PROJECT),
    [],
    `a project named ${PROJECT} already exists; not touching it`,
  );
});

after(async () => {
  if (created) await driver.down(project, { volumes: true });
  await rm(workDir, { recursive: true, force: true });
});

test("pre-flight before start: Docker reachable, Compose recent enough, the port free", async () => {
  const result = await driver.preflight({ neededMiB: 1, ports: [port], minCompose: "2.26.0" });
  assert.deepEqual(result.problems, []);
  assert.ok(result.dockerMiB > 0);
  assert.ok(result.availableMiB > 0);
});

test("the merged config is read with the minimal environment plus the project's variables", async () => {
  const { config, warnings } = await driver.inspectConfig(project);
  const merged = config as {
    name: string;
    services: Record<string, { environment: Record<string, string>; labels?: Record<string, string> }>;
    volumes: Record<string, unknown>;
  };
  assert.equal(merged.name, PROJECT);
  assert.equal(merged.services["web"]?.environment["SANDTABLE_QUAL_PASSED"], "yes");
  assert.equal(merged.services["web"]?.environment["SANDTABLE_QUAL_LEAK"], "absent");
  assert.equal(merged.services["web"]?.labels?.["sandtable.qual"], "runtime");
  assert.ok("data" in merged.volumes);
  assert.deepEqual(frozenDefinitionChanges(merged, merged), []);
  assert.deepEqual(warnings, []);
});

test("up starts the default services, and the container is found by label with its health", async () => {
  created = true;
  await driver.up(project);
  const web = await until("web to be healthy", 60_000, async () =>
    (await driver.snapshot(PROJECT)).find((run) => run.service === "web" && run.health === "healthy"),
  );
  assert.equal(web.state, "running");
  assert.match(web.id, /^[0-9a-f]{64}$/);
  assert.match(web.startedAt, /^\d{4}-\d{2}-\d{2}T/);
  const runs = await driver.snapshot(PROJECT);
  assert.deepEqual(
    runs.map((run) => run.service),
    ["web"],
  );
});

test("pre-flight after start sees the published port as busy", async () => {
  const result = await driver.preflight({ neededMiB: 1, ports: [port], minCompose: "2.26.0" });
  assert.deepEqual(result.busyPorts, [port]);
});

test("exec runs in the container with the project's variables and none from this process", async () => {
  const [web] = await driver.snapshot(PROJECT);
  assert.ok(web);
  const result = await driver.exec(web.id, ["sh", "-c", "echo $SANDTABLE_QUAL_PASSED-$SANDTABLE_QUAL_LEAK"]);
  assert.deepEqual(result, { code: 0, stdout: "yes-absent\n", stderr: "" });
  assert.deepEqual(await driver.exec(web.id, ["cat"], { input: "piped" }), { code: 0, stdout: "piped", stderr: "" });
  assert.equal((await driver.exec(web.id, ["sh", "-c", "exit 3"])).code, 3);
});

test("logs carry Docker's timestamps and both streams", async () => {
  const [web] = await driver.snapshot(PROJECT);
  assert.ok(web);
  const lines = await driver.logs(web.id, { tail: 50 });
  assert.ok(lines.some((line) => line.endsWith(" out-line")));
  assert.ok(lines.some((line) => line.endsWith(" err-line")));
  for (const line of lines) assert.match(line, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d+Z /);
});

test("stats measures the running container", async () => {
  const stats = await driver.stats(PROJECT);
  assert.equal(stats.length, 1);
  const [measured] = stats;
  assert.ok(measured !== undefined && measured.limitMiB !== null && measured.memoryMiB !== null, "a running container is measured");
  assert.ok(measured.limitMiB > 0 && measured.memoryMiB >= 0);
});

test("image digests: the pulled image has one, an image that is not pulled has none", async () => {
  const digests = await driver.imageDigests([IMAGE, "sandtable-qual/not-pulled:none"]);
  assert.match(digests[IMAGE] ?? "", /^sha256:[0-9a-f]{64}$/);
  assert.equal(digests["sandtable-qual/not-pulled:none"], null);
});

test("discovery lists the project with its container, network, and volume", async () => {
  const [found] = (await driver.listProjects(PROJECT)).filter((entry) => entry.project === PROJECT);
  assert.ok(found);
  assert.deepEqual(
    found.containers.map((container) => container.service),
    ["web"],
  );
  assert.equal(found.containers[0]?.labels["sandtable.qual"], "runtime");
  assert.deepEqual(found.networks, [`${PROJECT}_default`]);
  assert.deepEqual(found.volumes, [`${PROJECT}_data`]);
});

test("a service behind a profile starts when named, and stop with every profile stops it too", async () => {
  await driver.up(project, { services: ["extra"] });
  await until("extra to run", 30_000, async () =>
    (await driver.snapshot(PROJECT)).some((run) => run.service === "extra" && run.state === "running") ? true : undefined,
  );
  await driver.stop(project);
  const runs = await driver.snapshot(PROJECT);
  assert.deepEqual(
    runs.map((run) => [run.service, run.state]),
    [
      ["extra", "exited"],
      ["web", "exited"],
    ],
  );
  assert.equal(runs.find((run) => run.service === "web")?.exitCode, 0);
  assert.deepEqual(await driver.stats(PROJECT), []);
});

test("up again starts the same container, not a new one", async () => {
  const before = (await driver.snapshot(PROJECT)).find((run) => run.service === "web");
  await driver.up(project);
  const afterUp = (await driver.snapshot(PROJECT)).find((run) => run.service === "web");
  assert.equal(afterUp?.id, before?.id);
  assert.equal(afterUp?.state, "running");
});

test("down without volumes keeps the volume; down with volumes removes it", async () => {
  await driver.down(project, { volumes: false });
  assert.deepEqual(await driver.snapshot(PROJECT), []);
  const [kept] = (await driver.listProjects(PROJECT)).filter((entry) => entry.project === PROJECT);
  assert.deepEqual(kept?.volumes, [`${PROJECT}_data`]);
  await driver.down(project, { volumes: true });
  created = false;
  assert.deepEqual(
    (await driver.listProjects(PROJECT)).filter((entry) => entry.project === PROJECT),
    [],
  );
});

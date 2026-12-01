import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { freePort } from "../harness/faults.ts";
import {
  engineAnswer,
  engineFrom,
  networksOf,
  parseProbeOutput,
  portAnswer,
  portOf,
  probeContainerName,
  probeScript,
  resolveAnswer,
  runArgs,
  type ProbeLine,
  type Variant,
} from "./e16-host-ports.ts";

const target = { label: "json-api", port: 36975, path: "/v2/version", hosts: ["host.docker.internal:36975"] };

test("the probe script refuses values that could change what it runs", () => {
  assert.throws(() => probeScript([{ ...target, label: "a;b" }]), /unsafe label/);
  assert.throws(() => probeScript([{ ...target, path: "/x$(id)" }]), /unsafe path/);
  assert.throws(() => probeScript([{ ...target, hosts: ["a b"] }]), /unsafe host/);
  assert.throws(() => probeScript([{ ...target, port: 70000 }]), /bad port/);
  const script = probeScript([target]);
  assert.match(script, /^H=host\.docker\.internal$/m);
  assert.match(script, /^probe json-api 36975 \/v2\/version host\.docker\.internal:36975$/m);
});

// The script itself, run by the bash on this machine against a local server, with 127.0.0.1 in place
// of host.docker.internal. Skipped where there is no bash.
let server: Server;
let port = 0;
before(async () => {
  server = createServer((request, response) => {
    const ok = request.headers.host === `127.0.0.1:${port}`;
    response.writeHead(ok ? 200 : 403, { "content-type": "text/plain", connection: "close" });
    response.end(ok ? "ok" : "not this host");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});
after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function bash(script: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile("bash", ["-c", script], { timeout: 30_000 }, (error, stdout) => {
      if (error !== null && (error as NodeJS.ErrnoException).code === "ENOENT") resolve(null);
      else resolve(stdout);
    });
  });
}

test("the probe script, run by bash, reports status lines, refusals, and what the name resolves to", async (t) => {
  const unused = await freePort();
  const script = probeScript(
    [
      { label: "open", port, path: "/v2/version", hosts: [`localhost:${port}`, `127.0.0.1:${port}`] },
      { label: "closed", port: unused, path: "/", hosts: [`127.0.0.1:${unused}`] },
    ],
    "127.0.0.1",
  );
  const stdout = await bash(script);
  if (stdout === null) {
    t.skip("no bash on this machine");
    return;
  }
  const output = parseProbeOutput(stdout);
  assert.notEqual(output.resolvedBy, null, stdout);
  const open = output.lines.filter((line) => line.target === "open");
  assert.deepEqual(
    open.map((line) => [line.host, line.connect, line.status]),
    [
      [`localhost:${port}`, "ok", 403],
      [`127.0.0.1:${port}`, "ok", 200],
    ],
    stdout,
  );
  assert.equal(output.lines.find((line) => line.target === "closed")?.connect, "refused", stdout);
});

test("parseProbeOutput reads every outcome", () => {
  const output = parseProbeOutput(
    [
      "noise",
      "E16|resolve|getent|192.168.65.254",
      "E16|probe|json-api|host.docker.internal:1|0|HTTP/1.1 200 OK",
      "E16|probe|daemon|host.docker.internal:2|3|bash: connect: Connection refused bash: /dev/tcp/host.docker.internal/2: Connection refused",
      "E16|probe|gateway|host.docker.internal:3|3|bash: host.docker.internal: Name or service not known",
      "E16|probe|x|h:4|4|",
      "E16|probe|y|h:5|124|",
      "E16|probe|z|h:6|3|bash: connect: No route to host",
      "E16|probe|w|h:7|0|garbage",
    ].join("\n"),
  );
  assert.equal(output.resolved, "192.168.65.254");
  assert.equal(output.resolvedBy, "getent");
  assert.deepEqual(
    output.lines.map((line) => [line.target, line.connect, line.status]),
    [
      ["json-api", "ok", 200],
      ["daemon", "refused", null],
      ["gateway", "unresolved", null],
      ["x", "no-answer", null],
      ["y", "timeout", null],
      ["z", "unreachable", null],
      ["w", "error", null],
    ],
  );
  assert.equal(parseProbeOutput("E16|resolve|getent|none").resolved, null);
});

test("runArgs never pulls, removes the container, and limits its memory", () => {
  const args = runArgs({ name: "st-qual-a0-e16-bridge-x", image: "img", network: null, addHost: false, memoryMB: 64, script: "echo" });
  assert.deepEqual(args, [
    "run",
    "--rm",
    "--pull",
    "never",
    "--name",
    "st-qual-a0-e16-bridge-x",
    "--memory",
    "64m",
    "--entrypoint",
    "bash",
    "img",
    "-c",
    "echo",
  ]);
  const onNetwork = runArgs({ name: "n", image: "img", network: "st-qual-a0", addHost: true, memoryMB: 64, script: "echo" });
  assert.deepEqual(onNetwork.slice(8, 12), ["--network", "st-qual-a0", "--add-host", "host.docker.internal:host-gateway"]);
  assert.equal(probeContainerName("qual-a0", "abc", "bridge"), "st-qual-a0-e16-bridge-abc");
});

test("engineFrom keeps only what describes the engine, and tells Docker Desktop apart", () => {
  const engine = engineFrom(
    { Client: { Os: "darwin", Arch: "arm64", Context: "a-context" }, Server: { Version: "29.0.0", Platform: { Name: "Docker Desktop 4.86.0 (1)" } } },
    {
      OperatingSystem: "Docker Desktop",
      OSType: "linux",
      KernelVersion: "6.12-linuxkit",
      ServerVersion: "29.0.0",
      Architecture: "aarch64",
      NCPU: 10,
      MemTotal: 8 * 1024 ** 3,
      Name: "host",
    },
  );
  assert.deepEqual(engine, {
    kind: "Docker Desktop",
    desktop: true,
    platform: "Docker Desktop 4.86.0 (1)",
    serverVersion: "29.0.0",
    operatingSystem: "Docker Desktop",
    osType: "linux",
    kernel: "6.12-linuxkit",
    architecture: "aarch64",
    clientOs: "darwin",
    clientArch: "arm64",
    cpus: 10,
    memoryMiB: 8192,
  });
  assert.match(engineAnswer(engine), /^The probes ran on Docker Desktop \(Docker Desktop 4\.86\.0 \(1\)\), engine 29\.0\.0, Docker Desktop, linux containers/);
  const linux = engineFrom({ Server: { Platform: { Name: "Docker Engine - Community" } } }, { OperatingSystem: "Ubuntu 24.04 LTS" });
  assert.equal(linux.desktop, false);
  assert.equal(linux.kind, "Docker Engine - Community");
  assert.match(engineAnswer(linux), /not Docker Desktop \(Docker Engine - Community\)/);
});

test("networksOf and portOf read Docker's JSON and a URL", () => {
  assert.deepEqual(networksOf({ "st-qual-a0": {}, other: {} }), ["other", "st-qual-a0"]);
  assert.deepEqual(networksOf(null), []);
  assert.equal(portOf("http://127.0.0.1:36975"), 36975);
  assert.equal(portOf("http://127.0.0.1:36100/"), 36100);
});

const variant = (id: string, where: string, addHost: boolean, resolved: string | null, lines: ProbeLine[]): Variant => ({
  id,
  where,
  addHost,
  output: { resolvedBy: "getent", resolved, lines },
  failed: null,
});

test("resolveAnswer says where the name resolves and what A5 does about it", () => {
  const ok = [{ target: "json-api", host: "host.docker.internal:1", connect: "ok" as const, status: 200, detail: "" }];
  const everywhere = resolveAnswer([
    variant("bridge", "the default bridge", false, "192.168.65.254", ok),
    variant("bridge-gw", "the default bridge", true, "192.168.65.254", ok),
  ]);
  assert.match(everywhere, /^From the default bridge without --add-host, it resolved to 192\.168\.65\.254\./);
  assert.match(everywhere, /with no extra setting/);
  const unresolved = [{ target: "json-api", host: "host.docker.internal:1", connect: "unresolved" as const, status: null, detail: "" }];
  const onlyWith = resolveAnswer([
    variant("bridge", "the default bridge", false, null, unresolved),
    variant("bridge-gw", "the default bridge", true, "172.17.0.1", ok),
  ]);
  assert.match(onlyWith, /it did not resolve/);
  assert.match(onlyWith, /must give each service's container extra_hosts/);
  const failed: Variant = { id: "x", where: "qual-a0's network", addHost: false, output: null, failed: "no such image" };
  assert.match(resolveAnswer([failed]), /the probe failed \(no such image\)/);
});

test("portAnswer tells a reachable port from one whose server refuses the host name", () => {
  const lines = [
    { target: "gateway", host: "host.docker.internal:3", connect: "ok" as const, status: 403, detail: "" },
    { target: "gateway", host: "127.0.0.1:3", connect: "ok" as const, status: 200, detail: "" },
  ];
  const answer = portAnswer("gateway", "The hello app's gateway", [variant("bridge", "the default bridge", false, "x", lines)], "127.0.0.1:3");
  assert.match(answer, /answered 403 to Host host\.docker\.internal:3 and answered 200 to Host 127\.0\.0\.1:3/);
  assert.match(answer, /must send Host 127\.0\.0\.1:<port>/);
  const open = portAnswer(
    "json-api",
    "bank-a's JSON Ledger API",
    [variant("bridge", "the default bridge", false, "x", [{ target: "json-api", host: "host.docker.internal:1", connect: "ok", status: 200, detail: "" }])],
    null,
  );
  assert.match(open, /can reach it at http:\/\/host\.docker\.internal:<port>/);
  const refused = portAnswer(
    "json-api",
    "bank-a's JSON Ledger API",
    [
      variant("bridge", "the default bridge", false, "x", [
        { target: "json-api", host: "host.docker.internal:1", connect: "refused", status: null, detail: "" },
      ]),
    ],
    null,
  );
  assert.match(refused, /refused the connection/);
  assert.match(refused, /cannot reach/);
});

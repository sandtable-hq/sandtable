import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Experiment } from "../experiments/catalog.ts";
import { restartDockerDesktop } from "./docker-restart.ts";
import { baseEnv, shellQuote, stepEnv, type EnvContext } from "./env.ts";
import type { HostHandle } from "./hosts.ts";
import { privacyDamlYaml } from "./prepared.ts";
import { sanitize, sanitizeValue } from "./report.ts";
import { acquireLock, createRunFolder, latestRun, newRunId, pointLatest, readJson, writeJson } from "./run-folder.ts";
import { buildSteps, type Step } from "./steps.ts";

const repo = join(import.meta.dirname, "..", "..");
const experiment: Experiment = {
  id: "E19",
  title: "Licensing",
  file: "e19-licensing.qual.ts",
  asks: "licensing",
  minutes: 10,
  extraMemoryMB: 0,
  downloads: [],
  env: [{ name: "SANDTABLE_QUAL_LICENSE_REPO", meaning: "a checkout of the licensing app", required: true }],
};
const steps = buildSteps({ experiments: [experiment], exists: () => true, tenValidators: false });
const step = (id: string): Step => steps.find((entry) => entry.id === id)!;
const host: HostHandle = {
  id: "qual-a0",
  network: "qual-a0",
  url: "http://127.0.0.1:4100",
  token: "session-token",
  exampleDir: "/repo/.sandtable/qualification/experiments/hello",
};

function context(fields: Partial<EnvContext> = {}): EnvContext {
  return {
    root: "/repo",
    stack: "alpha",
    runDir: "/repo/.sandtable/a0/run",
    findingsDir: "/repo/.sandtable/a0/run/findings",
    keep: false,
    parent: { PATH: "/bin", SANDTABLE_QUAL_DOCKER_RESTART: "reboot-everything", SANDTABLE_QUAL_OFFLINE_MINUTES: "3", NODE_TEST_CONTEXT: "child" },
    node: "/usr/local/bin/node",
    sdk: "9.2.0",
    allowed: [],
    tenValidators: false,
    dockerRestart: null,
    helloSdk: { version: "9.1.0", installed: true },
    helloDar: "/repo/examples/hello/daml/hello.dar",
    helloDarEntry: "./daml/hello.dar",
    daemonDirs: [".sandtable/qualification/lifecycle"],
    experiments: [experiment],
    upstream: async () => "/repo/.sandtable/cache/upstream",
    prepared: async () => ({
      upstream: ".sandtable/cache/upstream",
      privacyDar: { path: ".sandtable/a0/run/prepare/p.dar", sdk: "9.2.0", sha256: "ab" },
      privacyProblem: null,
    }),
    ...fields,
  };
}

test("steps never get a SANDTABLE_ variable the runner did not decide on, a Docker restart least of all", async () => {
  const base = baseEnv(context().parent);
  assert.deepEqual(base, { PATH: "/bin", SANDTABLE_QUAL_OFFLINE_MINUTES: "3" });
  const recovery = await stepEnv(context(), step("recovery"), null);
  assert.equal(recovery.env["SANDTABLE_QUAL_DOCKER_RESTART"], undefined, "not without a yes at the prompt");
  assert.equal((await stepEnv(context({ dockerRestart: "restart-it" }), step("recovery"), null)).env["SANDTABLE_QUAL_DOCKER_RESTART"], "restart-it");
  assert.deepEqual(
    Object.fromEntries(Object.entries(recovery.env).filter(([name]) => name.startsWith("SANDTABLE_QUAL_") && name !== "SANDTABLE_QUAL_OFFLINE_MINUTES")),
    {
      SANDTABLE_QUAL_ROOT: "/repo",
      SANDTABLE_QUAL_STACK: "alpha",
      SANDTABLE_QUAL_WORKDIR: "/repo/.sandtable/qualification/recovery",
      SANDTABLE_QUAL_KEEP: "0",
      SANDTABLE_QUAL_FINDINGS: "/repo/.sandtable/a0/run/findings",
    },
  );
  assert.equal(recovery.env["SANDTABLE_DAEMON_COMMAND"], "/usr/local/bin/node apps/daemon/src/main.ts");
});

test("each suite gets what its header asks for", async () => {
  const ctx = context();
  const deploy = (await stepEnv(ctx, step("deploy"), host)).env;
  assert.equal(deploy["SANDTABLE_URL"], host.url);
  assert.equal(deploy["SANDTABLE_TOKEN"], host.token);
  assert.equal(deploy["SANDTABLE_QUAL_TEMPLATE"], "#sandtable-hello:Hello:Token");
  assert.deepEqual(JSON.parse(deploy["SANDTABLE_QUAL_CREATE"] ?? ""), { issuer: "{{a}}", owner: "{{b}}", description: "qual" });
  const permissions = (await stepEnv(ctx, step("permissions"), null)).env;
  assert.deepEqual(JSON.parse(permissions["SANDTABLE_QUAL_CREATE"] ?? ""), { issuer: "{{a}}", owner: "{{a}}", description: "qual" }, "one signatory");
  assert.equal(permissions["SANDTABLE_QUAL_DAR"], "/repo/examples/hello/daml/hello.dar");
  assert.equal((await stepEnv(ctx, step("ledger"), host)).env["SANDTABLE_DAEMON_URL"], host.url);
  const offline = (await stepEnv(ctx, step("offline"), host)).env;
  assert.deepEqual([offline["SANDTABLE_QUALIFY"], offline["SANDTABLE_NETWORK"], offline["SANDTABLE_QUAL_OFFLINE"]], ["network", "qual-a0", "bank-b"]);
  const watch = (await stepEnv(ctx, step("watch"), host)).env;
  assert.deepEqual([watch["SANDTABLE_QUAL_WATCH_DAR"], watch["SANDTABLE_QUAL_WATCH_SPEC_DIR"]], ["./daml/hello.dar", host.exampleDir]);
  assert.equal((await stepEnv(ctx, step("privacy"), null)).env["SANDTABLE_QUAL_PRIVACY_DAR"], "/repo/.sandtable/a0/run/prepare/p.dar");
  assert.equal((await stepEnv(ctx, step("shared-layout"), null)).env["SANDTABLE_UPSTREAM_DIR"], "/repo/.sandtable/cache/upstream/alpha");
  assert.equal((await stepEnv(ctx, step("examples"), null)).env["SANDTABLE_QUAL_CLI"], "/usr/local/bin/node apps/cli/src/main.ts");
  const prepare = (await stepEnv(ctx, step("prepare"), null)).env;
  assert.deepEqual([prepare["SANDTABLE_A0_DAML_SDK"], prepare["SANDTABLE_A0_DAEMON_DIRS"]], ["9.2.0", ".sandtable/qualification/lifecycle"]);
  const stop = (await stepEnv(ctx, step("a0-stop"), null)).env;
  assert.deepEqual([stop["SANDTABLE_A0_STOP_SPEC"], stop["SANDTABLE_QUAL_KEEP"]], [".sandtable/qualification/experiments/hello/sandtable.json", "0"]);
  assert.equal((await stepEnv(context({ keep: true }), step("e19"), null)).env["SANDTABLE_QUAL_KEEP"], "1", "experiments keep qual-a0 for the next one");
  assert.equal((await stepEnv(context({ tenValidators: true }), step("lifecycle"), null)).env["SANDTABLE_QUAL_TEN_VALIDATORS"], "1");
});

test("a step that cannot run says why instead of running", async () => {
  assert.match((await stepEnv(context(), step("e19"), null)).problem ?? "", /it needs SANDTABLE_QUAL_LICENSE_REPO \(a checkout of the licensing app\)/);
  const given = await stepEnv(context({ parent: { SANDTABLE_QUAL_LICENSE_REPO: "/x" } }), step("e19"), null);
  assert.equal(given.problem, null);
  assert.equal(given.env["SANDTABLE_QUAL_LICENSE_REPO"], "/x", "an experiment's declared variables pass through");
  assert.match(
    (await stepEnv(context({ prepared: async () => null }), step("privacy"), null)).problem ?? "",
    /there is no privacy DAR: the prepare step has not built one/,
  );
  assert.match(
    (await stepEnv(context({ helloSdk: { version: "9.1.0", installed: false } }), step("watch"), host)).problem ?? "",
    /dpm has no Daml SDK 9\.1\.0.*dpm install 9\.1\.0/,
  );
  assert.match((await stepEnv(context(), step("topology"), null)).problem ?? "", /needs a running network/);
  assert.match((await stepEnv(context({ upstream: async () => null }), step("shared-layout"), null)).problem ?? "", /no verified copy/);
  assert.equal(
    (await stepEnv(context({ node: "/Applications/My Node/node" }), step("lifecycle"), null)).env["SANDTABLE_DAEMON_COMMAND"],
    undefined,
    "the harness's default then",
  );
});

test("the privacy DAR's daml.yaml is the one its suite's header describes", () => {
  assert.equal(
    privacyDamlYaml("9.2.0").split("\n").slice(1).join("\n"),
    "sdk-version: 9.2.0\nname: st-privacy-qual\nversion: 1.0.0\nsource: .\ndependencies:\n  - daml-prim\n  - daml-stdlib\n",
  );
  assert.equal(shellQuote("/usr/bin/node"), "/usr/bin/node");
  assert.equal(shellQuote("/My Node/it's"), "'/My Node/it'\\''s'");
});

async function temporary(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "sandtable-a0-folder-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("the run folder is owner-only, the latest run is remembered, and one run holds the lock", async (t) => {
  const root = await temporary(t);
  assert.equal(newRunId(new Date("2026-12-01T20:15:07.123Z")), "20261201-201507");
  const paths = await createRunFolder(root, "20261201-201507");
  for (const dir of [paths.dir, paths.logs, paths.findings]) assert.equal((await stat(dir)).mode & 0o777, 0o700);
  await writeJson(paths.plan, { steps: ["a"] });
  assert.equal((await stat(paths.plan)).mode & 0o777, 0o600);
  assert.deepEqual(await readJson(paths.plan), { steps: ["a"] });
  assert.equal(await latestRun(root), null);
  await pointLatest(root, "20261201-201507");
  assert.equal(await latestRun(root), "20261201-201507");

  const lock = await acquireLock(root);
  assert.ok(!("heldBy" in lock));
  const parent = process.ppid;
  await writeJson(join(root, ".sandtable", "a0", "lock"), parent);
  assert.deepEqual(await acquireLock(root), { heldBy: parent }, "a live process holds it");
  await writeJson(join(root, ".sandtable", "a0", "lock"), 999_999_999);
  const taken = await acquireLock(root);
  assert.ok(!("heldBy" in taken), "a lock left by a process that is gone is taken over");
  if (!("heldBy" in taken)) taken.release();
  assert.equal(existsSync(join(root, ".sandtable", "a0", "lock")), false);
});

test("the report names no home folder, no repository path, and no token", () => {
  const text = sanitize("/Users/me/repo/.sandtable/a0/x/report.md and /Users/me/.dpm and Bearer abcdef and #token=xyz", "/Users/me/repo", "/Users/me");
  assert.equal(text, ".sandtable/a0/x/report.md and ~/.dpm and Bearer <token> and #token=<token>");
  assert.deepEqual(sanitizeValue({ path: "/Users/me/repo/a", sessionToken: "x", list: ["/Users/me/b"] }, "/Users/me/repo", "/Users/me"), {
    path: "a",
    sessionToken: "<redacted>",
    list: ["~/b"],
  });
});

test("the built-in Docker restart: the Desktop CLI when it is there, quitting and opening the app when not", async () => {
  let up = true;
  const calls: string[] = [];
  let clock = 0;
  const deps = (plugin: boolean) => ({
    run: async (command: string, args: string[]) => {
      const line = [command, ...args].join(" ");
      calls.push(line);
      if (line === "docker desktop version" && !plugin) throw new Error("not a docker command");
      if (line.startsWith("docker desktop restart") || line === "open -a Docker") up = true;
      if (line.startsWith("osascript")) up = false;
      if (line.startsWith("docker info")) {
        if (!up) throw new Error("Cannot connect");
        return "29.7.2";
      }
      return "";
    },
    sleep: async (ms: number) => void (clock += ms),
    log: () => undefined,
    now: () => clock,
  });
  await restartDockerDesktop(deps(true));
  assert.deepEqual(calls, ["docker desktop version", "docker desktop restart --timeout 600", "docker info --format {{.ServerVersion}}"]);
  calls.length = 0;
  await restartDockerDesktop(deps(false));
  assert.deepEqual(calls, [
    "docker desktop version",
    'osascript -e quit app "Docker"',
    "docker info --format {{.ServerVersion}}",
    "open -a Docker",
    "docker info --format {{.ServerVersion}}",
  ]);
  const never = {
    ...deps(true),
    run: async (command: string, args: string[]) => (args[0] === "info" ? Promise.reject(new Error("down")) : (void command, "")),
  };
  await assert.rejects(restartDockerDesktop(never), /docker info did not answer within ten minutes/);
});

test("npm run a0 -- --list prints the catalog and touches nothing", async () => {
  const before = existsSync(join(repo, ".sandtable", "a0"));
  const output = await new Promise<{ code: number; stdout: string }>((resolve) => {
    execFile(
      process.execPath,
      ["--disable-warning=ExperimentalWarning", join(repo, "e2e", "a0", "main.ts"), "--list"],
      { cwd: repo, env: baseEnv(process.env) },
      (error, stdout) => resolve({ code: error ? Number(error.code ?? 1) : 0, stdout }),
    );
  });
  assert.equal(output.code, 0, output.stdout);
  assert.match(output.stdout, /^npm run a0: phase A0 in one command\./);
  for (const id of ["prepare", "a0-stop", "shared-layout", "topology", "privacy", "recovery"]) assert.match(output.stdout, new RegExp(`^ {2}${id}: `, "m"));
  assert.equal(existsSync(join(repo, ".sandtable", "a0")), before, "no run folder is made");
  const listed = await new Promise<string>((resolve) => {
    execFile(
      process.execPath,
      ["--disable-warning=ExperimentalWarning", join(repo, "e2e", "a0", "main.ts"), "--list", "--only", "runtime"],
      { cwd: repo },
      (_, stdout) => resolve(stdout),
    );
  });
  assert.match(listed, /^npm run a0: phase A0 in one command\. 1 step,/);
});

test("an experiment's download is allowed only by a yes at the prompt", async () => {
  const pqs: Experiment = {
    ...experiment,
    id: "E18",
    file: "e18-pqs.qual.ts",
    downloads: [{ what: "the PQS image", approxMB: 305, allowedBy: "SANDTABLE_QUAL_PQS_PULL" }],
    env: [{ name: "SANDTABLE_QUAL_PQS_PULL", meaning: "1 lets E18 pull", required: false }],
  };
  const e18 = buildSteps({ experiments: [pqs], exists: () => true, tenValidators: false }).find((entry) => entry.id === "e18")!;
  assert.equal(e18.downloads[0]?.allowedBy, "SANDTABLE_QUAL_PQS_PULL");
  assert.match(e18.downloads[0]?.from ?? "", /only if you say yes at the prompt/);
  const asked = await stepEnv(context({ experiments: [pqs] }), e18, null);
  assert.equal(asked.env["SANDTABLE_QUAL_PQS_PULL"], undefined, "not allowed without a yes");
  const yes = await stepEnv(context({ experiments: [pqs], allowed: ["SANDTABLE_QUAL_PQS_PULL"] }), e18, null);
  assert.equal(yes.env["SANDTABLE_QUAL_PQS_PULL"], "1");
  const other = await stepEnv(context({ allowed: ["SANDTABLE_QUAL_PQS_PULL"] }), step("e19"), null);
  assert.equal(other.env["SANDTABLE_QUAL_PQS_PULL"], undefined, "only for the experiment that declares it");
});

// The environment each step's child process gets: the harness's variables (QUAL_ENV in
// e2e/harness/context.ts, FINDINGS_ENV in e2e/harness/findings.ts), and what each suite's header asks
// for. It starts from the runner's own environment without any SANDTABLE_ variable, so nothing set in
// the maintainer's shell, such as a Docker restart command, reaches a step the runner did not decide.

import { isAbsolute, join } from "node:path";
import { QUAL_ENV } from "../harness/context.ts";
import { FINDINGS_ENV } from "../harness/findings.ts";
import { A0_UNITS } from "../experiments/network.ts";
import type { Experiment } from "../experiments/catalog.ts";
import type { HostHandle } from "./hosts.ts";
import { DEPLOY_CREATE, HELLO_TOKEN, PERMISSIONS_CREATE, type Prepared } from "./prepared.ts";
import type { StepEnv } from "./runner.ts";
import { HOSTS, type HostId, type Step } from "./steps.ts";

// Variables a maintainer may set on purpose, which steps keep.
export const PASSED_THROUGH = [
  "SANDTABLE_DAEMON_COMMAND",
  "SANDTABLE_QUAL_CLI",
  "SANDTABLE_QUAL_OFFLINE_MINUTES",
  "SANDTABLE_CATCH_UP_MS",
  "SANDTABLE_QUAL_PROTOS",
];

export interface EnvContext {
  root: string;
  stack: string;
  runDir: string;
  findingsDir: string;
  keep: boolean;
  // The runner's environment.
  parent: NodeJS.ProcessEnv;
  // The Node that runs the runner, used for the daemon and the CLI unless the maintainer set them.
  node: string;
  // Chosen at the prompt: the SDK for the privacy DAR, or "" for none.
  sdk: string;
  // Variables that allow an experiment's download (catalog `allowedBy`), said yes to at the prompt.
  // Each is set to 1 for the experiments that declare it.
  allowed: string[];
  tenValidators: boolean;
  // The Docker restart command, when the maintainer said yes to it.
  dockerRestart: string | null;
  // The SDK the hello example names, and whether dpm has it.
  helloSdk: { version: string | null; installed: boolean };
  helloDar: string;
  helloDarEntry: string;
  // Daemon folders the prepare step copies the upstream files into, relative to the repository.
  daemonDirs: string[];
  experiments: readonly Experiment[];
  // A verified copy of the upstream files: a cache root, absolute.
  upstream(): Promise<string | null>;
  prepared(): Promise<Prepared | null>;
}

export function baseEnv(parent: NodeJS.ProcessEnv, keepAlso: readonly string[] = []): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(parent)) {
    if (name === "NODE_TEST_CONTEXT") continue;
    if (name.startsWith("SANDTABLE_") && !PASSED_THROUGH.includes(name) && !keepAlso.includes(name)) continue;
    env[name] = value;
  }
  return env;
}

const quoted = (path: string): boolean => /\s/.test(path);

// A word for sh -c, single-quoted when it needs to be.
export function shellQuote(word: string): string {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`;
}

export function qualEnv(ctx: EnvContext, suite: string, keep: boolean): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    [QUAL_ENV.root]: ctx.root,
    [QUAL_ENV.stack]: ctx.stack,
    [QUAL_ENV.workdir]: join(ctx.root, ".sandtable", "qualification", suite),
    [QUAL_ENV.keep]: keep ? "1" : "0",
    [FINDINGS_ENV]: ctx.findingsDir,
  };
  if (!ctx.parent[QUAL_ENV.daemon] && !quoted(ctx.node)) env[QUAL_ENV.daemon] = `${ctx.node} apps/daemon/src/main.ts`;
  return env;
}

export function hostEnv(ctx: EnvContext, id: HostId): NodeJS.ProcessEnv {
  return { ...baseEnv(ctx.parent), ...qualEnv(ctx, HOSTS[id].network.suite, ctx.keep) };
}

function attached(host: HostHandle | null): { env: NodeJS.ProcessEnv; problem: string | null } {
  if (host === null) return { env: {}, problem: "it needs a running network, and none is held for it" };
  return { env: { SANDTABLE_URL: host.url, SANDTABLE_TOKEN: host.token }, problem: null };
}

export async function stepEnv(ctx: EnvContext, step: Step, host: HostHandle | null): Promise<StepEnv> {
  const experiment = ctx.experiments.find((entry) => entry.id.toLowerCase() === step.id);
  const declared = experiment?.env.map((entry) => entry.name) ?? [];
  const keep = step.kind === "experiment" ? true : step.kind === "stop" ? false : ctx.keep;
  const env: NodeJS.ProcessEnv = { ...baseEnv(ctx.parent, declared), ...qualEnv(ctx, step.suite, keep) };
  const done = (problem: string | null = null): StepEnv => ({ env, problem });

  if (experiment) {
    for (const download of experiment.downloads) {
      if (download.allowedBy && ctx.allowed.includes(download.allowedBy)) env[download.allowedBy] = "1";
    }
    const missing = experiment.env.filter((entry) => entry.required && !ctx.parent[entry.name]);
    return done(missing.length > 0 ? `it needs ${missing.map((entry) => `${entry.name} (${entry.meaning})`).join(", ")}` : null);
  }
  if (step.host !== null) {
    const link = attached(host);
    if (link.problem) return done(link.problem);
    Object.assign(env, link.env);
  }
  switch (step.id) {
    case "prepare":
      env["SANDTABLE_A0_RUN_DIR"] = ctx.runDir;
      env["SANDTABLE_A0_DAML_SDK"] = ctx.sdk;
      env["SANDTABLE_A0_DAEMON_DIRS"] = ctx.daemonDirs.join(",");
      return done();
    case "a0-stop":
      env["SANDTABLE_A0_STOP_SPEC"] = step.network?.spec ?? "";
      env["SANDTABLE_A0_STOP_SUITE"] = step.network?.suite ?? "";
      return done();
    case "shared-layout": {
      const cache = await ctx.upstream();
      if (cache === null) return done("there is no verified copy of the stack's upstream files: the prepare step fetches one");
      env["SANDTABLE_UPSTREAM_DIR"] = join(cache, ctx.stack);
      return done();
    }
    case "deploy":
      env["SANDTABLE_QUAL_DAR"] = ctx.helloDar;
      env["SANDTABLE_QUAL_TEMPLATE"] = HELLO_TOKEN;
      env["SANDTABLE_QUAL_CREATE"] = DEPLOY_CREATE;
      return done();
    case "ledger":
      env["SANDTABLE_DAEMON_URL"] = env["SANDTABLE_URL"];
      return done();
    case "admin":
      env["SANDTABLE_QUAL_OFFLINE"] = A0_UNITS.b;
      return done();
    case "watch":
      if (ctx.helloSdk.version === null) return done("the hello example's daml.yaml names no SDK");
      if (!ctx.helloSdk.installed)
        return done(
          `dpm has no Daml SDK ${ctx.helloSdk.version}, which the hello example names, and building with it would download it: dpm install ${ctx.helloSdk.version}`,
        );
      if (host?.exampleDir == null) return done("the held network did not say where its example is");
      env["SANDTABLE_QUAL_WATCH_DAR"] = ctx.helloDarEntry;
      env["SANDTABLE_QUAL_WATCH_SPEC_DIR"] = host.exampleDir;
      return done();
    case "offline":
      env["SANDTABLE_QUALIFY"] = "network";
      env["SANDTABLE_NETWORK"] = host?.network ?? "";
      env["SANDTABLE_QUAL_OFFLINE"] = A0_UNITS.b;
      return done();
    case "network":
      env["SANDTABLE_QUALIFY"] = "network";
      env["SANDTABLE_NETWORK"] = host?.network ?? "";
      return done();
    case "permissions":
      env["SANDTABLE_QUAL_DAR"] = ctx.helloDar;
      env["SANDTABLE_QUAL_TEMPLATE"] = HELLO_TOKEN;
      env["SANDTABLE_QUAL_CREATE"] = PERMISSIONS_CREATE;
      return done();
    case "examples":
      if (!ctx.parent["SANDTABLE_QUAL_CLI"] && !quoted(ctx.node)) env["SANDTABLE_QUAL_CLI"] = `${ctx.node} apps/cli/src/main.ts`;
      return done();
    case "privacy": {
      const prepared = await ctx.prepared();
      if (!prepared?.privacyDar) return done(`there is no privacy DAR: ${prepared?.privacyProblem ?? "the prepare step has not built one"}`);
      const dar = prepared.privacyDar.path;
      env["SANDTABLE_QUAL_PRIVACY_DAR"] = isAbsolute(dar) ? dar : join(ctx.root, dar);
      return done();
    }
    case "lifecycle":
      if (ctx.tenValidators) env[QUAL_ENV.tenValidators] = "1";
      return done();
    case "recovery":
      if (ctx.dockerRestart !== null) env[QUAL_ENV.dockerRestart] = ctx.dockerRestart;
      return done();
    default:
      return done();
  }
}

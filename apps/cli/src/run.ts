// `sandtable <command>`: a thin client over the control API. Every command is a CliCommand; the core's
// have runners that print for people, the features' are called through their routes generically.

import { access, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  ENV_FORMATS,
  EnvNameClash,
  EnvSchema,
  STEP_DECISIONS,
  TemplateError,
  appsInValues,
  coreRoutes,
  envOfApps,
  formatEnv,
  pathOf,
  renderTemplate,
  snapshotOfApps,
  templateTokens,
  tokenKey,
  type ChangeRequest,
  type CliArgument,
  type CliCommand,
  type Env,
  type EnvFormat,
  type LedgerToken,
  type LogLine,
  type NetworkSnapshot,
  type Plan,
  type PlanStep,
} from "@sandtable/model";
import { PRIVATE_FILE_MODE, writeFileAtomic } from "@sandtable/store";
import { ApiFailure, CliError, connect, type DaemonClient, type FetchLike } from "./client.ts";
import { LOCAL_COMMANDS, buildTable, findCommand, type CommandTable, type LocalCommand } from "./commands.ts";
import { deletable, formatDeletion, formatNetworks, machineNetworks, type MachineDocker, type MachineNetwork } from "./networks.ts";
import { runCheck, runDestroy, runStart, type DaemonProcess, type DestroyFlow, type StartDaemonOptions } from "./start.ts";
import { formatLogs, formatPlan, formatProgress, formatRisks, formatStatus, waitingSteps } from "./format.ts";

export interface CliIo {
  cwd: string;
  out(text: string): void;
  err(text: string): void;
  fetch: FetchLike;
  // Each feature's commands (commands.ts, FeatureCli).
  features: { feature: string; commands: CliCommand[] }[];
  sleep(ms: number): Promise<void>;
  // How often a followed plan is read, and for how long at most.
  pollMs?: number;
  waitLimitMs?: number;
  // How often a running step's progress line is printed while it says nothing new. Default 15 s.
  progressEveryMs?: number;
  // Asks the person at the terminal, and returns the answer. Absent when nobody can be asked: then
  // a command that would ask needs --yes instead.
  ask?: (question: string) => Promise<string>;
  // `start`: starts the daemon for a project as a child process, and resolves when the person asks to
  // stop with Ctrl-C. Absent where nothing can be started or waited for.
  startDaemon?: (options: StartDaemonOptions) => Promise<DaemonProcess>;
  untilInterrupted?: () => Promise<void>;
  // Runs the daemon in the foreground with these arguments, and resolves with its exit code. Absent
  // where no process can be started, such as in tests that do not need one.
  runDaemon?: (args: string[]) => Promise<number>;
  // Runs the MCP server on this process's standard input and output with these arguments, and
  // resolves with its exit code. Absent where no process can be started.
  runMcp?: (args: string[]) => Promise<number>;
  // How long `start` waits for the daemon it started to answer.
  daemonStartMs?: number;
  // start: what to say when the web UI the daemon serves is older than its sources, or null.
  webBuildWarning?: () => Promise<string | null>;
  // The Sandtable home (packages/home sandtableHome), where DARs named by URL are cached. Absent: a
  // spec that names one cannot be checked or started.
  home?: string;
  // docs: the built documentation site's index.html (packages/install docsDist), and how to open an
  // address in the person's browser, which resolves false when it could not. Absent: docs prints the
  // address instead.
  docsIndex?: string;
  openUrl?: (url: string) => Promise<boolean>;
  // version and --version: the version of this Sandtable, from its package.json (packages/install
  // versionOf). Absent: they say this CLI does not know it.
  version?: () => Promise<string>;
  // list and destroy --orphaned: Docker, through packages/runtime's driver. Absent: they say this CLI
  // cannot ask Docker here.
  docker?: MachineDocker;
}

// Exit codes: 0 done, 1 failed, 2 usage, 3 waiting for an approval this command did not give.
export const EXIT = { ok: 0, failed: 1, usage: 2, waiting: 3 } as const;

const BOOLEAN_FLAGS = new Set(["json", "wait", "no-wait", "approve-destructive", "yes", "help"]);

export interface ParsedArgs {
  words: string[];
  flags: Record<string, string | true>;
}

// `booleans` are the flags that take no value: the CLI's own, and a command's arguments of kind
// boolean. A boolean flag takes a following `true` or `false` as its value, so `--preview true`
// still reads as written. `lenient` lets a flag at the end go without a value, for the first pass,
// which only looks for the command's name.
export function parseArgv(argv: string[], booleans: ReadonlySet<string> = BOOLEAN_FLAGS, lenient = false): ParsedArgs {
  const words: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index] ?? "";
    if (token === "--") {
      words.push(...argv.slice(index + 1));
      break;
    }
    if (!token.startsWith("--")) {
      words.push(token);
      continue;
    }
    const body = token.slice(2);
    const equals = body.indexOf("=");
    if (equals !== -1) flags[body.slice(0, equals)] = body.slice(equals + 1);
    else if (booleans.has(body)) {
      const next = argv[index + 1];
      if (next === "true" || next === "false") {
        flags[body] = next;
        index++;
      } else flags[body] = true;
    } else {
      const value = argv[index + 1];
      if (value === undefined) {
        if (lenient) {
          flags[body] = true;
          continue;
        }
        throw new CliError(`--${body} needs a value`, EXIT.usage);
      }
      flags[body] = value;
      index++;
    }
  }
  return { words, flags };
}

// The flags that take no value for a command: the CLI's own and its boolean arguments.
export function booleanFlagsOf(command: CliCommand): Set<string> {
  return new Set([...BOOLEAN_FLAGS, ...command.arguments.filter((argument) => argument.kind === "boolean").map((argument) => argument.name)]);
}

function usageOf(command: Pick<CliCommand, "name" | "arguments"> | LocalCommand): string {
  const args = command.arguments.map((argument: Partial<CliArgument> & { name: string; required: boolean }) => {
    if (argument.kind === "boolean") return argument.required ? `--${argument.name}` : `[--${argument.name}]`;
    const name = argument.variadic === true ? `${argument.name}...` : argument.name;
    return argument.required ? `<${name}>` : `[${name}]`;
  });
  return [command.name, ...args].join(" ");
}

export function helpText(table: CommandTable): string {
  const rows = (items: { command: Pick<CliCommand, "name" | "summary" | "arguments"> | LocalCommand }[]): string[] => {
    const usages = items.map((item) => usageOf(item.command));
    const width = Math.max(...usages.map((usage) => usage.length));
    return items.map((item, index) => `  ${(usages[index] ?? "").padEnd(width)}  ${item.command.summary}`);
  };
  const lines = ["Usage: sandtable <command> [arguments] [--root <dir> | --spec <file>] [--json]", "", "Without a daemon to call first"];
  lines.push(...rows(LOCAL_COMMANDS.map((command) => ({ command }))));
  lines.push("", "Commands");
  lines.push(...rows(table.commands.filter((item) => item.feature === null)));
  const features = [...new Set(table.commands.map((item) => item.feature).filter((feature): feature is string => feature !== null))];
  for (const feature of features) {
    lines.push("", `Commands from the ${feature} feature`);
    lines.push(...rows(table.commands.filter((item) => item.feature === feature)));
  }
  lines.push(
    "",
    "Flags",
    "  --root <dir>             the project directory with sandtable.json (default: the current directory)",
    "  --spec <file>            the spec file, when it is not sandtable.json; its folder is the project directory",
    "  --json                   print what the daemon answered",
    "  --<argument> <value>     give an argument by name",
    "  --wait, --no-wait        follow a plan until it finishes (approve: off by default; up and down: on)",
    "  --approve-destructive    approve, up, and start: also approve steps that delete data, and uncertain steps",
    "  --yes                    up, down, and start: approve without asking. Needed when nobody can be asked",
    "",
    "Exit codes: 0 done, 1 failed, 2 usage, 3 a plan waits for an approval this command did not give.",
  );
  return lines.join("\n");
}

// Arguments by name: positionals in the order the command declares them, then --name flags.
// A variadic argument, the last one, takes every remaining word, or a --name flag split at commas
// and spaces.
function argumentsOf(command: CliCommand, rest: string[], flags: ParsedArgs["flags"]): Record<string, string[]> {
  const values: Record<string, string[]> = {};
  const variadic = command.arguments.at(-1)?.variadic === true;
  command.arguments.forEach((argument, index) => {
    const many = argument.variadic === true && index === command.arguments.length - 1;
    const taken = many ? rest.slice(index) : rest[index] === undefined ? [] : [rest[index] as string];
    if (taken.length > 0) values[argument.name] = taken;
    const flag = flags[argument.name];
    if (typeof flag === "string") values[argument.name] = many ? flag.split(/[\s,]+/).filter(Boolean) : [flag];
    else if (flag === true && argument.kind === "boolean") values[argument.name] = ["true"];
  });
  if (!variadic && rest.length > command.arguments.length)
    throw new CliError(`too many arguments for "${command.name}": ${rest.slice(command.arguments.length).join(" ")}`, EXIT.usage);
  for (const argument of command.arguments) {
    if (argument.required && values[argument.name] === undefined)
      throw new CliError(`"${command.name}" needs <${argument.name}>: ${argument.description}`, EXIT.usage);
  }
  return values;
}

// A value given on the command line: JSON when it reads as JSON, otherwise the text itself. For an
// argument without a kind.
function valueOf(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

// One word of an argument, read by its kind (model CLI_ARGUMENT_KINDS). A list is split at commas.
export function typedValue(argument: CliArgument, text: string, cwd: string): unknown {
  switch (argument.kind) {
    case undefined:
      return argument.in === "body" ? valueOf(text) : text;
    case "string":
      return text;
    case "boolean":
      if (text === "true") return true;
      if (text === "false") return false;
      throw new CliError(`--${argument.name} is a flag: give it alone, or as --${argument.name}=false. "${text}" is neither true nor false`, EXIT.usage);
    case "list":
      return text
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item !== "");
    case "integer":
      if (!/^-?\d+$/.test(text.trim())) throw new CliError(`--${argument.name} is a whole number, not "${text}"`, EXIT.usage);
      return Number(text.trim());
    case "json":
      try {
        return JSON.parse(text) as unknown;
      } catch (error) {
        throw new CliError(`<${argument.name}> must be JSON: ${error instanceof Error ? error.message : String(error)}`, EXIT.usage);
      }
    case "file":
      return resolve(cwd, text);
  }
}

// An argument's words as the value the request carries: a list for a variadic or list argument,
// otherwise the one value.
function requestValue(argument: CliArgument, given: string[], cwd: string): unknown {
  const typed = given.map((text) => typedValue(argument, text, cwd));
  if (argument.kind === "list") return typed.flat();
  return argument.variadic === true ? typed : typed[0];
}

// A value in a path or a query string.
function asText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

interface Context {
  client: DaemonClient;
  io: CliIo;
  flags: ParsedArgs["flags"];
  json: boolean;
}

type Runner = (ctx: Context, command: CliCommand, rest: string[]) => Promise<number>;

// Calls the command's route with its arguments and prints the answer as JSON. Features' commands run
// this way, without the CLI knowing the feature.
export const callRoute: Runner = async (ctx, command, rest) => {
  const values = argumentsOf(command, rest, ctx.flags);
  const pathParams: Record<string, string> = {};
  const query = new URLSearchParams();
  let body: Record<string, unknown> | undefined;
  for (const argument of command.arguments) {
    const given = values[argument.name];
    if (given === undefined || given.length === 0) continue;
    const value = requestValue(argument, given, ctx.io.cwd);
    if (argument.in === "path") pathParams[argument.name] = asText(value);
    else if (argument.in === "query") for (const item of Array.isArray(value) ? value : [value]) query.append(argument.name, asText(item));
    else (body ??= {})[argument.name] = value;
  }
  const search = query.toString();
  const path = pathOf(command.route, pathParams) + (search === "" ? "" : `?${search}`);
  const result = await ctx.client.call<unknown>(command.route.method, path, body);
  ctx.io.out(JSON.stringify(result, null, 2));
  return EXIT.ok;
};

// The apps `--app` names, refused when the network has no app by one of those ids.
function appsAsked(values: Record<string, string[] | undefined>, known: readonly { id: string }[]): string[] {
  const ids = appsInValues(values["app"] ?? []);
  const unknown = ids.filter((id) => !known.some((app) => app.id === id));
  if (unknown.length > 0) {
    const listed = known.length === 0 ? "it is composed of no app" : `its apps are ${known.map((app) => app.id).join(", ")}`;
    throw new CliError(`the network has no app ${unknown.join(", ")}: ${listed}`, EXIT.usage);
  }
  return ids;
}

const status: Runner = async (ctx, command, rest) => {
  const values = argumentsOf(command, rest, ctx.flags);
  const whole = await ctx.client.call<NetworkSnapshot>("GET", coreRoutes.network.path);
  const snapshot = snapshotOfApps(whole, appsAsked(values, whole.apps));
  ctx.io.out(ctx.json ? JSON.stringify(snapshot, null, 2) : formatStatus(snapshot));
  return EXIT.ok;
};

// Which waiting steps an approval without step ids covers: the disruptive ones. Steps that delete
// data, and uncertain steps, are approved only by name or with --approve-destructive.
function splitWaiting(plan: Plan): { disruptive: PlanStep[]; named: PlanStep[] } {
  const waiting = waitingSteps(plan);
  return {
    disruptive: waiting.filter((step) => step.class === "disruptive" && step.state === "awaiting-approval"),
    named: waiting.filter((step) => step.class === "destructive" || step.state === "uncertain"),
  };
}

// The command that approves every step waiting in a plan.
function approveCommand(plan: Plan): string {
  const { named } = splitWaiting(plan);
  return named.length === 0
    ? `sandtable approve ${plan.id}`
    : `sandtable approve ${plan.id} ${waitingSteps(plan)
        .map((step) => step.id)
        .join(" ")}`;
}

const plan: Runner = async (ctx) => {
  const made = await ctx.client.call<Plan>("POST", coreRoutes.planFromSpec.path);
  if (ctx.json) {
    ctx.io.out(JSON.stringify(made, null, 2));
    return EXIT.ok;
  }
  ctx.io.out(formatPlan(made));
  const waiting = waitingSteps(made);
  if (waiting.length > 0) {
    ctx.io.out(`\n${waiting.length} step${waiting.length === 1 ? "" : "s"} wait for approval. Approve with: ${approveCommand(made)}`);
  }
  return EXIT.ok;
};

const plans: Runner = async (ctx) => {
  const list = await ctx.client.call<Plan[]>("GET", coreRoutes.plans.path);
  if (ctx.json) ctx.io.out(JSON.stringify(list, null, 2));
  else if (list.length === 0) ctx.io.out("No plans yet.");
  else ctx.io.out(list.map((item) => `${item.id.padEnd(16)} ${item.state.padEnd(18)} ${item.createdAt}  ${item.title}`).join("\n"));
  return EXIT.ok;
};

async function approveSteps(ctx: Context, made: Plan, steps: string[]): Promise<Plan> {
  return ctx.client.call<Plan>("POST", pathOf(coreRoutes.approvePlan, { id: made.id }), { specRevision: made.specRevision, steps });
}

// Approves, unless the plan finished while the person read it: its safe steps run at once, and one
// of them can fail before the approval arrives. Then the plan as it ended, so the caller shows which
// step failed and why instead of the refused approval.
async function approveUnlessEnded(ctx: Context, made: Plan, steps: string[]): Promise<{ approved: Plan } | { ended: Plan }> {
  try {
    return { approved: await approveSteps(ctx, made, steps) };
  } catch (error) {
    if (!(error instanceof ApiFailure)) throw error;
    const current = await ctx.client.call<Plan>("GET", pathOf(coreRoutes.plan, { id: made.id }));
    if (current.state !== "failed" && current.state !== "cancelled" && current.state !== "done") throw error;
    if (!ctx.json)
      ctx.io.out(`\nPlan ${made.id} ${current.state === "done" ? "finished" : current.state} before the approval reached it, so nothing was approved.`);
    return { ended: current };
  }
}

// Reads the plan until it finishes, or until it waits for an approval nobody gave. Prints each step
// as it moves.
async function follow(ctx: Context, id: string): Promise<Plan> {
  const seen = new Map<string, string>();
  const deadline = Date.now() + (ctx.io.waitLimitMs ?? 60 * 60 * 1000);
  const every = ctx.io.progressEveryMs ?? 15_000;
  // While a step runs: a line when what it says changes, and otherwise every `every`, with how long
  // it has run, so a long step is seen to move.
  let shown: { step: string; progress: string | null; at: number } | null = null;
  const firstSeen = new Map<string, number>();
  for (;;) {
    const current = await ctx.client.call<Plan>("GET", pathOf(coreRoutes.plan, { id }));
    for (const step of current.steps) {
      if (seen.get(step.id) === step.state) continue;
      seen.set(step.id, step.state);
      if (step.state === "pending" || step.state === "awaiting-approval") continue;
      if (!ctx.json) ctx.io.out(`  ${step.state.padEnd(10)} ${step.id}${step.detail === null ? "" : `: ${step.detail}`}`);
    }
    const running = current.steps.find((step) => step.state === "running");
    if (running !== undefined && !ctx.json) {
      const now = Date.now();
      if (!firstSeen.has(running.id)) firstSeen.set(running.id, now);
      const progress = running.progress ?? null;
      if (shown === null || shown.step !== running.id) shown = { step: running.id, progress, at: now };
      else if (shown.progress !== progress || now - shown.at >= every) {
        const started = running.startedAt ? Date.parse(running.startedAt) : Number.NaN;
        ctx.io.out(formatProgress(running, current, Number.isFinite(started) ? started : (firstSeen.get(running.id) ?? now), now));
        shown = { step: running.id, progress, at: now };
      }
    }
    if (current.state === "done" || current.state === "failed" || current.state === "cancelled") return current;
    const next = current.steps.find((step) => step.state !== "done");
    if (current.state === "awaiting-approval" && next !== undefined && (next.state === "awaiting-approval" || next.state === "uncertain")) return current;
    if (Date.now() > deadline) {
      ctx.io.out(`Plan ${id} is still running. Follow it with: sandtable plans`);
      return current;
    }
    await ctx.io.sleep(ctx.io.pollMs ?? 1000);
  }
}

function outcome(ctx: Context, finished: Plan): number {
  if (ctx.json) ctx.io.out(JSON.stringify(finished, null, 2));
  if (finished.state === "done") {
    if (!ctx.json) ctx.io.out(`Plan ${finished.id} is done.`);
    return EXIT.ok;
  }
  if (finished.state === "awaiting-approval") {
    const waiting = waitingSteps(finished).map((step) => step.id);
    if (!ctx.json)
      ctx.io.out(`Plan ${finished.id} waits for approval of ${waiting.join(", ")}. Approve with: sandtable approve ${finished.id} ${waiting.join(" ")}`);
    return EXIT.waiting;
  }
  if (finished.state === "running") return EXIT.ok;
  if (!ctx.json) {
    // Which step failed and why: the step's error as the daemon recorded it.
    const failed = finished.steps.filter((step) => step.state === "failed");
    for (const step of failed) ctx.io.err(`${step.id} failed: ${step.detail ?? "no reason was recorded"}`);
    ctx.io.err(`Plan ${finished.id} ${finished.state}.`);
  }
  return EXIT.failed;
}

const approve: Runner = async (ctx, command, rest) => {
  const values = argumentsOf(command, rest, ctx.flags);
  const id = values["id"]?.[0] ?? "";
  const current = await ctx.client.call<Plan>("GET", pathOf(coreRoutes.plan, { id }));
  const { disruptive, named } = splitWaiting(current);
  let steps = values["steps"];
  if (steps === undefined) {
    if (named.length > 0 && ctx.flags["approve-destructive"] !== true) {
      ctx.io.out(`Plan ${id} has steps that delete data or are uncertain. They are approved only by name:`);
      ctx.io.out(formatRisks(named).join("\n"));
      ctx.io.out(`Approve every waiting step with: ${approveCommand(current)}`);
      return EXIT.waiting;
    }
    steps = [...disruptive, ...(ctx.flags["approve-destructive"] === true ? named : [])].map((step) => step.id);
  }
  if (steps.length === 0) {
    ctx.io.out(`Nothing in plan ${id} waits for approval.`);
    return EXIT.ok;
  }
  if (!ctx.json) {
    ctx.io.out(`Approving in plan ${id}, ${current.title}:`);
    ctx.io.out(formatRisks(current.steps.filter((step) => steps.includes(step.id))).join("\n"));
  }
  const answer = await approveUnlessEnded(ctx, current, steps);
  if ("ended" in answer) return outcome(ctx, answer.ended);
  const approved = answer.approved;
  if (ctx.flags["wait"] === true) return outcome(ctx, await follow(ctx, id));
  ctx.io.out(ctx.json ? JSON.stringify(approved, null, 2) : `Approved. Plan ${id} is ${approved.state}.`);
  return EXIT.ok;
};

const decide: Runner = async (ctx, command, rest) => {
  const values = argumentsOf(command, rest, ctx.flags);
  const id = values["id"]?.[0] ?? "";
  const step = values["step"]?.[0] ?? "";
  const decision = values["decision"]?.[0] ?? "";
  if (!(STEP_DECISIONS as readonly string[]).includes(decision))
    throw new CliError(`a decision is one of ${STEP_DECISIONS.join(", ")}, not "${decision}"`, EXIT.usage);
  const current = await ctx.client.call<Plan>("GET", pathOf(coreRoutes.plan, { id }));
  const decided = await ctx.client.call<Plan>("POST", pathOf(coreRoutes.decideStep, { id, step }), { specRevision: current.specRevision, decision });
  ctx.io.out(ctx.json ? JSON.stringify(decided, null, 2) : `Decided ${decision} for ${step}. Plan ${id} is ${decided.state}.`);
  return EXIT.ok;
};

const cancel: Runner = async (ctx, command, rest) => {
  const values = argumentsOf(command, rest, ctx.flags);
  let id = values["id"]?.[0];
  if (id === undefined) {
    const open = (await ctx.client.call<Plan[]>("GET", coreRoutes.plans.path)).find((item) => item.state === "running" || item.state === "awaiting-approval");
    if (open === undefined) {
      ctx.io.out("No plan is open.");
      return EXIT.ok;
    }
    id = open.id;
  }
  const cancelled = await ctx.client.call<Plan>("POST", pathOf(coreRoutes.cancelPlan, { id }));
  ctx.io.out(ctx.json ? JSON.stringify(cancelled, null, 2) : `Plan ${id} is ${cancelled.state}.`);
  return EXIT.ok;
};

const logs: Runner = async (ctx, command, rest) => {
  const values = argumentsOf(command, rest, ctx.flags);
  const tail = values["tail"]?.[0];
  const path = pathOf(coreRoutes.unitLogs, { id: values["id"]?.[0] ?? "" }) + (tail === undefined ? "" : `?tail=${encodeURIComponent(tail)}`);
  const lines = await ctx.client.call<LogLine[]>("GET", path);
  ctx.io.out(ctx.json ? JSON.stringify(lines, null, 2) : lines.length === 0 ? "No log lines." : formatLogs(lines));
  return EXIT.ok;
};

// The connection contract as the daemon serves it, checked against this CLI's version of it.
async function readEnv(ctx: Context): Promise<Env> {
  const parsed = EnvSchema.safeParse(await ctx.client.call<unknown>("GET", coreRoutes.env.path));
  if (!parsed.success) throw new CliError("the daemon's env is not version 1 of the connection contract: the daemon and this CLI come from different versions");
  return parsed.data;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// A template filled in: the tokens it asks for are minted first, after the whole template is checked.
async function fillTemplate(ctx: Context, path: string, env: Env): Promise<string> {
  let source: string;
  try {
    source = await readFile(path, "utf8");
  } catch (error) {
    throw new CliError(`${path} cannot be read: ${messageOf(error)}`);
  }
  try {
    const minted = new Map<string, string>();
    for (const wanted of templateTokens(source, env)) {
      const answer = await ctx.client.call<LedgerToken>("POST", coreRoutes.token.path, wanted);
      minted.set(tokenKey(wanted.unit, wanted.user), answer.token);
    }
    return renderTemplate(source, env, (unit, user) => minted.get(tokenKey(unit, user)));
  } catch (error) {
    if (error instanceof TemplateError)
      throw new CliError(`${path} cannot be filled in:\n${error.problems.map((problem) => `  line ${problem.line}: ${problem.message}`).join("\n")}`);
    throw error;
  }
}

const env: Runner = async (ctx, command, rest) => {
  const values = argumentsOf(command, rest, ctx.flags);
  const format = values["format"]?.[0] ?? "json";
  const template = values["template"]?.[0];
  const out = values["out"]?.[0];
  if (!(ENV_FORMATS as readonly string[]).includes(format)) throw new CliError(`--format is one of ${ENV_FORMATS.join(", ")}, not "${format}"`, EXIT.usage);
  if (template !== undefined && values["format"] !== undefined)
    throw new CliError("give --format or --template, not both: a template is its own format", EXIT.usage);
  const whole = await readEnv(ctx);
  // With --app, the apps' part only: their validators and their entries in apps.
  const contract = envOfApps(whole, appsAsked(values, whole.apps));
  let text: string;
  if (template !== undefined) text = await fillTemplate(ctx, resolve(ctx.io.cwd, template), contract);
  else {
    try {
      text = formatEnv(contract, format as EnvFormat);
    } catch (error) {
      if (error instanceof EnvNameClash) throw new CliError(error.message);
      throw error;
    }
  }
  if (out === undefined) {
    ctx.io.out(text.endsWith("\n") ? text.slice(0, -1) : text);
    return EXIT.ok;
  }
  // It holds tokens: readable by the person only, and replaced whole, never left half written.
  const path = resolve(ctx.io.cwd, out);
  try {
    await writeFileAtomic(path, text, PRIVATE_FILE_MODE);
  } catch (error) {
    throw new CliError(`${path} cannot be written: ${messageOf(error)}`);
  }
  ctx.io.out(`Wrote ${path}, readable by you only. Keep it out of git.`);
  return EXIT.ok;
};

// Just the token, so a script can take it: TOKEN=$(sandtable token alice-app --on bank-a).
const token: Runner = async (ctx, command, rest) => {
  const values = argumentsOf(command, rest, ctx.flags);
  const answer = await ctx.client.call<LedgerToken>("POST", coreRoutes.token.path, { unit: values["on"]?.[0] ?? "", user: values["user"]?.[0] ?? "" });
  ctx.io.out(ctx.json ? JSON.stringify(answer, null, 2) : answer.token);
  return EXIT.ok;
};

// up and down change every unit's run intent and approve the plan's disruptive steps, after printing
// what they interrupt. Steps that delete data are approved only with --approve-destructive.
function intentConvenience(intent: "running" | "stopped"): Runner {
  return async (ctx) => {
    const snapshot = await ctx.client.call<NetworkSnapshot>("GET", coreRoutes.network.path);
    const units = snapshot.units.filter((unit) => unit.inSpec).map((unit) => unit.id);
    const request: ChangeRequest = { baseRevision: snapshot.specRevision, changes: units.map((id) => ({ op: "set-intent", id, intent })) };
    const made = await ctx.client.call<Plan>("POST", coreRoutes.changeNetwork.path, request);
    if (made.steps.length === 0) {
      if (ctx.json) ctx.io.out(JSON.stringify(made, null, 2));
      else ctx.io.out("Nothing to do: the network already matches the spec.");
      return EXIT.ok;
    }
    if (!ctx.json) ctx.io.out(formatPlan(made));
    const waiting = waitingSteps(made);
    const { named } = splitWaiting(made);
    if (!ctx.json && waiting.length > 0) {
      ctx.io.out("\nThis interrupts or loses:");
      ctx.io.out(formatRisks(waiting).join("\n"));
    }
    // Steps that delete data are approved only when asked for, and then with the rest of the plan:
    // a partial approval of such a plan is refused.
    if (named.length > 0 && ctx.flags["approve-destructive"] !== true) {
      if (!ctx.json) {
        ctx.io.out(
          `\nNot approved, because some steps delete data or are uncertain: ${named.map((step) => step.id).join(", ")}. Nothing runs past them until they are.`,
        );
        ctx.io.out(`Approve the plan with: ${approveCommand(made)}, or run again with --approve-destructive`);
      }
      return outcome(ctx, await follow(ctx, made.id));
    }
    if (waiting.length > 0) {
      const confirmed =
        ctx.flags["yes"] === true || (ctx.io.ask !== undefined && /^y(es)?$/i.test((await ctx.io.ask("Approve and run these steps? [y/N] ")).trim()));
      if (!confirmed) {
        if (!ctx.json) {
          ctx.io.out(ctx.io.ask === undefined ? "\nNothing was approved: give --yes to approve without being asked." : "\nNothing was approved.");
          ctx.io.out(`Approve the plan later with: ${approveCommand(made)}`);
        }
        return EXIT.waiting;
      }
      const answer = await approveUnlessEnded(
        ctx,
        made,
        waiting.map((step) => step.id),
      );
      if ("ended" in answer) return outcome(ctx, answer.ended);
    }
    if (ctx.flags["no-wait"] === true) {
      if (!ctx.json) ctx.io.out(`Plan ${made.id} is running. Follow it with: sandtable plans`);
      return EXIT.ok;
    }
    if (!ctx.json) ctx.io.out("");
    return outcome(ctx, await follow(ctx, made.id));
  };
}

const CORE_RUNNERS: Readonly<Record<string, Runner>> = {
  status,
  plan,
  plans,
  approve,
  decide,
  cancel,
  logs,
  env,
  token,
  up: intentConvenience("running"),
  down: intentConvenience("stopped"),
};

export async function runCli(argv: string[], io: CliIo): Promise<number> {
  let parsed: ParsedArgs;
  let table: CommandTable;
  let found: ReturnType<typeof findCommand>;
  try {
    table = buildTable(io.features);
    // Which flags take no value depends on the command, so the command is found first, then the
    // arguments are read again with its boolean arguments known.
    // `sandtable --version`, as many commands answer it, is `sandtable version`. Only as the first
    // word, so a command's own --version argument is never taken for it.
    if (argv[0] === "--version") return await runVersion(io);
    const first = parseArgv(argv, BOOLEAN_FLAGS, true);
    if (first.words.length === 0 || first.words[0] === "help" || first.flags["help"] === true) {
      io.out(helpText(table));
      return first.words.length === 0 && first.flags["help"] !== true ? EXIT.usage : EXIT.ok;
    }
    const local = LOCAL_COMMANDS.find((command) => command.name === first.words[0]);
    if (local !== undefined) return await runLocal(local, argv, io);
    found = findCommand(table, first.words);
    if (found === null) {
      io.err(`unknown command "${first.words.join(" ")}". Run: sandtable help`);
      return EXIT.usage;
    }
    parsed = parseArgv(argv, booleanFlagsOf(found.command));
    found = findCommand(table, parsed.words);
    if (found === null) throw new CliError(`unknown command "${parsed.words.join(" ")}". Run: sandtable help`, EXIT.usage);
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return error instanceof CliError ? error.exitCode : EXIT.failed;
  }
  const { flags } = parsed;
  const spec = typeof flags["spec"] === "string" ? resolve(io.cwd, flags["spec"]) : undefined;
  const root = spec !== undefined ? dirname(spec) : resolve(io.cwd, typeof flags["root"] === "string" ? flags["root"] : ".");
  try {
    const client = await connect(root, io.fetch, spec);
    const runner = found.feature === null ? (CORE_RUNNERS[found.command.name] ?? callRoute) : callRoute;
    return await runner({ client, io, flags, json: flags["json"] === true }, found.command, found.rest);
  } catch (error) {
    return reported(io, error);
  }
}

// A failure said to the person, with the exit code it ends with.
function reported(io: CliIo, error: unknown): number {
  if (error instanceof CliError) {
    io.err(error.message);
    return error.exitCode;
  }
  if (error instanceof ApiFailure) {
    io.err(`error ${error.code}: ${error.message}`);
    if (Array.isArray(error.details)) {
      for (const detail of error.details as { path?: string; message?: string }[])
        io.err(`  ${detail.path ? `${detail.path}: ` : ""}${detail.message ?? JSON.stringify(detail)}`);
    } else if (error.details !== undefined) io.err(`  ${JSON.stringify(error.details)}`);
    return EXIT.failed;
  }
  throw error;
}

// version: the version of this Sandtable alone, such as 0.2.0, so a script can read it.
// destroy: the plan that deletes the network, approved only once the person types the network's name,
// or with --yes. Refused, the plan is cancelled, so no approval waits for it.
function destroyFlow(io: CliIo, flags: ParsedArgs["flags"]): DestroyFlow {
  return async (client, network) => {
    const ctx: Context = { client, io, flags, json: flags["json"] === true };
    const made = await client.call<Plan>("POST", coreRoutes.destroyNetwork.path);
    const waiting = waitingSteps(made);
    if (!ctx.json) {
      io.out(formatPlan(made));
      io.out("\nThis deletes:");
      io.out(formatRisks(waiting).join("\n"));
    }
    const confirmed =
      flags["yes"] === true || (io.ask !== undefined && (await io.ask(`\nType the network's name, ${network}, to delete it: `)).trim() === network);
    if (!confirmed) {
      await client.call<Plan>("POST", pathOf(coreRoutes.cancelPlan, { id: made.id }));
      if (!ctx.json) io.out(io.ask === undefined ? "\nNothing was deleted: give --yes to delete without being asked." : "\nNothing was deleted.");
      return EXIT.failed;
    }
    const answer = await approveUnlessEnded(
      ctx,
      made,
      waiting.map((step) => step.id),
    );
    if ("ended" in answer) return outcome(ctx, answer.ended);
    if (!ctx.json) io.out("");
    return outcome(ctx, await follow(ctx, made.id));
  };
}

// list: every Sandtable network on this machine, as Docker holds it, with no daemon.
async function runList(io: CliIo, json: boolean): Promise<number> {
  if (io.docker === undefined) throw new CliError("this CLI cannot ask Docker here");
  let networks: MachineNetwork[];
  try {
    networks = await machineNetworks(io.docker);
  } catch (error) {
    throw new CliError(`Docker could not be asked which networks it holds: ${messageOf(error)}`);
  }
  if (json)
    io.out(
      JSON.stringify(
        networks.map(({ discovered: _discovered, ...network }) => network),
        null,
        2,
      ),
    );
  else io.out(formatNetworks(networks).join("\n"));
  return EXIT.ok;
}

// destroy --orphaned: deletes what Docker holds of the networks whose folder no longer has them,
// after listing exactly what goes and the person typing "delete", or with --yes. A network whose
// owner is unknown is never among them. Docker is asked again afterwards, and anything left is said.
async function runOrphaned(io: CliIo, yes: boolean): Promise<number> {
  if (io.docker === undefined) throw new CliError("this CLI cannot ask Docker here");
  const docker = io.docker;
  let networks: MachineNetwork[];
  try {
    networks = await machineNetworks(docker);
  } catch (error) {
    throw new CliError(`Docker could not be asked which networks it holds, so nothing was deleted: ${messageOf(error)}`);
  }
  const orphans = networks.filter(deletable);
  // Orphaned, but sharing their project with containers that are not Sandtable's: left alone.
  const mixed = networks.filter((network) => network.orphaned !== null && network.unlabeled.length > 0);
  const unknown = networks.filter((network) => network.ownerUnknown);
  if (orphans.length === 0) {
    io.out("No orphaned networks: every Sandtable network on this machine still has its folder. sandtable list shows them.");
  } else {
    io.out("These networks' folders no longer have them, so no daemon can delete them. This deletes, with every node's ledger data:");
    for (const network of orphans) io.out(formatDeletion(network).join("\n"));
  }
  if (mixed.length > 0) {
    io.out(
      `\nLeft alone, because their projects also hold containers that are not Sandtable's: ${mixed.map((network) => `${network.project} (${network.unlabeled.join(", ")})`).join("; ")}.`,
    );
  }
  if (unknown.length > 0) {
    io.out(
      `\nLeft alone, because nothing says whose they are: ${unknown.map((network) => network.project).join(", ")}. If they are yours to delete, remove them with docker volume rm and docker network rm.`,
    );
  }
  if (orphans.length === 0) return EXIT.ok;
  const confirmed = yes || (io.ask !== undefined && (await io.ask('\nType "delete" to delete them: ')).trim() === "delete");
  if (!confirmed) {
    io.out(io.ask === undefined ? "\nNothing was deleted: give --yes to delete without being asked." : "\nNothing was deleted.");
    return EXIT.failed;
  }
  for (const network of orphans) {
    try {
      await docker.removeDiscovered(network.discovered);
      io.out(`Deleted ${network.network} (${network.project}).`);
    } catch (error) {
      io.err(`${network.project} was not deleted completely: ${messageOf(error)}`);
    }
  }
  // Asked again: what is left of them is said, never assumed gone.
  const after = await machineNetworks(docker);
  const left = after.filter((network) => orphans.some((orphan) => orphan.project === network.project));
  if (left.length > 0) {
    io.err(`Still on this machine: ${left.map((network) => network.project).join(", ")}. Run sandtable destroy --orphaned again, or see sandtable list.`);
    return EXIT.failed;
  }
  return EXIT.ok;
}

async function runVersion(io: CliIo): Promise<number> {
  if (io.version === undefined) return reported(io, new CliError("this CLI does not know its version"));
  try {
    io.out(await io.version());
    return EXIT.ok;
  } catch (error) {
    return reported(io, new CliError(`the version could not be read: ${error instanceof Error ? error.message : String(error)}`));
  }
}

// docs: the documentation that comes with this Sandtable, opened as a file in the browser, or its
// address printed. A page is a path such as start/install, the site's route after "#/".
async function runDocs(io: CliIo, page: string | undefined, print: boolean): Promise<number> {
  if (page !== undefined && !/^[a-z0-9-]+(?:\/[a-z0-9-]+)*$/.test(page)) throw new CliError(`a page is a path such as start/install, not ${page}`, EXIT.usage);
  if (io.docsIndex === undefined) throw new CliError("this CLI does not know where its documentation is");
  try {
    await access(io.docsIndex);
  } catch {
    throw new CliError(
      `the documentation is not built: ${io.docsIndex} is missing. In a checkout, build it with npm run build -w apps/docs, or serve it with npm run docs`,
    );
  }
  const url = `${pathToFileURL(io.docsIndex).href}${page === undefined ? "" : `#/${page}`}`;
  if (print || io.openUrl === undefined) {
    io.out(url);
    return EXIT.ok;
  }
  if (await io.openUrl(url)) {
    io.out(`Opened the documentation: ${url}`);
    return EXIT.ok;
  }
  io.out(`Could not open a browser. Open this address: ${url}`);
  return EXIT.ok;
}

// `start`, `check`, and `docs`: they need no --root. start and check find their project from the
// folder they are given.
async function runLocal(command: LocalCommand, argv: string[], io: CliIo): Promise<number> {
  // The daemon reads its own flags: they pass through untouched.
  if (command.name === "daemon") {
    if (io.runDaemon === undefined) return reported(io, new CliError("this CLI cannot start the daemon here"));
    const index = argv.indexOf("daemon");
    return await io.runDaemon(argv.slice(index + 1));
  }
  // So does the MCP server. Nothing is printed on standard output, which is the MCP client's.
  if (command.name === "mcp") {
    if (io.runMcp === undefined) return reported(io, new CliError("this CLI cannot start the MCP server here"));
    const index = argv.indexOf("mcp");
    return await io.runMcp(argv.slice(index + 1));
  }
  try {
    const own = command.name === "docs" ? ["print"] : command.name === "destroy" ? ["orphaned"] : [];
    const { words, flags } = parseArgv(argv, new Set([...BOOLEAN_FLAGS, ...own]));
    const given = words.slice(1);
    if (given.length > command.arguments.length)
      throw new CliError(`too many arguments for "${command.name}": ${given.slice(command.arguments.length).join(" ")}`, EXIT.usage);
    if (command.name === "version") return await runVersion(io);
    if (command.name === "list") return await runList(io, flags["json"] === true);
    if (command.name === "destroy" && flags["orphaned"] === true) {
      if (given.length > 0) throw new CliError("destroy --orphaned takes no folder: it deletes what is left of networks whose folder is gone", EXIT.usage);
      return await runOrphaned(io, flags["yes"] === true);
    }
    if (command.name === "destroy") return await runDestroy(io, given[0], destroyFlow(io, flags));
    if (command.name === "check") return await runCheck(io, given[0]);
    if (command.name === "docs") return await runDocs(io, given[0], flags["print"] === true);
    const up = CORE_RUNNERS["up"];
    const upCommand = buildTable([]).commands.find((item) => item.command.name === "up")?.command;
    if (up === undefined || upCommand === undefined) throw new CliError("this CLI has no up command");
    return await runStart(io, given[0], (client) => up({ client, io, flags, json: false }, upCommand, []));
  } catch (error) {
    return reported(io, error);
  }
}

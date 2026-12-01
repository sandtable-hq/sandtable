// `sandtable <command>`: a thin client over the control API. Every command is a CliCommand; the core's
// have runners that print for people, the features' are called through their routes generically.

import { dirname, resolve } from "node:path";
import {
  STEP_DECISIONS,
  coreRoutes,
  pathOf,
  type ChangeRequest,
  type CliArgument,
  type CliCommand,
  type Env,
  type LogLine,
  type NetworkSnapshot,
  type Plan,
  type PlanStep,
} from "@sandtable/model";
import { ApiFailure, CliError, connect, type DaemonClient, type FetchLike } from "./client.ts";
import { buildTable, findCommand, type CommandTable } from "./commands.ts";
import { formatLogs, formatPlan, formatRisks, formatStatus, waitingSteps } from "./format.ts";

export interface CliIo {
  cwd: string;
  out(text: string): void;
  err(text: string): void;
  fetch: FetchLike;
  features: { feature: string; commands: CliCommand[] }[];
  sleep(ms: number): Promise<void>;
  // How often a followed plan is read, and for how long at most.
  pollMs?: number;
  waitLimitMs?: number;
  // Asks the person at the terminal, and returns the answer. Absent when nobody can be asked: then
  // a command that would ask needs --yes instead.
  ask?: (question: string) => Promise<string>;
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

function usageOf(command: CliCommand): string {
  const args = command.arguments.map((argument) => {
    if (argument.kind === "boolean") return argument.required ? `--${argument.name}` : `[--${argument.name}]`;
    const name = argument.variadic === true ? `${argument.name}...` : argument.name;
    return argument.required ? `<${name}>` : `[${name}]`;
  });
  return [command.name, ...args].join(" ");
}

export function helpText(table: CommandTable): string {
  const rows = (items: CommandTable["commands"]): string[] => {
    const usages = items.map((item) => usageOf(item.command));
    const width = Math.max(...usages.map((usage) => usage.length));
    return items.map((item, index) => `  ${(usages[index] ?? "").padEnd(width)}  ${item.command.summary}`);
  };
  const lines = ["Usage: sandtable <command> [arguments] [--root <dir> | --spec <file>] [--json]", "", "Commands"];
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
    "  --approve-destructive    approve and up: also approve steps that delete data, and uncertain steps",
    "  --yes                    up and down: approve without asking. Needed when nobody can be asked",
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

const status: Runner = async (ctx) => {
  const snapshot = await ctx.client.call<NetworkSnapshot>("GET", coreRoutes.network.path);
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

// Reads the plan until it finishes, or until it waits for an approval nobody gave. Prints each step
// as it moves.
async function follow(ctx: Context, id: string): Promise<Plan> {
  const seen = new Map<string, string>();
  const deadline = Date.now() + (ctx.io.waitLimitMs ?? 60 * 60 * 1000);
  for (;;) {
    const current = await ctx.client.call<Plan>("GET", pathOf(coreRoutes.plan, { id }));
    for (const step of current.steps) {
      if (seen.get(step.id) === step.state) continue;
      seen.set(step.id, step.state);
      if (step.state === "pending" || step.state === "awaiting-approval") continue;
      if (!ctx.json) ctx.io.out(`  ${step.state.padEnd(10)} ${step.id}${step.detail === null ? "" : `: ${step.detail}`}`);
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
  if (!ctx.json) ctx.io.err(`Plan ${finished.id} ${finished.state}.`);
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
  const approved = await approveSteps(ctx, current, steps);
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

const env: Runner = async (ctx) => {
  ctx.io.out(JSON.stringify(await ctx.client.call<Env>("GET", coreRoutes.env.path), null, 2));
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
      await approveSteps(
        ctx,
        made,
        waiting.map((step) => step.id),
      );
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
    const first = parseArgv(argv, BOOLEAN_FLAGS, true);
    if (first.words.length === 0 || first.words[0] === "help" || first.flags["help"] === true) {
      io.out(helpText(table));
      return first.words.length === 0 && first.flags["help"] !== true ? EXIT.usage : EXIT.ok;
    }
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
}

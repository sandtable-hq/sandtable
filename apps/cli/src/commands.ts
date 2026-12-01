// The command table (PLAN.md section 10.6). The core's commands are CliCommand descriptions, written
// the way a feature writes its own in `features/<name>/shared`, and the table is built from both.
// A command without its own runner calls its route with its arguments: path arguments fill the
// path, query arguments the query string, and body arguments a JSON body.

import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { coreRoutes, type CliCommand } from "@sandtable/model";

export const CORE_COMMANDS: CliCommand[] = [
  { name: "status", summary: "Show hosts and units, with their observed status", route: coreRoutes.network, arguments: [] },
  {
    name: "plan",
    summary: "Make a plan from sandtable.json as it is on disk. Safe steps start; the rest wait for approval",
    route: coreRoutes.planFromSpec,
    arguments: [],
  },
  { name: "plans", summary: "List plans, newest first", route: coreRoutes.plans, arguments: [] },
  {
    name: "approve",
    summary:
      "Approve steps of a plan, after printing what they interrupt or lose. Without steps, the disruptive steps that wait; while steps that delete data or uncertain steps also wait, nothing is approved until you name them or pass --approve-destructive",
    route: coreRoutes.approvePlan,
    arguments: [
      { name: "id", description: "The plan", required: true, in: "path" },
      { name: "steps", description: "Step ids, separated by spaces", required: false, in: "body", variadic: true },
    ],
  },
  {
    name: "decide",
    summary:
      "Decide what happens to a step that ended uncertain: rerun, mark-done (you checked its effect is there), or reset (its unit's seed is applied from the start by the next plan)",
    route: coreRoutes.decideStep,
    arguments: [
      { name: "id", description: "The plan", required: true, in: "path" },
      { name: "step", description: "The uncertain step", required: true, in: "path" },
      { name: "decision", description: "rerun, mark-done, or reset", required: true, in: "body" },
    ],
  },
  {
    name: "cancel",
    summary: "Cancel a plan. Without a plan, the one that is not finished",
    route: coreRoutes.cancelPlan,
    arguments: [{ name: "id", description: "The plan", required: false, in: "path" }],
  },
  {
    name: "logs",
    summary: "Show a unit's log lines from the hosts it runs in",
    route: coreRoutes.unitLogs,
    arguments: [
      { name: "id", description: "The unit", required: true, in: "path" },
      { name: "tail", description: "How many lines to read from each host (default 500)", required: false, in: "query" },
    ],
  },
  { name: "env", summary: "Print endpoints, party ids, and admin tokens for applications, as JSON", route: coreRoutes.env, arguments: [] },
  {
    name: "up",
    summary: "Apply the spec and start every unit. Prints what is interrupted or lost, then approves the disruptive steps",
    route: coreRoutes.changeNetwork,
    arguments: [],
  },
  {
    name: "down",
    summary: "Stop every unit, keeping their data. Prints what is interrupted, then approves",
    route: coreRoutes.changeNetwork,
    arguments: [],
  },
];

function isCommand(value: unknown): value is CliCommand {
  if (typeof value !== "object" || value === null) return false;
  const command = value as Partial<CliCommand>;
  return (
    typeof command.name === "string" &&
    typeof command.summary === "string" &&
    typeof command.route === "object" &&
    command.route !== null &&
    typeof command.route.path === "string" &&
    typeof command.route.method === "string" &&
    Array.isArray(command.arguments)
  );
}

// Every features/<name>/shared/index.ts that exports `cliCommands`, in folder order.
export async function discoverCliCommands(featuresDir: string): Promise<{ feature: string; commands: CliCommand[] }[]> {
  let names: string[];
  try {
    names = (await readdir(featuresDir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
  const found: { feature: string; commands: CliCommand[] }[] = [];
  for (const name of names) {
    const entry = join(featuresDir, name, "shared", "index.ts");
    try {
      if (!(await stat(entry)).isFile()) continue;
    } catch {
      continue;
    }
    const loaded = (await import(pathToFileURL(entry).href)) as { cliCommands?: unknown };
    if (loaded.cliCommands === undefined) continue;
    if (!Array.isArray(loaded.cliCommands) || !loaded.cliCommands.every(isCommand)) throw new Error(`${entry}: cliCommands must be a list of CliCommand`);
    found.push({ feature: name, commands: loaded.cliCommands });
  }
  return found;
}

export interface CommandTable {
  commands: { command: CliCommand; feature: string | null }[];
}

// The core's commands, then each feature's. A name used twice is a build error.
export function buildTable(features: { feature: string; commands: CliCommand[] }[]): CommandTable {
  const commands: CommandTable["commands"] = CORE_COMMANDS.map((command) => ({ command, feature: null }));
  const names = new Set(commands.map((item) => item.command.name));
  for (const { feature, commands: own } of features) {
    for (const command of own) {
      const name = command.name.trim().replace(/\s+/g, " ");
      if (names.has(name)) throw new Error(`the command "${name}" of feature ${feature} is already taken`);
      const variadic = command.arguments.findIndex((argument) => argument.variadic === true);
      if (variadic !== -1 && (variadic !== command.arguments.length - 1 || command.arguments[variadic]?.in === "path"))
        throw new Error(`the command "${name}" of feature ${feature}: only its last argument may be variadic, and not a path argument`);
      if (!command.route.path.startsWith(`/api/${feature}`))
        throw new Error(`the command "${name}" of feature ${feature} calls ${command.route.path}, outside /api/${feature}`);
      names.add(name);
      commands.push({ command: { ...command, name }, feature });
    }
  }
  return { commands };
}

// The command the words name: the longest name that the words start with.
export function findCommand(table: CommandTable, words: string[]): { command: CliCommand; feature: string | null; rest: string[] } | null {
  let best: { command: CliCommand; feature: string | null; rest: string[] } | null = null;
  for (const item of table.commands) {
    const parts = item.command.name.split(" ");
    if (parts.length > words.length || !parts.every((part, index) => words[index] === part)) continue;
    if (best === null || parts.length > best.command.name.split(" ").length) best = { ...item, rest: words.slice(parts.length) };
  }
  return best;
}

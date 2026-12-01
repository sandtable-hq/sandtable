// The command table (PLAN.md section 10.6). The core's commands are CliCommand descriptions, written
// the way a feature writes its own in `features/<name>/shared`, and the table is built from both.
// A command without its own runner calls its route with its arguments: path arguments fill the
// path, query arguments the query string, and body arguments a JSON body.

import { readdir, stat } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { featureEntry, install, type Install } from "@sandtable/install";
import { coreRoutes, type CliArgument, type CliCommand, type ExampleCheck } from "@sandtable/model";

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
  {
    name: "env",
    summary:
      "Print what an application needs to reach the network: each unit's endpoints, party ids by alias, seeded users, and admin token. As JSON (the connection contract), a dotenv file, or shell export lines, or filled into a template of your own",
    route: coreRoutes.env,
    arguments: [
      { name: "format", description: "json (the default), dotenv, or shell", required: false, in: "query", kind: "string" },
      {
        name: "template",
        description:
          "A file to fill in instead, with placeholders such as {{ units.bank-a.endpoints.json-api }}, {{ units.bank-a.parties.alice }}, or {{ token bank-a alice-app }}, which mints a token",
        required: false,
        in: "query",
        kind: "file",
      },
      { name: "out", description: "Write to this file, readable by you only, instead of printing", required: false, in: "query", kind: "file" },
    ],
  },
  {
    name: "token",
    summary: "Print a Ledger API token for a user on a unit, as in: sandtable token alice-app --on bank-a. Send it as Authorization: Bearer <token>",
    route: coreRoutes.token,
    arguments: [
      {
        name: "user",
        description: "The ledger user id, such as alice-app, or ledger-api-user for the participant admin",
        required: true,
        in: "body",
        kind: "string",
      },
      { name: "on", description: "The unit whose participant the token is for, such as bank-a", required: true, in: "body", kind: "string" },
    ],
  },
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

// Commands the CLI runs itself, without a daemon to call first: `open` and `daemon` start one, and
// `check`, `examples`, and `new` need none. Their arguments are positional words, and their flags are their own.
export interface LocalCommand {
  name: string;
  summary: string;
  arguments: Pick<CliArgument, "name" | "description" | "required">[];
  // Written --name, or --name <value> when the flag takes one.
  flags?: { name: string; value?: string; description: string }[];
}

export const LOCAL_COMMANDS: LocalCommand[] = [
  {
    name: "open",
    summary:
      "Open an example: a folder where it is, a git URL cloned with your git into your Sandtable home, a spec URL downloaded into it, or hello, the example that ships with Sandtable, copied into it, with the files it names by URL checked against their sha256. Then start Sandtable for its folder and stay in the foreground, show what the example brings, ask before approving it (or take --yes), bring the network up as up does, and print Sandtable's address and each app's. Ctrl-C stops Sandtable and the app gateways. Without an argument, pick one of your recent examples",
    arguments: [
      {
        name: "source",
        description:
          "The example's folder or spec file; a git URL (https, ssh, file, or user@host:path), where #<ref> picks a branch or tag; an https or file URL of its sandtable.json; or hello, when no folder of that name is here. Default: pick from your recent examples",
        required: false,
      },
    ],
    flags: [
      { name: "into", value: "folder", description: "Clone or download into this folder instead of the home's examples/<name>" },
      { name: "update", description: "Pull a clone already there, fast-forward only, or download the spec again" },
      { name: "yes", description: "Approve without asking" },
    ],
  },
  {
    name: "daemon",
    summary:
      "Run Sandtable's daemon for a project in the foreground, as the person's own process: it prints the address of its UI with the session token, and Ctrl-C stops it. Every flag goes to the daemon as it is. open starts one for you; this is for running one by itself",
    arguments: [],
    flags: [
      { name: "root", value: "folder", description: "The project folder, whose sandtable.json is the spec (default: the current directory)" },
      { name: "spec", value: "file", description: "The spec file, when it is not sandtable.json; its folder is the project folder" },
      { name: "port", value: "port", description: "The port to listen on. Default 0: any free port" },
      { name: "dev-origin", value: "origin", description: "The one extra origin allowed, such as the web dev server's" },
      { name: "offline", description: "Only check the upstream files and protos already in the cache, never fetch or copy them" },
      { name: "frozen", description: "Refuse a plan whose seed DARs differ from the lock, instead of updating the lock" },
    ],
  },
  {
    name: "check",
    summary:
      "Check an example without a daemon: the spec is valid, every file it names exists (DARs, UI folders with index.html, the guide; a file named by URL is downloaded and checked against its sha256 first), every DAR has the sha256 its entry gives, and every app's users are seeded on its units. Prints every problem with its path",
    arguments: [{ name: "folder", description: "The example's folder, or its spec file (default: the current directory)", required: false }],
  },
  {
    name: "examples",
    summary: "List your recent examples, newest first: each one's network, when you opened it, the command that opens it, and where it came from",
    arguments: [],
    flags: [{ name: "json", description: "Print the list as JSON" }],
  },
  {
    name: "new",
    summary:
      "Start an example of your own from the template that ships with Sandtable: a spec with an SV, two validators, two parties, and their users, a Daml model and its DAR, a static UI with the client module, and a guide, copied into a new folder. The network is named after the folder when the folder's name is a network name. Check it with check, and open it with open",
    arguments: [{ name: "folder", description: "The folder to make. It must not exist yet, or be empty", required: true }],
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

function isExampleCheck(value: unknown): value is ExampleCheck {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Partial<ExampleCheck>).name === "string" &&
    typeof (value as Partial<ExampleCheck>).run === "function"
  );
}

// What a feature brings to the CLI: its commands, and the checks `sandtable check` runs on an example.
export interface FeatureCli {
  feature: string;
  commands: CliCommand[];
  exampleChecks?: ExampleCheck[];
}

// Every features/<name>/shared/index.ts that exports `cliCommands` or `exampleChecks`, in folder order.
// In the installed package each one is index.js (packages/install).
export async function discoverCliCommands(featuresDir: string, moduleExtension: Install["moduleExtension"] = install.moduleExtension): Promise<FeatureCli[]> {
  let names: string[];
  try {
    names = (await readdir(featuresDir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
  const found: FeatureCli[] = [];
  for (const name of names) {
    const entry = featureEntry({ features: featuresDir, moduleExtension }, name, "shared");
    try {
      if (!(await stat(entry)).isFile()) continue;
    } catch {
      continue;
    }
    const loaded = (await import(pathToFileURL(entry).href)) as { cliCommands?: unknown; exampleChecks?: unknown };
    if (loaded.cliCommands === undefined && loaded.exampleChecks === undefined) continue;
    const commands = loaded.cliCommands ?? [];
    if (!Array.isArray(commands) || !commands.every(isCommand)) throw new Error(`${entry}: cliCommands must be a list of CliCommand`);
    if (loaded.exampleChecks === undefined) {
      found.push({ feature: name, commands });
      continue;
    }
    if (!Array.isArray(loaded.exampleChecks) || !loaded.exampleChecks.every(isExampleCheck))
      throw new Error(`${entry}: exampleChecks must be a list of ExampleCheck`);
    found.push({ feature: name, commands, exampleChecks: loaded.exampleChecks });
  }
  return found;
}

export interface CommandTable {
  commands: { command: CliCommand; feature: string | null }[];
}

// The core's commands, then each feature's. A name used twice is a build error.
export function buildTable(features: { feature: string; commands: CliCommand[] }[]): CommandTable {
  const commands: CommandTable["commands"] = CORE_COMMANDS.map((command) => ({ command, feature: null }));
  const names = new Set([...commands.map((item) => item.command.name), ...LOCAL_COMMANDS.map((command) => command.name)]);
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

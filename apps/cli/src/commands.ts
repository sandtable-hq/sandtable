// The command table (PLAN.md section 10.6). The core's commands are CliCommand descriptions, written
// the way a feature writes its own in `features/<name>/shared`, and the table is built from both.
// A command without its own runner calls its route with its arguments: path arguments fill the
// path, query arguments the query string, and body arguments a JSON body.

import { readdir, stat } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { featureEntry, install, type Install } from "@sandtable/install";
import { coreRoutes, type CliArgument, type CliCommand } from "@sandtable/model";

// The app filter (PLAN.md v6, phase A8): only what belongs to these apps.
const APP_ARGUMENT: CliArgument = {
  name: "app",
  description: "Only what belongs to this app, by the id its app spec gives it. Several separated by commas",
  required: false,
  in: "query",
  kind: "string",
};

export const CORE_COMMANDS: CliCommand[] = [
  {
    name: "status",
    summary: "Show hosts and units, with their observed status",
    route: coreRoutes.network,
    arguments: [APP_ARGUMENT],
  },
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
      APP_ARGUMENT,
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

// Commands the CLI runs itself, without a daemon to call first: `start` and `daemon` start one,
// `mcp` starts the MCP server, which finds one itself, `destroy` uses a running one or starts one for
// as long as it takes, and `check`, `docs`, and `version` need none. Their arguments are positional words, and their flags are their own.
export interface LocalCommand {
  name: string;
  summary: string;
  arguments: Pick<CliArgument, "name" | "description" | "required">[];
  // Written --name, or --name <value> when the flag takes one.
  flags?: { name: string; value?: string; description: string }[];
}

export const LOCAL_COMMANDS: LocalCommand[] = [
  {
    name: "start",
    summary:
      "Start Sandtable for a project folder on this machine: check its spec, and with a sandtable/v2 spec every app spec it lists, put the app specs and DARs it names by URL in place, each checked against its sha256, start Sandtable for the folder and stay in the foreground, print its address, and bring the network up as up does, asking before it approves (or take --yes). Ctrl-C stops Sandtable and says what of the network keeps running",
    arguments: [{ name: "folder", description: "The project's folder, or its spec file (default: the current directory)", required: false }],
    flags: [
      { name: "yes", description: "Approve without asking" },
      { name: "approve-destructive", description: "Also approve steps that delete data, and uncertain steps" },
    ],
  },
  {
    name: "daemon",
    summary:
      "Run Sandtable's daemon for a project in the foreground, as the person's own process: it prints the address of its UI with the session token, and Ctrl-C stops it. Every flag goes to the daemon as it is. start starts one for you; this is for running one by itself",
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
    name: "mcp",
    summary:
      "Run Sandtable's MCP server for a coding agent, over standard input and output: an MCP client starts it, not a person. With --docs-only it offers only the documentation tools and needs no network, daemon, or token. Otherwise it reads the agent's token from SANDTABLE_AGENT_TOKEN, which the Agents screen and agents add give. Every flag goes to the server as it is",
    arguments: [],
    flags: [
      { name: "docs-only", description: "Serve only docs_search and docs_read, for this Sandtable's documentation, with no project" },
      { name: "root", value: "folder", description: "The project folder, whose sandtable.json is the spec (default: the current directory)" },
      { name: "network", value: "name", description: "The network's name, when it is not the one the spec names" },
      { name: "spec", value: "file", description: "The spec file, when it is not sandtable.json; its folder is the project folder" },
    ],
  },
  {
    name: "check",
    summary:
      "Check a project without a daemon: the spec is valid, and with a sandtable/v2 spec every app spec it lists and the rules across them, every DAR it names exists (an app spec or DAR named by URL is downloaded and checked against its sha256 first), and every DAR has the sha256 its entry gives. Prints every problem with its file and path",
    arguments: [{ name: "folder", description: "The project's folder, or its spec file (default: the current directory)", required: false }],
  },
  {
    name: "docs",
    summary:
      "Open Sandtable's documentation in the browser: the copy that comes with this Sandtable, so it describes the version you run. It needs no network connection",
    arguments: [{ name: "page", description: "A page, such as start/install or ui/traffic (default: the overview)", required: false }],
    flags: [{ name: "print", description: "Print the documentation's address instead of opening it" }],
  },
  {
    name: "destroy",
    summary:
      "Delete a project folder's network: every container, volume, and Docker network of it, with every node's ledger data, and what Sandtable records of it. Prints what it deletes and asks you to type the network's name first (or take --yes). The spec, the lock, and your DARs are kept. Without a daemon running, starts one for as long as it takes",
    arguments: [{ name: "folder", description: "The project's folder, or its spec file (default: the current directory)", required: false }],
    flags: [
      { name: "yes", description: "Delete without asking" },
      {
        name: "orphaned",
        description:
          "Instead of a folder's network, delete what Docker holds of the networks whose folder no longer has them, as sandtable list marks them, with no daemon",
      },
    ],
  },
  {
    name: "list",
    summary:
      "List every Sandtable network on this machine as Docker holds it, with no daemon: its status, the size of its volumes, and its folder, and which are orphaned, because their folder is gone or no longer has them",
    arguments: [],
    flags: [{ name: "json", description: "Print the networks as JSON" }],
  },
  {
    name: "version",
    summary: "Print the version of Sandtable you are running, such as 0.2.0. sandtable --version does the same",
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

// What a feature brings to the CLI: its commands.
export interface FeatureCli {
  feature: string;
  commands: CliCommand[];
}

// Every features/<name>/shared/index.ts that exports `cliCommands`, in folder order.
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
    const loaded = (await import(pathToFileURL(entry).href)) as { cliCommands?: unknown };
    if (loaded.cliCommands === undefined) continue;
    const commands = loaded.cliCommands;
    if (!Array.isArray(commands) || !commands.every(isCommand)) throw new Error(`${entry}: cliCommands must be a list of CliCommand`);
    found.push({ feature: name, commands });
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

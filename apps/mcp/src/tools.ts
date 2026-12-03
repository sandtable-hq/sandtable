// The tools. The core's are written here, each with its schema, because changing the network and
// approving plans need care an agent should not have to know about. Every feature's are built from
// the CLI commands it declares in its shared/ folder, the way the CLI builds its table, so a new
// feature command is a new tool without this app knowing the feature.

import { createHash } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import {
  ENV_FORMATS,
  PublicEnvSchema,
  NetworkChangeSchema,
  STEP_DECISIONS,
  TokenRequestSchema,
  appsInValues,
  coreRoutes,
  envOfApps,
  formatEnv,
  pathOf,
  routeAccess,
  snapshotOfApps,
  type CliArgument,
  type CliCommand,
  type HttpMethod,
  type NetworkSnapshot,
  type Plan,
  type PlanStep,
  type RouteAccess,
} from "@sandtable/model";
import type { AgentClient } from "./daemon.ts";
import type { ToolAnnotations, ToolDescription } from "./protocol.ts";

// A tool's answer: a value, sent as JSON, or text for the model to read.
export type ToolAnswer = { text: string } | { json: unknown };

export interface Tool {
  description: ToolDescription;
  // Who may call it, as the route it calls declares (model ROUTE_ACCESS).
  access: RouteAccess;
  run(args: Record<string, unknown>, client: AgentClient): Promise<ToolAnswer>;
}

// Arguments the tool cannot use. The model gets the message and can try again.
export class ArgumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArgumentError";
  }
}

export const READ: ToolAnnotations = { readOnlyHint: true, idempotentHint: true, openWorldHint: false };
const CHANGE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const RISKY: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

// A JSON Schema for a tool's input, from a zod schema, without the $schema line a nested schema
// does not carry.
function inputSchemaOf(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  delete json["$schema"];
  return json;
}

function parse<T>(schema: z.ZodType<T>, args: Record<string, unknown>): T {
  const checked = schema.safeParse(args);
  if (checked.success) return checked.data;
  throw new ArgumentError(
    `The arguments are not valid: ${checked.error.issues.map((issue) => `${issue.path.length === 0 ? "(arguments)" : issue.path.join(".")}: ${issue.message}`).join("; ")}`,
  );
}

export function coreTool<T extends Record<string, unknown>>(
  definition: { name: string; title: string; description: string; access: RouteAccess; annotations: ToolAnnotations; input: z.ZodType<T> },
  run: (args: T, client: AgentClient) => Promise<ToolAnswer>,
): Tool {
  return {
    description: {
      name: definition.name,
      title: definition.title,
      description: definition.description,
      inputSchema: inputSchemaOf(definition.input),
      annotations: { title: definition.title, ...definition.annotations },
    },
    access: definition.access,
    run: async (args, client) => run(parse(definition.input, args), client),
  };
}

const NONE = z.strictObject({});
const planId = z.string().min(1).describe("The plan's id, as list_plans and change_network give it");

export const FINAL_PLAN_STATES: readonly Plan["state"][] = ["done", "failed", "cancelled"];
const waiting = (plan: Plan): PlanStep[] => plan.steps.filter((step) => step.state === "awaiting-approval" || step.state === "uncertain");

// What a plan asks of the person, for a model to pass on.
function nextSteps(plan: Plan): string {
  const asks = waiting(plan);
  if (asks.length === 0) return plan.state === "running" ? `Plan ${plan.id} is running. Follow it with get_plan.` : `Plan ${plan.id} is ${plan.state}.`;
  return `Plan ${plan.id} waits for approval of ${asks.map((step) => step.id).join(", ")}. Call approve_plan to see what they interrupt or lose before anything is approved.`;
}

// The code an approval must repeat: it changes when the plan's revision or the steps change, so an
// approval always matches what the person was told.
export function confirmationOf(plan: Plan, steps: readonly string[]): string {
  return createHash("sha256")
    .update(`${plan.id}\n${plan.specRevision}\n${[...steps].sort().join(",")}`)
    .digest("hex")
    .slice(0, 8);
}

// Ends a sentence that does not end already.
const sentence = (text: string): string => (/[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

// What approving the steps does, step by step, before anything runs (AGENTS.md, Correctness).
export function statementOf(plan: Plan, steps: readonly PlanStep[]): string {
  const lines = [`Plan ${plan.id}, "${plan.title}". Approving these steps:`];
  for (const step of steps) {
    lines.push(`- ${step.id} (${step.class}): ${sentence(step.title)}`);
    if (step.state === "uncertain") lines.push(`  Uncertain: ${sentence(step.detail ?? "it was interrupted, and whether it took effect cannot be checked")}`);
    if (step.interrupts !== null) lines.push(`  Interrupts: ${sentence(step.interrupts)}`);
    if (step.loses !== null) lines.push(`  Loses: ${sentence(step.loses)} This cannot be undone.`);
  }
  if (plan.restart !== null && steps.some((step) => step.id === plan.restart?.stepId))
    lines.push(`It restarts the shared hosts ${plan.restart.hosts.join(", ")}: every node is away for about ${plan.restart.expectedSeconds} seconds.`);
  return lines.join("\n");
}

// The app filter (PLAN.md v6, phase A8): an app id, or several separated by commas.
const APP_INPUT = z
  .string()
  .optional()
  .describe("Only what belongs to this app, by the id its app spec gives it. Several separated by commas. network_status lists the apps");

// The apps `app` names, refused when the network has no app by one of those ids.
function appsAsked(app: string | undefined, known: readonly { id: string }[]): string[] {
  const ids = appsInValues(app === undefined ? [] : [app]);
  const unknown = ids.filter((id) => !known.some((item) => item.id === id));
  if (unknown.length > 0)
    throw new ArgumentError(
      `The network has no app ${unknown.join(", ")}: ${known.length === 0 ? "it is composed of no app" : `its apps are ${known.map((item) => item.id).join(", ")}`}.`,
    );
  return ids;
}

export const CORE_TOOLS: readonly Tool[] = [
  coreTool(
    {
      name: "network_status",
      title: "Network status",
      description:
        "The network as observed now: its hosts and units (the SV and the validators), each unit's status and run intent, endpoints, memory, the apps it is composed of, and the spec revision changes are made against. With app, only those apps' validators.",
      access: "read",
      annotations: READ,
      input: z.strictObject({ app: APP_INPUT }),
    },
    async ({ app }, client) => {
      const snapshot = await client.call<NetworkSnapshot>("GET", coreRoutes.network.path);
      return { json: snapshotOfApps(snapshot, appsAsked(app, snapshot.apps)) };
    },
  ),
  coreTool(
    {
      name: "network_env",
      title: "Endpoints and parties",
      description:
        "What an application needs to reach the network, the connection contract without its secrets: each unit's kind, endpoints, its parties' ids by alias, and the ledger users the spec seeds on it, and each app's validators, parties by alias, and users. As JSON, or as the dotenv file or shell export lines `sandtable env --format` writes, with SANDTABLE_<UNIT>_<ENDPOINT>, SANDTABLE_<UNIT>_PARTY_<ALIAS>, and SANDTABLE_APP_<APP>_PARTY_<ALIAS> variables. With app, that app's part only. For a token, use mint_token, which needs operate access.",
      access: routeAccess(coreRoutes.publicEnv),
      annotations: READ,
      input: z.strictObject({ format: z.enum(ENV_FORMATS).optional().describe("json (the default), dotenv, or shell"), app: APP_INPUT }),
    },
    async ({ format, app }, client) => {
      const env = await client.call<unknown>("GET", coreRoutes.publicEnv.path);
      if ((format === undefined || format === "json") && app === undefined) return { json: env };
      const parsed = PublicEnvSchema.safeParse(env);
      if (!parsed.success) {
        throw new ArgumentError(
          "The daemon's env is not version 1 of the connection contract, so it cannot be narrowed to an app or written as a dotenv file or shell lines. Ask for json, with no app.",
        );
      }
      const narrowed = envOfApps(parsed.data, appsAsked(app, parsed.data.apps));
      if (format === undefined || format === "json") return { json: narrowed };
      return { text: formatEnv(narrowed, format) };
    },
  ),
  coreTool(
    {
      name: "mint_token",
      title: "Ledger API token",
      description:
        "A Ledger API token for a ledger user on a unit, to send as `Authorization: Bearer <token>` to that unit's JSON or gRPC Ledger API (network_env lists the endpoints and the users the spec seeds). It carries that user's rights. Tokens are HS256 JWTs signed with upstream's public demo secret, for a local network that never holds real value.",
      access: routeAccess(coreRoutes.token),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      input: z.strictObject({
        unit: TokenRequestSchema.shape.unit.describe("The unit whose participant the token is for, such as bank-a"),
        user: TokenRequestSchema.shape.user.describe("The ledger user id, such as alice-app, or ledger-api-user for the participant admin"),
      }),
    },
    async (args, client) => ({ json: await client.call("POST", coreRoutes.token.path, args) }),
  ),
  coreTool(
    {
      name: "list_plans",
      title: "Plans",
      description: "Every plan, newest first: its state, and each step's class and state.",
      access: "read",
      annotations: READ,
      input: NONE,
    },
    async (_args, client) => ({ json: await client.call("GET", coreRoutes.plans.path) }),
  ),
  coreTool(
    {
      name: "get_plan",
      title: "Plan",
      description: "One plan: each step's class (safe, disruptive, destructive), state, what it interrupts or loses, and why a step failed.",
      access: "read",
      annotations: READ,
      input: z.strictObject({ plan: planId }),
    },
    async ({ plan }, client) => ({ json: await client.call("GET", pathOf(coreRoutes.plan, { id: plan })) }),
  ),
  coreTool(
    {
      name: "unit_logs",
      title: "Unit logs",
      description: "A unit's log lines from the hosts it runs in, oldest first.",
      access: "read",
      annotations: READ,
      input: z.strictObject({
        unit: z.string().min(1).describe("The unit, such as bank-a or global"),
        tail: z.number().int().min(1).max(10_000).optional().describe("How many lines to read from each host. Default 500"),
      }),
    },
    async ({ unit, tail }, client) => ({
      json: await client.call("GET", `${pathOf(coreRoutes.unitLogs, { id: unit })}${tail === undefined ? "" : `?tail=${tail}`}`),
    }),
  ),
  coreTool(
    {
      name: "change_network",
      title: "Change the network",
      description:
        "Writes changes into the spec (sandtable.json) and makes a plan for them: add a validator, remove a unit, set a unit's run intent (running, stopped, parked, offline), or adopt a party, user, or DAR into the seed. Safe steps start at once. Steps that interrupt nodes or delete data wait: call approve_plan for them.",
      access: "change",
      annotations: CHANGE,
      input: z.strictObject({
        changes: z.array(NetworkChangeSchema).min(1).describe("The changes, applied in order"),
        baseRevision: z.string().min(1).optional().describe("The spec revision the changes are made against. Defaults to the current one"),
      }),
    },
    async ({ changes, baseRevision }, client) => {
      const base = baseRevision ?? (await client.call<NetworkSnapshot>("GET", coreRoutes.network.path)).specRevision;
      const plan = await client.call<Plan>("POST", coreRoutes.changeNetwork.path, { baseRevision: base, changes });
      return { text: `${JSON.stringify(plan, null, 2)}\n\n${nextSteps(plan)}` };
    },
  ),
  coreTool(
    {
      name: "plan_from_spec",
      title: "Plan from the spec",
      description:
        "Makes a plan from sandtable.json as it is on disk, after someone edited it by hand. Safe steps start at once; the rest wait for approve_plan.",
      access: "change",
      annotations: CHANGE,
      input: NONE,
    },
    async (_args, client) => {
      const plan = await client.call<Plan>("POST", coreRoutes.planFromSpec.path);
      return { text: `${JSON.stringify(plan, null, 2)}\n\n${nextSteps(plan)}` };
    },
  ),
  coreTool(
    {
      name: "approve_plan",
      title: "Approve plan steps",
      description:
        "Approves steps of a plan that wait for approval. The first call approves nothing: it states what each step interrupts or loses and returns a confirmation code. Tell the person, and only once they agree, call again with the same steps and the code. Steps that delete data cannot be undone.",
      access: "change",
      annotations: RISKY,
      input: z.strictObject({
        plan: planId,
        steps: z.array(z.string().min(1)).min(1).optional().describe("Step ids. Defaults to every step that waits for approval"),
        confirmation: z.string().optional().describe("The code the first call returned, once the person agreed"),
      }),
    },
    async ({ plan: id, steps, confirmation }, client) => {
      const plan = await client.call<Plan>("GET", pathOf(coreRoutes.plan, { id }));
      const asks = waiting(plan);
      if (asks.length === 0) return { text: `Nothing in plan ${plan.id} waits for approval. ${nextSteps(plan)}` };
      const named = steps ?? asks.map((step) => step.id);
      const unknown = named.filter((step) => !asks.some((ask) => ask.id === step));
      if (unknown.length > 0)
        throw new ArgumentError(
          `${unknown.join(", ")} ${unknown.length === 1 ? "does" : "do"} not wait for approval in plan ${plan.id}. Waiting: ${asks.map((step) => step.id).join(", ")}`,
        );
      const chosen = asks.filter((step) => named.includes(step.id));
      const code = confirmationOf(plan, named);
      if (confirmation !== code) {
        const stale =
          confirmation === undefined ? "" : "The confirmation does not match these steps of this revision of the plan, so nothing was approved.\n\n";
        return {
          text: `${stale}${statementOf(plan, chosen)}\n\nNothing is approved yet. Tell the person what these steps interrupt or lose. Only if they agree, call approve_plan again with plan "${plan.id}", steps ${JSON.stringify(named)}, and confirmation "${code}".`,
        };
      }
      const approved = await client.call<Plan>("POST", pathOf(coreRoutes.approvePlan, { id: plan.id }), { specRevision: plan.specRevision, steps: named });
      return { text: `Approved ${named.join(", ")}.\n\n${JSON.stringify(approved, null, 2)}\n\n${nextSteps(approved)}` };
    },
  ),
  coreTool(
    {
      name: "decide_step",
      title: "Decide an uncertain step",
      description:
        "Decides what happens to a step that ended uncertain (interrupted, and its effect cannot be checked): rerun it, mark-done (the person checked its effect is there), or reset (forget what Sandtable recorded about its unit's seed and cancel the plan, so the next plan applies the seed from the start). Ask the person which.",
      access: "change",
      annotations: RISKY,
      input: z.strictObject({
        plan: planId,
        step: z.string().min(1).describe("The uncertain step"),
        decision: z.enum(STEP_DECISIONS).describe("rerun, mark-done, or reset, as the person decided"),
      }),
    },
    async ({ plan: id, step, decision }, client) => {
      const plan = await client.call<Plan>("GET", pathOf(coreRoutes.plan, { id }));
      const decided = await client.call<Plan>("POST", pathOf(coreRoutes.decideStep, { id: plan.id, step }), { specRevision: plan.specRevision, decision });
      return { text: `${JSON.stringify(decided, null, 2)}\n\n${nextSteps(decided)}` };
    },
  ),
  coreTool(
    {
      name: "cancel_plan",
      title: "Cancel a plan",
      description: "Cancels a plan: steps that have not started do not run. Without a plan, the one that is not finished.",
      access: "change",
      annotations: CHANGE,
      input: z.strictObject({ plan: planId.optional() }),
    },
    async ({ plan }, client) => {
      let id = plan;
      if (id === undefined) {
        const open = (await client.call<Plan[]>("GET", coreRoutes.plans.path)).find((candidate) => !FINAL_PLAN_STATES.includes(candidate.state));
        if (open === undefined) return { text: "No plan is open, so there is nothing to cancel." };
        id = open.id;
      }
      return { json: await client.call("POST", pathOf(coreRoutes.cancelPlan, { id })) };
    },
  ),
];

// ---------------------------------------------------------------------------------------------
// Feature tools, from CLI commands

// "deploy dar" of feature deploy is deploy_dar; "add" of feature network is network_add.
export function toolNameOf(feature: string, command: string): string {
  const words = command.trim().split(/\s+/);
  const named = words[0] === feature ? words : [feature, ...words];
  return named.join("_").replace(/[^A-Za-z0-9_-]/g, "_");
}

// A command's summary and its arguments' descriptions are written for the CLI, which takes
// `--offset`. A tool takes the argument `offset`, so a flag that names one of the command's
// arguments is written as the argument: "Without --unit" reads "Without unit", and
// "--vetAllPackages=false" reads "vetAllPackages false".
export function asToolText(text: string, names: ReadonlySet<string>): string {
  return text.replace(/--([A-Za-z][\w-]*)(=?)/g, (flag: string, name: string, equals: string) =>
    names.has(name) ? `${name}${equals === "" ? "" : " "}` : flag,
  );
}

function argumentSchema(argument: CliArgument, names: ReadonlySet<string>): Record<string, unknown> {
  let schema: Record<string, unknown> = {};
  let note = "";
  switch (argument.kind) {
    case "string":
      schema = { type: "string" };
      break;
    case "boolean":
      schema = { type: "boolean" };
      break;
    case "list":
      schema = { type: "array", items: { type: "string" } };
      break;
    case "integer":
      schema = { type: "integer" };
      break;
    case "json":
      schema = {};
      note = " Any JSON value.";
      break;
    case "file":
      schema = { type: "string" };
      note = " For this tool: an absolute path on this machine, or one relative to the project directory.";
      break;
    case undefined:
      if (argument.in === "body") note = " Text, or a JSON value.";
      else schema = { type: "string" };
      break;
  }
  if (argument.variadic === true && argument.kind !== "list") schema = { type: "array", items: schema };
  return { ...schema, description: asToolText(`${argument.description}.${note}`.replace(/\.\./g, "."), names) };
}

// The value an argument carries in the request, read the way the CLI reads the same words.
function valueFor(argument: CliArgument, given: unknown, root: string): unknown {
  if (argument.variadic === true && argument.kind !== "list") {
    const items = Array.isArray(given) ? given : [given];
    return items.map((item) => single(argument, item, root));
  }
  return single(argument, given, root);
}

function single(argument: CliArgument, given: unknown, root: string): unknown {
  const name = argument.name;
  switch (argument.kind) {
    case "string":
      if (typeof given === "string") return given;
      if (typeof given === "number" || typeof given === "boolean") return String(given);
      throw new ArgumentError(`${name} must be text`);
    case "boolean":
      if (typeof given === "boolean") return given;
      if (given === "true" || given === "false") return given === "true";
      throw new ArgumentError(`${name} must be true or false`);
    case "list":
      if (Array.isArray(given)) return given.map((item) => String(item).trim()).filter((item) => item !== "");
      if (typeof given === "string")
        return given
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item !== "");
      throw new ArgumentError(`${name} must be a list of text`);
    case "integer":
      if (typeof given === "number" && Number.isInteger(given)) return given;
      if (typeof given === "string" && /^-?\d+$/.test(given.trim())) return Number(given.trim());
      throw new ArgumentError(`${name} must be a whole number`);
    case "json":
      if (typeof given !== "string") return given;
      try {
        return JSON.parse(given) as unknown;
      } catch {
        throw new ArgumentError(`${name} must be JSON`);
      }
    case "file":
      if (typeof given !== "string" || given === "") throw new ArgumentError(`${name} must be a path`);
      return isAbsolute(given) ? given : resolve(root, given);
    case undefined:
      if (argument.in !== "body") return given;
      // As the CLI reads a word: JSON when it reads as JSON, otherwise the text.
      if (typeof given !== "string") return given;
      try {
        return JSON.parse(given) as unknown;
      } catch {
        return given;
      }
  }
}

function asText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

export function commandTool(feature: string, command: CliCommand): Tool {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  const names = new Set(command.arguments.map((argument) => argument.name));
  for (const argument of command.arguments) {
    properties[argument.name] = argumentSchema(argument, names);
    if (argument.required) required.push(argument.name);
  }
  const access = routeAccess(command.route);
  const name = toolNameOf(feature, command.name);
  return {
    description: {
      name,
      title: `sandtable ${command.name}`,
      description: asToolText(`${command.summary}. The same as the command \`sandtable ${command.name}\`.`.replace(/\.\./g, "."), names),
      inputSchema: { type: "object", properties, ...(required.length === 0 ? {} : { required }), additionalProperties: false },
      annotations: {
        title: `sandtable ${command.name}`,
        ...(access === "read"
          ? READ
          : { readOnlyHint: false, openWorldHint: false, ...(command.destructive === undefined ? {} : { destructiveHint: command.destructive }) }),
      },
    },
    access,
    async run(args, client) {
      const known = new Set(command.arguments.map((argument) => argument.name));
      const extra = Object.keys(args).filter((key) => !known.has(key));
      if (extra.length > 0)
        throw new ArgumentError(
          `${name} takes no ${extra.join(", ")}. Its arguments: ${command.arguments.map((argument) => argument.name).join(", ") || "none"}`,
        );
      const params: Record<string, string> = {};
      const query = new URLSearchParams();
      let body: Record<string, unknown> | undefined;
      for (const argument of command.arguments) {
        const given = args[argument.name];
        if (given === undefined || given === null) {
          if (argument.required) throw new ArgumentError(`${name} needs ${argument.name}: ${argument.description}`);
          continue;
        }
        const value = valueFor(argument, given, client.project.root);
        if (argument.in === "path") params[argument.name] = asText(value);
        else if (argument.in === "query") for (const item of Array.isArray(value) ? value : [value]) query.append(argument.name, asText(item));
        else (body ??= {})[argument.name] = value;
      }
      const search = query.toString();
      const path = pathOf(command.route, params) + (search === "" ? "" : `?${search}`);
      return { json: await client.call(command.route.method as HttpMethod, path, body) };
    },
  };
}

// The core's tools, then `more` (the documentation's, docs.ts), then each feature's, minus those only
// the person's own session may call. Two tools with one name stop the server from starting, as two
// commands with one name stop the CLI.
export function buildTools(features: readonly { feature: string; commands: readonly CliCommand[] }[], more: readonly Tool[] = []): Tool[] {
  const tools = [...CORE_TOOLS];
  for (const tool of more) {
    if (tools.some((known) => known.description.name === tool.description.name)) throw new Error(`two tools are named ${tool.description.name}`);
    tools.push(tool);
  }
  const names = new Set(tools.map((tool) => tool.description.name));
  for (const { feature, commands } of features) {
    for (const command of commands) {
      if (routeAccess(command.route) === "session") continue;
      const tool = commandTool(feature, command);
      if (names.has(tool.description.name))
        throw new Error(`two tools are named ${tool.description.name}: the command "${command.name}" of feature ${feature} clashes`);
      names.add(tool.description.name);
      tools.push(tool);
    }
  }
  return tools;
}

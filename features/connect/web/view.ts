// What the Connect screen shows and the snippets it writes, kept apart from React so it is tested
// without a browser. Every value comes from the connection contract (model env.ts). The snippets call
// only JSON Ledger API paths packages/canton-client calls too: GET /v2/state/ledger-end, which any
// user may ask, and GET /v2/users/<id>/rights, which a user may ask for itself (Canton's
// authorization docs: LedgerEnd is public, ListUserRights is allowed for one's own user).

import {
  ADMIN_USER,
  ENDPOINT_NAMES,
  EnvNameClash,
  EnvSchema,
  USER_ID,
  USER_ID_RULE,
  envVariableName,
  formatDotenv,
  shellValue,
  envOfApps,
  type Endpoint,
  type Env,
  type EnvUnit,
  type PublicEnvApp,
} from "@sandtable/model";

const ENDPOINT_LABELS: Readonly<Record<string, string>> = {
  [ENDPOINT_NAMES.jsonApi]: "JSON Ledger API",
  [ENDPOINT_NAMES.ledgerApi]: "gRPC Ledger API",
  [ENDPOINT_NAMES.adminApi]: "Admin API",
  [ENDPOINT_NAMES.validatorApi]: "Validator API",
  [ENDPOINT_NAMES.svApi]: "SV API",
  [ENDPOINT_NAMES.scanApi]: "Scan API",
  [ENDPOINT_NAMES.sequencerPublicApi]: "Sequencer public API",
  [ENDPOINT_NAMES.sequencerAdminApi]: "Sequencer Admin API",
  [ENDPOINT_NAMES.mediatorAdminApi]: "Mediator Admin API",
  [ENDPOINT_NAMES.webUi]: "Web UIs",
};

// "JSON Ledger API" for json-api; an endpoint the screen does not know keeps its name.
export function endpointLabel(name: string): string {
  return Object.hasOwn(ENDPOINT_LABELS, name) ? (ENDPOINT_LABELS[name] ?? name) : name;
}

export function kindLabel(kind: EnvUnit["kind"]): string {
  return kind === "sv" ? "Super validator" : kind === "validator" ? "Validator" : "Synchronizer";
}

// The env as the daemon serves it, checked against the contract this screen was written for.
export function parseEnv(value: unknown): Env {
  const parsed = EnvSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  const error = new Error("The daemon's env is not version 1 of the connection contract: the daemon and this page come from different versions.");
  error.name = "BadResponse";
  throw error;
}

// Validators first, as the spec lists them, then the rest: the super validator last.
export function orderedUnits(env: Env): EnvUnit[] {
  return [...env.units.filter((unit) => unit.kind === "validator"), ...env.units.filter((unit) => unit.kind !== "validator")];
}

// The cards in groups (PLAN.md v6, phase A8): each app with the validators that run it, in the env's
// order, then the validators of no app, then the rest, the super validator. With apps selected,
// only theirs. A network of no app is one group of every unit, as orderedUnits lists them.
export type UnitGroup = { kind: "app"; app: PublicEnvApp; units: EnvUnit[] } | { kind: "no-app"; units: EnvUnit[] } | { kind: "other"; units: EnvUnit[] };

export function unitGroups(env: Env, selected: readonly string[]): UnitGroup[] {
  if (env.apps.length === 0) return [{ kind: "no-app", units: orderedUnits(env) }];
  const byId = new Map(env.units.map((unit) => [unit.id, unit]));
  const groups: UnitGroup[] = env.apps
    .filter((app) => selected.length === 0 || selected.includes(app.id))
    .map((app) => ({ kind: "app", app, units: app.validators.flatMap((id) => byId.get(id) ?? []) }));
  if (selected.length > 0) return groups;
  const inApps = new Set(env.apps.flatMap((app) => app.validators));
  const free = env.units.filter((unit) => unit.kind === "validator" && !inApps.has(unit.id));
  const other = env.units.filter((unit) => unit.kind !== "validator");
  if (free.length > 0) groups.push({ kind: "no-app", units: free });
  if (other.length > 0) groups.push({ kind: "other", units: other });
  return groups;
}

// An app's parties by alias, sorted, with the variable each is under.
export function appPartyRows(app: PublicEnvApp): { alias: string; id: string; variable: string }[] {
  return Object.entries(app.parties)
    .map(([alias, id]) => ({ alias, id, variable: envVariableName("APP", app.id, "PARTY", alias) }))
    .sort((a, b) => a.alias.localeCompare(b.alias));
}

export function partyRows(unit: EnvUnit): { alias: string; id: string }[] {
  return Object.entries(unit.parties)
    .map(([alias, id]) => ({ alias, id }))
    .sort((a, b) => a.alias.localeCompare(b.alias));
}

export function ledgerEndpoints(unit: EnvUnit): { json: Endpoint | null; grpc: Endpoint | null } {
  return {
    json: unit.endpoints.find((endpoint) => endpoint.name === ENDPOINT_NAMES.jsonApi) ?? null,
    grpc: unit.endpoints.find((endpoint) => endpoint.name === ENDPOINT_NAMES.ledgerApi) ?? null,
  };
}

// ---------------------------------------------------------------------------------------------
// The token picker

// The picker's value for "a user I type": never a user id, because user ids have no `*`.
export const OTHER_USER = "*other";

export interface TokenChoice {
  value: string;
  label: string;
}

// The users the spec seeds on the unit, the participant admin, and a user to type.
export function tokenChoices(unit: EnvUnit): TokenChoice[] {
  const choices: TokenChoice[] = unit.users.map((user) => ({ value: user, label: user }));
  if (!unit.users.includes(ADMIN_USER)) choices.push({ value: ADMIN_USER, label: `${ADMIN_USER} (participant admin)` });
  choices.push({ value: OTHER_USER, label: "Another user…" });
  return choices;
}

// The first seeded user, or the participant admin when the spec seeds none here.
export function defaultChoice(unit: EnvUnit): string {
  return unit.users[0] ?? ADMIN_USER;
}

// The user the picker names, or null while a typed id is not a user id.
export function chosenUser(choice: string, typed: string): string | null {
  if (choice !== OTHER_USER) return choice;
  const user = typed.trim();
  return userProblem(user) === null ? user : null;
}

// What is wrong with a typed user id, or null.
export function userProblem(text: string): string | null {
  if (text === "") return "Type a ledger user id.";
  if (!USER_ID.test(text)) return `A user id is ${USER_ID_RULE}.`;
  return null;
}

// ---------------------------------------------------------------------------------------------
// Snippets

export const SNIPPET_KINDS = ["curl", "typescript", "grpc"] as const;
export type SnippetKind = (typeof SNIPPET_KINDS)[number];

export const SNIPPET_LABELS: Readonly<Record<SnippetKind, string>> = { curl: "curl", typescript: "TypeScript", grpc: "gRPC" };

export interface SnippetInput {
  unit: EnvUnit;
  audience: string;
  user: string;
  // Minted for this user on this unit, or null: the snippet then says how to get one.
  token: string | null;
}

function mintCommand(unit: string, user: string): string {
  return `sandtable token ${shellValue(user)} --on ${unit}`;
}

function usersPath(user: string): string {
  return `/v2/users/${encodeURIComponent(user)}/rights`;
}

export function curlSnippet({ unit, user, token }: SnippetInput): string {
  const json = ledgerEndpoints(unit).json;
  if (json === null) return `# ${unit.id} publishes no JSON Ledger API.`;
  const lines = [
    token === null ? `# A token for ${user}, from the project folder:` : `# The token minted for ${user} on ${unit.id}:`,
    token === null ? `TOKEN=$(${mintCommand(unit.id, user)})` : `TOKEN=${shellValue(token)}`,
    "",
    `# Where ${unit.id}'s ledger is. Any user may ask`,
    `curl -s ${shellValue(`${json.address}/v2/state/ledger-end`)} -H "Authorization: Bearer $TOKEN"`,
    "",
    `# ${user}'s rights. A user may read its own`,
    `curl -s ${shellValue(`${json.address}${usersPath(user)}`)} -H "Authorization: Bearer $TOKEN"`,
  ];
  return lines.join("\n");
}

export function typescriptSnippet({ unit, user, token }: SnippetInput): string {
  const json = ledgerEndpoints(unit).json;
  if (json === null) return `// ${unit.id} publishes no JSON Ledger API.`;
  const variable = envVariableName(unit.id, json.name);
  const lines = [
    `// ${unit.id}'s JSON Ledger API, as ${user}.`,
    `// ${variable}: from the .env that \`sandtable env --format dotenv\` writes.`,
    `// LEDGER_TOKEN: from \`${mintCommand(unit.id, user)}\`.`,
    `const ledger = process.env.${variable} ?? ${JSON.stringify(json.address)};`,
    token === null ? `const token = process.env.LEDGER_TOKEN ?? "";` : `const token = process.env.LEDGER_TOKEN ?? ${JSON.stringify(token)};`,
    "",
    "async function ledgerGet<T>(path: string): Promise<T> {",
    "  const response = await fetch(`${ledger}${path}`, { headers: { Authorization: `Bearer ${token}` } });",
    "  if (!response.ok) throw new Error(`GET ${path}: ${response.status} ${await response.text()}`);",
    "  return (await response.json()) as T;",
    "}",
    "",
    `const { offset } = await ledgerGet<{ offset: number }>("/v2/state/ledger-end");`,
    `const { rights } = await ledgerGet<{ rights: unknown[] }>(${JSON.stringify(usersPath(user))});`,
    "console.log({ offset, rights });",
  ];
  return lines.join("\n");
}

// "127.0.0.1:20101" -> host and port. Null for anything else.
export function hostAndPort(address: string): { host: string; port: number } | null {
  const match = /^([^:/]+):(\d{1,5})$/.exec(address);
  if (match === null) return null;
  return { host: match[1] ?? "", port: Number(match[2]) };
}

export function grpcSnippet({ unit, audience, user, token }: SnippetInput): string {
  const grpc = ledgerEndpoints(unit).grpc;
  if (grpc === null) return `${unit.id} publishes no gRPC Ledger API.`;
  const where = hostAndPort(grpc.address);
  const rows: [string, string][] = [
    ["Host", where?.host ?? grpc.address],
    ["Port", where === null ? "" : String(where.port)],
    ["Metadata", "authorization: Bearer <token>"],
    ["Token", token ?? `mint one above, or: ${mintCommand(unit.id, user)}`],
    ["Audience", audience],
    ["Signed", `HS256 with upstream's public secret "unsafe"`],
    ["Claims", `sub: the user id (${user}), aud: the audience. No expiry`],
  ];
  const width = Math.max(...rows.map(([label]) => label.length));
  return rows.map(([label, value]) => `${label.padEnd(width)}  ${value}`).join("\n");
}

export function snippet(kind: SnippetKind, input: SnippetInput): string {
  if (kind === "curl") return curlSnippet(input);
  if (kind === "typescript") return typescriptSnippet(input);
  return grpcSnippet(input);
}

// ---------------------------------------------------------------------------------------------
// Downloads for the whole network

export interface Download {
  name: string;
  type: string;
  text: string;
}

// The dotenv file and the contract as JSON, as `sandtable env --format dotenv` and `sandtable env`
// write them. A dotenv file that cannot be written says why.
export function downloads(whole: Env, apps: readonly string[] = []): { dotenv: Download | { problem: string }; json: Download } {
  // With apps selected, their part only, as `sandtable env --app` prints it.
  const env = envOfApps(whole, apps);
  const suffix = apps.length === 0 ? "" : `-${apps.join("-")}`;
  let dotenv: Download | { problem: string };
  try {
    dotenv = { name: `${env.network}${suffix}.env`, type: "text/plain", text: formatDotenv(env) };
  } catch (error) {
    if (!(error instanceof EnvNameClash)) throw error;
    dotenv = { problem: error.message };
  }
  return { dotenv, json: { name: apps.length === 0 ? "env.json" : `env${suffix}.json`, type: "application/json", text: `${JSON.stringify(env, null, 2)}\n` } };
}

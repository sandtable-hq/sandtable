// The connection contract as environment variables: a dotenv file and shell `export` lines. Pure, so
// the CLI and the web UI write exactly the same files.
//
//   SANDTABLE_NETWORK                  the network's name
//   SANDTABLE_AUDIENCE                 the audience every Ledger API token carries
//   SANDTABLE_<UNIT>_<ENDPOINT>        an endpoint's address, such as SANDTABLE_BANK_A_JSON_API
//   SANDTABLE_<UNIT>_PARTY_<ALIAS>     a party's id, such as SANDTABLE_BANK_A_PARTY_ALICE
//   SANDTABLE_<UNIT>_ADMIN_TOKEN       the unit's admin token, only when the env carries secrets
//
// Ids are uppercased, and every character other than a letter or digit becomes `_`. Two values that
// would get one name are an error that names both, never one silently replacing the other.

import { adminTokenOf, type Env, type PublicEnv } from "./env.ts";

export const ENV_PREFIX = "SANDTABLE";

export interface EnvVariable {
  name: string;
  value: string;
  // Where the value comes from, in the template's words: "units.bank-a.endpoints.json-api".
  source: string;
  secret: boolean;
  // The unit it belongs to. Null for the network-wide values.
  unit: string | null;
}

// Two values would get the same variable name.
export class EnvNameClash extends Error {
  readonly variable: string;
  readonly sources: [string, string];
  constructor(variable: string, first: string, second: string) {
    super(`${variable} would hold both ${first} and ${second}. Rename one of them in sandtable.json`);
    this.name = "EnvNameClash";
    this.variable = variable;
    this.sources = [first, second];
  }
}

// One part of a variable name: uppercased, with `_` for anything but a letter or a digit.
export function envNamePart(id: string): string {
  return id.toUpperCase().replace(/[^A-Z0-9]/g, "_");
}

export function envVariableName(...parts: string[]): string {
  return [ENV_PREFIX, ...parts.map(envNamePart)].join("_");
}

// Every variable, in a stable order: the network's, then per unit its endpoints, its parties by
// alias, and its admin token. Throws EnvNameClash when two values would share a name.
export function envVariables(env: PublicEnv | Env): EnvVariable[] {
  const variables: EnvVariable[] = [
    { name: envVariableName("NETWORK"), value: env.network, source: "network", secret: false, unit: null },
    { name: envVariableName("AUDIENCE"), value: env.audience, source: "audience", secret: false, unit: null },
  ];
  for (const unit of env.units) {
    for (const endpoint of unit.endpoints) {
      variables.push({
        name: envVariableName(unit.id, endpoint.name),
        value: endpoint.address,
        source: `units.${unit.id}.endpoints.${endpoint.name}`,
        secret: false,
        unit: unit.id,
      });
    }
    for (const alias of Object.keys(unit.parties).sort()) {
      variables.push({
        name: envVariableName(unit.id, "PARTY", alias),
        value: unit.parties[alias] ?? "",
        source: `units.${unit.id}.parties.${alias}`,
        secret: false,
        unit: unit.id,
      });
    }
    const token = adminTokenOf(unit);
    if (token !== null)
      variables.push({ name: envVariableName(unit.id, "ADMIN_TOKEN"), value: token, source: `units.${unit.id}.adminToken`, secret: true, unit: unit.id });
  }
  const seen = new Map<string, string>();
  for (const variable of variables) {
    const earlier = seen.get(variable.name);
    if (earlier !== undefined) throw new EnvNameClash(variable.name, earlier, variable.source);
    seen.set(variable.name, variable.source);
  }
  return variables;
}

// Characters every dotenv reader and every POSIX shell take as they are.
const PLAIN = /^[A-Za-z0-9_./:@+,=%-]*$/;

// A value as a dotenv file writes it: plain when it can be, otherwise in single quotes, which every
// common reader (Node's --env-file, Docker Compose, python-dotenv, dotenv) takes literally. A value
// with a single quote, a backslash, or a line break has no form they all read the same way, so it is
// refused. Nothing Sandtable writes has one.
export function dotenvValue(value: string): string {
  if (PLAIN.test(value)) return value;
  if (/['\\\n\r]/.test(value)) throw new Error(`the value ${JSON.stringify(value)} cannot be written to a dotenv file safely`);
  return `'${value}'`;
}

// A word as a POSIX shell reads it: plain when it can be, otherwise in single quotes, with each
// single quote written as '\''.
export function shellValue(value: string): string {
  if (value !== "" && PLAIN.test(value)) return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function header(env: PublicEnv | Env, variables: readonly EnvVariable[]): string[] {
  const lines = [`# Sandtable network ${env.network}, connection contract version ${env.version}. Every address is on 127.0.0.1.`];
  if (variables.some((variable) => variable.secret))
    lines.push(`# The tokens are signed with upstream's public demo secret: they tell users apart and keep nobody out.`, `# Keep this file out of git.`);
  return lines;
}

function lines(env: PublicEnv | Env, write: (variable: EnvVariable) => string): string {
  const variables = envVariables(env);
  const out = header(env, variables);
  let unit: string | null = null;
  for (const variable of variables) {
    if (variable.unit !== unit) {
      unit = variable.unit;
      const kind = env.units.find((candidate) => candidate.id === unit)?.kind;
      out.push("", `# ${unit ?? ""}${kind === undefined ? "" : ` (${kind})`}`);
    }
    out.push(write(variable));
  }
  return `${out.join("\n")}\n`;
}

// A dotenv file: NAME=value lines, grouped by unit, with comments.
export function formatDotenv(env: PublicEnv | Env): string {
  return lines(env, (variable) => `${variable.name}=${dotenvValue(variable.value)}`);
}

// Shell lines to `eval` or source: `export NAME=value`, quoted for a POSIX shell.
export function formatShell(env: PublicEnv | Env): string {
  return lines(env, (variable) => `export ${variable.name}=${shellValue(variable.value)}`);
}

export const ENV_FORMATS = ["json", "dotenv", "shell"] as const;
export type EnvFormat = (typeof ENV_FORMATS)[number];

// The env in one of ENV_FORMATS. JSON is the contract itself, indented.
export function formatEnv(env: PublicEnv | Env, format: EnvFormat): string {
  if (format === "dotenv") return formatDotenv(env);
  if (format === "shell") return formatShell(env);
  return `${JSON.stringify(env, null, 2)}\n`;
}

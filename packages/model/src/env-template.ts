// Templates: any config file, with placeholders the connection contract fills in. Pure, so the CLI
// renders them and the docs and the UI describe the same rules.
//
//   {{ network }}                          the network's name
//   {{ audience }}                         the audience every Ledger API token carries
//   {{ units.<unit>.endpoints.<name> }}    an endpoint's address, such as units.bank-a.endpoints.json-api
//   {{ units.<unit>.parties.<alias> }}     a party's id, by the alias the spec gives it
//   {{ apps.<app>.parties.<alias> }}       a party's id, by the app whose spec declares it
//   {{ token <unit> <user> }}              a Ledger API token for a user on a unit
//
// There is no logic and no loop: a placeholder is replaced by one value, as it is, unquoted. Spaces
// inside the braces are optional. `\{{` writes a literal `{{`. A placeholder opens and closes on one
// line. A placeholder that is not one of these, or names a unit, endpoint, or alias the network does
// not have, is an error that gives its line; every such problem is reported at once.

import { hostsLedgerApi, type Env, type PublicEnv, type TokenRequest } from "./env.ts";
import { USER_ID, USER_ID_RULE } from "./names.ts";

export type TemplateRef =
  | { kind: "network" }
  | { kind: "audience" }
  | { kind: "endpoint"; unit: string; name: string }
  | { kind: "party"; unit: string; alias: string }
  | { kind: "app-party"; app: string; alias: string }
  | { kind: "token"; unit: string; user: string };

export type TemplatePart = { kind: "text"; text: string } | { kind: "placeholder"; ref: TemplateRef; line: number; source: string };

export interface TemplateProblem {
  // 1-based.
  line: number;
  message: string;
}

export class TemplateError extends Error {
  readonly problems: TemplateProblem[];
  constructor(problems: TemplateProblem[]) {
    super(problems.map((problem) => `line ${problem.line}: ${problem.message}`).join("\n"));
    this.name = "TemplateError";
    this.problems = problems;
  }
}

export const TEMPLATE_PLACEHOLDERS = [
  "{{ network }}",
  "{{ audience }}",
  "{{ units.<unit>.endpoints.<name> }}",
  "{{ units.<unit>.parties.<alias> }}",
  "{{ apps.<app>.parties.<alias> }}",
  "{{ token <unit> <user> }}",
] as const;

const KNOWN = `A placeholder is ${TEMPLATE_PLACEHOLDERS.slice(0, -1).join(", ")}, or ${TEMPLATE_PLACEHOLDERS.at(-1) ?? ""}`;

// What one placeholder's words ask for, or null when they ask for nothing known.
function refOf(words: readonly string[]): TemplateRef | null {
  const [first, second, third, ...rest] = words;
  if (first === undefined || rest.length > 0) return null;
  if (first === "token") return second !== undefined && third !== undefined ? { kind: "token", unit: second, user: third } : null;
  if (second !== undefined) return null;
  if (first === "network") return { kind: "network" };
  if (first === "audience") return { kind: "audience" };
  const appParty = /^apps\.([^.]+)\.parties\.([^.]+)$/.exec(first);
  if (appParty !== null) return { kind: "app-party", app: appParty[1] ?? "", alias: appParty[2] ?? "" };
  const path = /^units\.([^.]+)\.(endpoints|parties)\.([^.]+)$/.exec(first);
  if (path === null) return null;
  const [, unit = "", what, name = ""] = path;
  return what === "endpoints" ? { kind: "endpoint", unit, name } : { kind: "party", unit, alias: name };
}

// Splits a template into text and placeholders. Throws TemplateError for every placeholder that is
// not closed on its line or asks for something unknown. templateTokens and renderTemplate also report
// what the placeholders name that the network does not have, with these, in line order.
export function parseTemplate(text: string): TemplatePart[] {
  const { parts, problems } = scan(text);
  if (problems.length > 0) throw new TemplateError(problems);
  return parts;
}

// The parts a template is made of, and every placeholder that is not closed or asks for nothing
// known, without throwing.
function scan(text: string): { parts: TemplatePart[]; problems: TemplateProblem[] } {
  const parts: TemplatePart[] = [];
  const problems: TemplateProblem[] = [];
  let pending = "";
  const lines = text.split("\n");
  lines.forEach((content, index) => {
    const line = index + 1;
    let at = 0;
    while (at < content.length) {
      if (content.startsWith("\\{{", at)) {
        pending += "{{";
        at += 3;
        continue;
      }
      if (!content.startsWith("{{", at)) {
        pending += content.charAt(at);
        at += 1;
        continue;
      }
      const close = content.indexOf("}}", at + 2);
      if (close === -1) {
        problems.push({ line, message: `"{{" is not closed on its line. Write \\{{ for a literal {{` });
        pending += content.slice(at);
        break;
      }
      const source = content.slice(at, close + 2);
      const ref = refOf(
        content
          .slice(at + 2, close)
          .trim()
          .split(/\s+/)
          .filter((word) => word !== ""),
      );
      if (ref === null) problems.push({ line, message: `unknown placeholder ${source}. ${KNOWN}` });
      else {
        if (pending !== "") parts.push({ kind: "text", text: pending });
        pending = "";
        parts.push({ kind: "placeholder", ref, line, source });
      }
      at = close + 2;
    }
    if (index < lines.length - 1) pending += "\n";
  });
  if (pending !== "") parts.push({ kind: "text", text: pending });
  return { parts, problems };
}

// Every problem in line order: those of the syntax, then those of what the placeholders name.
function fail(problems: TemplateProblem[]): never {
  throw new TemplateError([...problems].sort((a, b) => a.line - b.line));
}

export function tokenKey(unit: string, user: string): string {
  return `${unit}\u0000${user}`;
}

function listed(items: readonly string[]): string {
  return items.length === 0 ? "none" : items.join(", ");
}

// What a placeholder stands for in this env, or why it stands for nothing. Tokens are looked up
// separately.
function resolve(ref: TemplateRef, env: PublicEnv | Env): { value: string } | { problem: string } | { token: TokenRequest } {
  if (ref.kind === "network") return { value: env.network };
  if (ref.kind === "audience") return { value: env.audience };
  if (ref.kind === "app-party") {
    const app = env.apps.find((candidate) => candidate.id === ref.app);
    if (app === undefined) return { problem: `network ${env.network} has no app ${ref.app}. Its apps: ${listed(env.apps.map((candidate) => candidate.id))}` };
    const id = app.parties[ref.alias];
    if (id === undefined) return { problem: `app ${app.id} has no party with the alias ${ref.alias}. Its parties: ${listed(Object.keys(app.parties).sort())}` };
    return { value: id };
  }
  const unit = env.units.find((candidate) => candidate.id === ref.unit);
  if (unit === undefined)
    return { problem: `network ${env.network} has no unit ${ref.unit}. Its units: ${listed(env.units.map((candidate) => candidate.id))}` };
  if (ref.kind === "endpoint") {
    const endpoint = unit.endpoints.find((candidate) => candidate.name === ref.name);
    if (endpoint === undefined)
      return { problem: `unit ${unit.id} has no endpoint ${ref.name}. Its endpoints: ${listed(unit.endpoints.map((candidate) => candidate.name))}` };
    return { value: endpoint.address };
  }
  if (ref.kind === "party") {
    const id = unit.parties[ref.alias];
    if (id === undefined)
      return { problem: `unit ${unit.id} has no party with the alias ${ref.alias}. Its parties: ${listed(Object.keys(unit.parties).sort())}` };
    return { value: id };
  }
  if (!hostsLedgerApi(unit)) return { problem: `unit ${unit.id} has no Ledger API, so a token means nothing there` };
  if (!USER_ID.test(ref.user)) return { problem: `"${ref.user}" is not a user id: a user id is ${USER_ID_RULE}` };
  return { token: { unit: unit.id, user: ref.user } };
}

// The tokens a template asks for, each once, in the order they first appear. Throws TemplateError for
// every placeholder that is unknown or names what the network does not have, so nothing is minted
// for a template that cannot be rendered.
export function templateTokens(text: string, env: PublicEnv | Env): TokenRequest[] {
  const { parts, problems } = scan(text);
  const tokens = new Map<string, TokenRequest>();
  for (const part of parts) {
    if (part.kind === "text") continue;
    const resolved = resolve(part.ref, env);
    if ("problem" in resolved) problems.push({ line: part.line, message: `${part.source}: ${resolved.problem}` });
    else if ("token" in resolved) tokens.set(tokenKey(resolved.token.unit, resolved.token.user), resolved.token);
  }
  if (problems.length > 0) fail(problems);
  return [...tokens.values()];
}

// The template with every placeholder replaced. `token` answers the token for a user on a unit, such
// as from tokens minted for templateTokens; a token it does not have is an error. Throws
// TemplateError with every problem and its line.
export function renderTemplate(text: string, env: PublicEnv | Env, token: (unit: string, user: string) => string | undefined = () => undefined): string {
  const { parts, problems } = scan(text);
  let out = "";
  for (const part of parts) {
    if (part.kind === "text") {
      out += part.text;
      continue;
    }
    const resolved = resolve(part.ref, env);
    if ("problem" in resolved) problems.push({ line: part.line, message: `${part.source}: ${resolved.problem}` });
    else if ("value" in resolved) out += resolved.value;
    else {
      const value = token(resolved.token.unit, resolved.token.user);
      if (value === undefined)
        problems.push({ line: part.line, message: `${part.source}: no token was minted for ${resolved.token.user} on ${resolved.token.unit}` });
      else out += value;
    }
  }
  if (problems.length > 0) fail(problems);
  return out;
}

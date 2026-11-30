// Path patterns for the router and for API routes. Pure.
//
// A pattern is a path of static segments and `:name` parameters, optionally
// ending in `*`, which matches any rest: "/network", "/plans/:id",
// "/network/*".

export interface PathMatch {
  params: Record<string, string>;
  /** What `*` matched, as a path: "/" when nothing. Always "/" without `*`. */
  rest: string;
}

type Segment = { kind: "static"; value: string } | { kind: "param"; name: string };

interface Compiled {
  segments: Segment[];
  wildcard: boolean;
}

const PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const compiled = new Map<string, Compiled>();

function compile(pattern: string): Compiled {
  const cached = compiled.get(pattern);
  if (cached) return cached;
  const parts = splitPath(pattern);
  const wildcard = parts[parts.length - 1] === "*";
  if (wildcard) parts.pop();
  const segments = parts.map((part): Segment => {
    if (part === "*") throw new Error(`"*" may only end a pattern: ${pattern}`);
    if (part.startsWith(":")) {
      const name = part.slice(1);
      if (!PARAM_NAME.test(name)) throw new Error(`Bad parameter name "${name}" in ${pattern}`);
      return { kind: "param", name };
    }
    return { kind: "static", value: part };
  });
  const result = { segments, wildcard };
  compiled.set(pattern, result);
  return result;
}

/** Leading slash, no repeated slashes, no trailing slash except for the root. */
export function normalizePath(path: string): string {
  const parts = splitPath(path);
  return `/${parts.join("/")}`;
}

function splitPath(path: string): string[] {
  return path.split("/").filter((part) => part.length > 0);
}

function decode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/** Matches a pathname against a pattern. Parameters come back decoded. */
export function matchPath(pattern: string, pathname: string): PathMatch | null {
  const { segments, wildcard } = compile(pattern);
  const parts = splitPath(pathname);
  if (wildcard ? parts.length < segments.length : parts.length !== segments.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    const raw = parts[i];
    if (segment === undefined || raw === undefined) return null;
    const value = decode(raw);
    if (value === null) return null;
    if (segment.kind === "static") {
      if (value !== segment.value) return null;
    } else {
      params[segment.name] = value;
    }
  }
  const rest = wildcard ? `/${parts.slice(segments.length).join("/")}` : "/";
  return { params, rest };
}

/** Fills a pattern's parameters, encoded. Fails on a missing parameter. */
export function buildPath(pattern: string, params: Readonly<Record<string, string | number>> = {}): string {
  const { segments, wildcard } = compile(pattern);
  if (wildcard) throw new Error(`Cannot build a path from a pattern with "*": ${pattern}`);
  const parts = segments.map((segment) => {
    if (segment.kind === "static") return encodeURIComponent(segment.value);
    const value = params[segment.name];
    if (value === undefined || value === "") throw new Error(`Missing parameter "${segment.name}" for ${pattern}`);
    return encodeURIComponent(String(value));
  });
  return `/${parts.join("/")}`;
}

/** True when `pathname` is `base` or below it. */
export function isWithin(base: string, pathname: string): boolean {
  const b = normalizePath(base);
  const p = normalizePath(pathname);
  return b === "/" || p === b || p.startsWith(`${b}/`);
}

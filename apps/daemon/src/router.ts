// A small router over RegisteredRoute: method and path, with `:name` path parameters. Literal
// segments win over parameters, so `/api/plans/from-spec` is not read as `/api/plans/:id`.

import type { RegisteredRoute } from "@sandtable/model";

export interface Mounted {
  route: RegisteredRoute;
  // The feature that owns the route, or null for the core.
  owner: string | null;
  segments: string[];
}

export interface Match {
  mounted: Mounted;
  params: Record<string, string>;
}

function split(path: string): string[] {
  return path.split("/").filter((segment) => segment !== "");
}

// Two routes clash when a request could match both: same method, and every segment equal or a
// parameter on either side.
function shapeOf(mounted: Mounted): string {
  return `${mounted.route.method} /${mounted.segments.map((segment) => (segment.startsWith(":") ? ":" : segment)).join("/")}`;
}

export class Router {
  readonly #routes: Mounted[] = [];

  add(route: RegisteredRoute, owner: string | null): void {
    const mounted: Mounted = { route, owner, segments: split(route.path) };
    const clash = this.#routes.find((existing) => shapeOf(existing) === shapeOf(mounted));
    if (clash !== undefined) {
      throw new Error(`${route.method} ${route.path} of ${owner ?? "the core"} clashes with ${clash.route.path} of ${clash.owner ?? "the core"}`);
    }
    this.#routes.push(mounted);
  }

  get routes(): readonly Mounted[] {
    return this.#routes;
  }

  match(method: string, path: string): Match | null {
    const segments = split(path);
    let best: { match: Match; literals: number } | null = null;
    for (const mounted of this.#routes) {
      if (mounted.route.method !== method || mounted.segments.length !== segments.length) continue;
      const params: Record<string, string> = {};
      let literals = 0;
      let ok = true;
      for (let index = 0; index < segments.length && ok; index++) {
        const pattern = mounted.segments[index] ?? "";
        const actual = segments[index] ?? "";
        if (pattern.startsWith(":")) {
          try {
            params[pattern.slice(1)] = decodeURIComponent(actual);
          } catch {
            ok = false;
          }
        } else if (pattern === actual) literals++;
        else ok = false;
      }
      if (ok && (best === null || literals > best.literals)) best = { match: { mounted, params }, literals };
    }
    return best?.match ?? null;
  }
}

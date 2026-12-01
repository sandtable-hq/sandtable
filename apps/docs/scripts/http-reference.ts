// The route reference: every route of the control API, from `coreRoutes` in the model and the route
// declarations each feature exports from `features/<name>/shared`, with the event topics and the
// error codes. A route's description comes from DESCRIPTIONS when it has one there, otherwise from
// the summary of the one CLI command that calls it. A route with neither, or a topic or error code
// without a description, stops the generator, so a new one cannot go undocumented.

import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { API_ERROR_CODES, API_ERROR_STATUS, CORE_TOPICS, EVENTS_PATH, coreRoutes, routeAccess, type HttpMethod, type RouteAccess } from "@sandtable/model";
import { commandAnchor, commandTable } from "./cli-reference.ts";
import { ERROR_DESCRIPTIONS, ROUTE_DESCRIPTIONS, TOPIC_DESCRIPTIONS } from "./descriptions.ts";
import type { Generator, GeneratorContext } from "./generators.ts";
import { code, page, sentence, table, text } from "./write.ts";

export const HTTP_REFERENCE_PATH = "docs/site/api/routes.md";

const METHODS: readonly string[] = ["GET", "POST", "PUT", "DELETE"] satisfies HttpMethod[];

export interface RouteInfo {
  method: string;
  path: string;
  // Who may call it: model ROUTE_ACCESS, with the method's default.
  access: RouteAccess;
  // null for the core.
  feature: string | null;
}

// Which agents may call a route, as the routes table says it. The session may call every route.
export const ACCESS_TEXT: Readonly<Record<RouteAccess, string>> = { read: "any", change: "operate only", session: "none" };

function isRoute(value: unknown): value is { method: HttpMethod; path: string; access?: RouteAccess } {
  if (typeof value !== "object" || value === null) return false;
  const { method, path } = value as { method?: unknown; path?: unknown };
  return typeof method === "string" && METHODS.includes(method) && typeof path === "string" && path.startsWith("/api/");
}

// An exported object whose every value is a route declaration, such as `deployRoutes`.
function isRouteGroup(value: unknown): value is Record<string, { method: HttpMethod; path: string; access?: RouteAccess }> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const values = Object.values(value);
  return values.length > 0 && values.every(isRoute);
}

// An exported object named `<SOMETHING>_TOPICS` whose every value is a topic name.
function isTopicGroup(name: string, value: unknown): value is Record<string, string> {
  if (!name.endsWith("_TOPICS") || typeof value !== "object" || value === null) return false;
  const values = Object.values(value);
  return values.length > 0 && values.every((topic) => typeof topic === "string");
}

/** Each feature's shared entry point, in folder order: what the CLI and the daemon discover. */
export async function featureExports(root: string): Promise<{ feature: string; exports: Record<string, unknown> }[]> {
  const dir = join(root, "features");
  const names = (await readdir(dir, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const found: { feature: string; exports: Record<string, unknown> }[] = [];
  for (const name of names) {
    const entry = join(dir, name, "shared", "index.ts");
    try {
      if (!(await stat(entry)).isFile()) continue;
    } catch {
      continue;
    }
    found.push({ feature: name, exports: (await import(pathToFileURL(entry).href)) as Record<string, unknown> });
  }
  return found;
}

/** Every route: the core's in declaration order, the event stream, then each feature's. */
export async function allRoutes(root: string): Promise<RouteInfo[]> {
  const routes: RouteInfo[] = Object.values(coreRoutes).map((route) => ({ method: route.method, path: route.path, access: routeAccess(route), feature: null }));
  routes.push({ method: "GET", path: EVENTS_PATH, access: "read", feature: null });
  const seen = new Set(routes.map((route) => `${route.method} ${route.path}`));
  for (const { feature, exports } of await featureExports(root)) {
    for (const value of Object.values(exports)) {
      if (!isRouteGroup(value)) continue;
      for (const route of Object.values(value)) {
        const key = `${route.method} ${route.path}`;
        if (seen.has(key)) continue;
        seen.add(key);
        routes.push({ method: route.method, path: route.path, access: routeAccess(route), feature });
      }
    }
  }
  return routes;
}

/** Every event topic: the core's, then each feature's `*_TOPICS`. */
export async function allTopics(root: string): Promise<{ topic: string; feature: string | null }[]> {
  const topics: { topic: string; feature: string | null }[] = Object.values(CORE_TOPICS).map((topic) => ({ topic, feature: null }));
  for (const { feature, exports } of await featureExports(root)) {
    for (const [name, value] of Object.entries(exports)) {
      if (!isTopicGroup(name, value)) continue;
      for (const topic of Object.values(value)) if (!topics.some((known) => known.topic === topic)) topics.push({ topic, feature });
    }
  }
  return topics;
}

function featureTitle(feature: string | null): string {
  return feature === null ? "Core" : `${feature.charAt(0).toUpperCase()}${feature.slice(1)}`;
}

export async function httpReferencePage(ctx: GeneratorContext): Promise<string> {
  const routes = await allRoutes(ctx.root);
  const topics = await allTopics(ctx.root);
  const commands = (await commandTable(ctx.root)).commands;

  const missing: string[] = [];
  const rowsOf = (feature: string | null): string[][] =>
    routes
      .filter((route) => route.feature === feature)
      .map((route) => {
        const key = `${route.method} ${route.path}`;
        const calling = commands.filter((item) => item.command.route.method === route.method && item.command.route.path === route.path);
        // Descriptions are Markdown; a command's summary is plain text.
        const described = ROUTE_DESCRIPTIONS[key];
        const summary = calling.length === 1 && calling[0]?.feature !== null ? calling[0]?.command.summary : undefined;
        const description = described ?? (summary === undefined ? undefined : text(summary));
        if (description === undefined) missing.push(`the route ${key} has no description: add one to ROUTE_DESCRIPTIONS in apps/docs/scripts/descriptions.ts`);
        const links = calling.map((item) => `[sandtable ${item.command.name}](../cli/reference.md#${commandAnchor(item.command.name)})`);
        return [code(key), sentence(description ?? ""), ACCESS_TEXT[route.access], links.length === 0 ? "none" : links.join(", ")];
      });

  const stale = Object.keys(ROUTE_DESCRIPTIONS).filter((key) => !routes.some((route) => `${route.method} ${route.path}` === key));
  for (const key of stale) missing.push(`ROUTE_DESCRIPTIONS describes ${key}, which no longer exists: remove it from apps/docs/scripts/descriptions.ts`);

  const topicRows = topics.map(({ topic, feature }) => {
    const description = TOPIC_DESCRIPTIONS[topic];
    if (description === undefined)
      missing.push(`the event topic ${topic} has no description: add one to TOPIC_DESCRIPTIONS in apps/docs/scripts/descriptions.ts`);
    return [code(topic), feature === null ? "the core" : `the ${feature} feature`, sentence(description ?? "")];
  });
  for (const topic of Object.keys(TOPIC_DESCRIPTIONS))
    if (!topics.some((known) => known.topic === topic))
      missing.push(`TOPIC_DESCRIPTIONS describes ${topic}, which no longer exists: remove it from apps/docs/scripts/descriptions.ts`);

  const errorRows = API_ERROR_CODES.map((errorCode) => {
    const description = ERROR_DESCRIPTIONS[errorCode];
    if (description === undefined)
      missing.push(`the error code ${errorCode} has no description: add one to ERROR_DESCRIPTIONS in apps/docs/scripts/descriptions.ts`);
    return [code(errorCode), String(API_ERROR_STATUS[errorCode]), sentence(description ?? "")];
  });

  const features = [...new Set(routes.map((route) => route.feature).filter((feature): feature is string => feature !== null))];
  const sections = [null, ...features].flatMap((feature) => [
    `## ${featureTitle(feature)}`,
    feature === null
      ? `The routes the daemon itself owns, declared in ${code("coreRoutes")} in ${code("packages/model/src/api.ts")}.`
      : `Declared in ${code(`features/${feature}/shared`)}.`,
    table(["Route", "What it does", "Agents", "Command"], rowsOf(feature)),
  ]);

  if (missing.length > 0) throw new Error(missing.join("\n"));

  return page([
    "# Routes and events",
    `Every route of the control API, every event topic, and every error code. This page is generated from the route declarations: ${code("coreRoutes")} in ${code("packages/model")} and the routes each feature declares in ${code("features/<name>/shared")}. [Using the API](guide.md) explains the session token, request bodies, errors, and the event stream.`,
    `A path parameter is written ${code(":name")}. The command column links to the CLI command that calls the route, where its arguments are listed with where each one goes: the path, the query string, or the body.`,
    `Your session token may call every route. The agents column says which [agent tokens](../agents/access.md) may too: any agent, only agents with operate access, or none.`,
    ...sections,
    "## Event topics",
    `The event stream at ${code(`GET ${EVENTS_PATH}`)} sends messages whose ${code("event")} is one of these topics and whose ${code("data")} is JSON.`,
    table(["Topic", "Published by", "When, and what it carries"], topicRows),
    "## Error codes",
    `Every failed request answers ${code('{ "error": { "code", "message", "details" } }')} with one of these codes.`,
    table(["Code", "HTTP status", "Meaning"], errorRows),
  ]);
}

export const httpReference: Generator = {
  name: "http-reference",
  async generate(ctx) {
    return [{ path: HTTP_REFERENCE_PATH, content: await httpReferencePage(ctx) }];
  },
};

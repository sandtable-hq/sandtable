// Who may drive the daemon (PLAN.md section 12). It listens on 127.0.0.1 only. Every /api request
// carries the session token as `Authorization: Bearer <token>`; the token reaches the browser in the
// URL fragment the daemon prints, never in a query string. The Host header must name the daemon,
// which blocks DNS rebinding. An Origin header, when present, must be the daemon's own origin or the
// one development origin given with --dev-origin. Same-origin GETs and the CLI send no Origin.
// A request may instead carry an agent's token, which a module's Credentials recognize: then it is
// held to that agent's access level (model api.ts, callerMay).

import { randomBytes, timingSafeEqual } from "node:crypto";
import { TOKEN_FRAGMENT_PARAM } from "@sandtable/model";

export const LISTEN_HOST = "127.0.0.1";

export function newSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function sessionUrl(port: number, token: string): string {
  return `http://${LISTEN_HOST}:${port}/#${TOKEN_FRAGMENT_PARAM}=${encodeURIComponent(token)}`;
}

// The token of an `Authorization: Bearer <token>` header, or null for any other header.
export function bearerOf(header: string | undefined): string | null {
  if (header === undefined) return null;
  const match = /^Bearer\s+(\S+)$/.exec(header.trim());
  return match?.[1] ?? null;
}

export function tokenMatches(header: string | undefined, token: string): boolean {
  const bearer = bearerOf(header);
  if (bearer === null) return false;
  const given = Buffer.from(bearer);
  const expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function allowedHosts(port: number): Set<string> {
  return new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
}

export function allowedOrigins(port: number, devOrigin: string | null): Set<string> {
  const origins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
  if (devOrigin !== null) origins.add(normalizeOrigin(devOrigin));
  return origins;
}

// "http://127.0.0.1:5173/" and "http://127.0.0.1:5173" are the same origin.
export function normalizeOrigin(origin: string): string {
  const url = new URL(origin);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(`${origin} is not an http origin`);
  return url.origin;
}

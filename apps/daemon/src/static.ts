// Serves the built web app from apps/web/dist on the daemon's own origin, so the UI needs no
// cross-origin access. The files hold no secrets, so they are served without the session token:
// the browser's first load cannot carry it in a header. Paths the app routes itself fall back to
// index.html.

import { readFile, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";

const TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

// The file a request path names inside the root, or null when the path leaves the root.
export function resolveInside(root: string, pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const target = normalize(join(root, decoded));
  const base = normalize(root.endsWith(sep) ? root : `${root}${sep}`);
  return target === normalize(root) || target.startsWith(base) ? target : null;
}

export async function serveStatic(root: string | null, request: IncomingMessage, response: ServerResponse, pathname: string): Promise<void> {
  const send = (status: number, type: string, body: string | Buffer): void => {
    response.writeHead(status, { "Content-Type": type, "X-Content-Type-Options": "nosniff", "Cache-Control": "no-cache" });
    response.end(request.method === "HEAD" ? undefined : body);
  };
  if (request.method !== "GET" && request.method !== "HEAD") {
    send(405, "text/plain; charset=utf-8", "Method not allowed\n");
    return;
  }
  const index = root === null ? null : join(root, "index.html");
  if (root === null || index === null || !(await isFile(index))) {
    send(404, "text/plain; charset=utf-8", "The web app is not built. Run: npm run build -w apps/web\n");
    return;
  }
  const target = resolveInside(root, pathname);
  if (target === null) {
    send(404, "text/plain; charset=utf-8", "Not found\n");
    return;
  }
  if (await isFile(target)) {
    send(200, TYPES[extname(target).toLowerCase()] ?? "application/octet-stream", await readFile(target));
    return;
  }
  // A missing asset is a 404. Any other path belongs to the app's router.
  if (extname(pathname) !== "") {
    send(404, "text/plain; charset=utf-8", "Not found\n");
    return;
  }
  send(200, TYPES[".html"] ?? "text/html", await readFile(index));
}

// Test helpers: temporary folders, a git repository made with git in one, and an HTTP server on
// 127.0.0.1. Nothing here reaches the internet.

import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);

export class Temp {
  readonly #dirs: string[] = [];

  async dir(prefix = "st-home-"): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), prefix));
    this.#dirs.push(dir);
    return dir;
  }

  async cleanup(): Promise<void> {
    for (const dir of this.#dirs.splice(0)) await rm(dir, { recursive: true, force: true });
  }
}

export async function writeFiles(root: string, files: Record<string, string | Uint8Array>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
}

// git as the tests' own setup runs it: no global or system configuration, no signing.
export async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await run(
    "git",
    ["-c", "user.name=Sandtable test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args],
    {
      cwd,
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    },
  );
  return stdout.trim();
}

export interface Repo {
  dir: string;
  // file:///.../repo
  url: string;
  commit(files: Record<string, string | Uint8Array>, message: string): Promise<string>;
}

// A repository on branch main with the files in one commit.
export async function makeRepo(temp: Temp, files: Record<string, string | Uint8Array>): Promise<Repo> {
  const dir = join(await temp.dir("st-repo-"), "example");
  await mkdir(dir);
  await git(dir, "init", "-q", "-b", "main");
  const repo: Repo = {
    dir,
    url: pathToFileURL(dir).href,
    async commit(more, message) {
      await writeFiles(dir, more);
      await git(dir, "add", "-A");
      await git(dir, "commit", "-q", "-m", message);
      return git(dir, "rev-parse", "HEAD");
    },
  };
  await repo.commit(files, "First");
  return repo;
}

export interface Served {
  // http://127.0.0.1:<port>
  base: string;
  // Paths asked for, in order.
  hits: string[];
  close(): Promise<void>;
}

export type Route = (request: IncomingMessage, response: ServerResponse) => void;

// Serves each path's bytes, or runs its route. Anything else is 404.
export async function serve(files: Record<string, Uint8Array | string | Route>): Promise<Served> {
  const hits: string[] = [];
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    hits.push(path);
    const found = files[path];
    if (found === undefined) {
      response.writeHead(404).end("not here");
      return;
    }
    if (typeof found === "function") {
      found(request, response);
      return;
    }
    const body = typeof found === "string" ? Buffer.from(found) : Buffer.from(found);
    response.writeHead(200, { "content-length": String(body.length) }).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    hits,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

// The runner's side of host.ts: starts a host process for a network, waits until it says the network
// is up, hands its daemon's address and token to the steps that attach to it, and asks it to close.
// The token stays in memory and in those steps' environment; it is never logged.

import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { redact } from "../harness/findings.ts";
import { stopGroup } from "./child.ts";
import type { HostId } from "./steps.ts";

export const HOST_ENTRY = join(import.meta.dirname, "host.ts");
const OPEN_TIMEOUT_MS = 30 * 60_000;
const CLOSE_TIMEOUT_MS = 20 * 60_000;

export interface HostHandle {
  id: HostId;
  network: string;
  url: string;
  token: string;
  projectDir: string | null;
}

export interface HostOpenOptions {
  env: NodeJS.ProcessEnv;
  logFile: string;
  signal?: AbortSignal;
}

export interface HostManager {
  // Resolves once the network is up; rejects with why it is not.
  open(id: HostId, options: HostOpenOptions): Promise<HostHandle>;
  // Stops the network, keeping its data (or leaves it running with SANDTABLE_QUAL_KEEP=1), and the
  // daemon. A problem is said, never thrown.
  close(id: HostId, signal?: AbortSignal): Promise<string | null>;
  held(): HostId[];
  // Ends every host process at once: their networks stay as they are.
  kill(): Promise<void>;
}

interface Running {
  child: ChildProcess;
  lines: AsyncIterator<string>;
}

async function nextJson(lines: AsyncIterator<string>, timeoutMs: number, signal?: AbortSignal): Promise<Record<string, unknown> | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0 || signal?.aborted) return null;
    const next = await Promise.race([
      lines.next(),
      new Promise<null>((resolve) => {
        const timer = setTimeout(() => resolve(null), remaining);
        signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            resolve(null);
          },
          { once: true },
        );
      }),
    ]);
    if (next === null || next.done) return null;
    try {
      const value = JSON.parse(next.value) as unknown;
      if (value !== null && typeof value === "object") return value as Record<string, unknown>;
    } catch {
      // Not the line we wait for.
    }
  }
}

export function processHosts(root: string): HostManager {
  const running = new Map<HostId, Running>();
  return {
    async open(id, options) {
      const log = createWriteStream(options.logFile, { flags: "a", mode: 0o600 });
      const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", HOST_ENTRY, id], {
        cwd: root,
        env: options.env,
        detached: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
      createInterface({ input: child.stderr! }).on("line", (line) => log.write(`${redact(line)}\n`));
      child.once("close", () => log.end());
      const lines = createInterface({ input: child.stdout! })[Symbol.asyncIterator]();
      const answer = await nextJson(lines, OPEN_TIMEOUT_MS, options.signal);
      if (answer?.["ready"] === true && typeof answer["url"] === "string" && typeof answer["token"] === "string") {
        running.set(id, { child, lines });
        return {
          id,
          network: String(answer["network"] ?? id),
          url: answer["url"],
          token: answer["token"],
          projectDir: typeof answer["projectDir"] === "string" ? answer["projectDir"] : null,
        };
      }
      if (child.pid !== undefined) await stopGroup(child.pid, 30_000);
      if (options.signal?.aborted) throw new Error(`starting ${id} was stopped by Ctrl-C`);
      throw new Error(redact(typeof answer?.["error"] === "string" ? answer["error"] : `the host process for ${id} ended without saying why: see its log`));
    },
    async close(id, signal) {
      const host = running.get(id);
      if (!host) return null;
      running.delete(id);
      host.child.stdin?.end("close\n");
      const answer = await nextJson(host.lines, CLOSE_TIMEOUT_MS, signal);
      if (host.child.pid !== undefined) await stopGroup(host.child.pid, 30_000);
      if (answer?.["closed"] === true) return null;
      return signal?.aborted ? `stopping ${id} was cut short by Ctrl-C, so it may still run` : `${id} did not say it stopped: see its log`;
    },
    held() {
      return [...running.keys()];
    },
    async kill() {
      for (const [id, host] of running) {
        running.delete(id);
        if (host.child.pid !== undefined) await stopGroup(host.child.pid, 10_000);
      }
    },
  };
}

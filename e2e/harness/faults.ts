// Faults the recovery and lifecycle suites inject from outside the daemon: killing a shared host,
// taking a host port, and restarting Docker. Nothing here removes data.

import { execFile } from "node:child_process";
import { createServer, type Server } from "node:net";
import type { CommandRunner } from "./record.ts";

const run: CommandRunner = (command, args) =>
  new Promise((resolve, reject) => {
    execFile(command, args, { timeout: 600_000 }, (error, stdout, stderr) =>
      error ? reject(new Error(`${command} ${args.join(" ")}: ${stderr || error.message}`)) : resolve(stdout),
    );
  });

// The container of a shared host. The shared layout renames upstream's containers to
// st-<network>-<host> (PLAN.md section 6.2), which is the only name a test outside the daemon knows.
export function hostContainer(network: string, host: string): string {
  return `st-${network}-${host}`;
}

// The crash of a host: SIGKILL, as an out-of-memory kill would. Its data stays.
export async function killContainer(container: string, runner: CommandRunner = run): Promise<void> {
  await runner("docker", ["kill", container]);
}

// Runs the operator's command that restarts Docker, through the shell.
export async function restartDocker(command: string, runner: CommandRunner = run): Promise<void> {
  await runner("sh", ["-c", command]);
}

// Listens on a loopback port so nothing else can publish it, until closed.
export async function squatPort(port: number): Promise<{ close(): Promise<void> }> {
  const server: Server = createServer((socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  return { close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

// A port nothing listens on right now.
export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (typeof address !== "object" || address === null) throw new Error("no port");
  return address.port;
}

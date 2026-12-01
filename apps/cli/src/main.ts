#!/usr/bin/env node
// sandtable: the command line over the daemon's control API.
//
//   node apps/cli/src/main.ts <command> [arguments] [--root <dir>] [--json]
//
// The command table is the core's commands plus every features/<name>/shared/index.ts that exports
// `cliCommands`. `sandtable help` lists them. `open` starts the daemon itself, as a child process
// running apps/daemon/src/main.ts with this same Node.

import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { createInterface as createPromptInterface } from "node:readline/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { discoverCliCommands } from "./commands.ts";
import type { DaemonProcess, StartDaemonOptions } from "./open.ts";
import { runCli } from "./run.ts";

const DAEMON_MAIN = resolve(import.meta.dirname, "../../daemon/src/main.ts");

const features = await discoverCliCommands(resolve(import.meta.dirname, "../../../features"));
const argv = process.argv.slice(2);
const opening = argv[0] === "open";
process.exitCode = await runCli(argv, {
  cwd: process.cwd(),
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
  fetch: (url, init) => fetch(url, init),
  features,
  sleep: (ms) => sleep(ms),
  // A person can be asked only at a terminal.
  ...(process.stdin.isTTY === true ? { ask: (question: string) => askAtTerminal(question) } : {}),
  ...(opening ? { startDaemon, untilInterrupted } : {}),
});
// `open` may leave a follow loop waiting on a daemon it stopped: it is done.
if (opening) process.exit();

async function askAtTerminal(question: string): Promise<string> {
  const prompt = createPromptInterface({ input: process.stdin, output: process.stdout });
  try {
    // Ctrl-C at the prompt answers no.
    return await new Promise<string>((resolveAnswer, reject) => {
      prompt.once("SIGINT", () => {
        process.stdout.write("\n");
        resolveAnswer("");
      });
      prompt.question(question).then(resolveAnswer, reject);
    });
  } finally {
    prompt.close();
  }
}

// Ctrl-C reaches the daemon too, which stops itself; open waits for it.
let interrupt: () => void = () => undefined;
const interrupted = new Promise<void>((resolveInterrupt) => {
  interrupt = resolveInterrupt;
});
function untilInterrupted(): Promise<void> {
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => interrupt());
  return interrupted;
}

async function startDaemon(options: StartDaemonOptions): Promise<DaemonProcess> {
  const args = [
    "--disable-warning=ExperimentalWarning",
    DAEMON_MAIN,
    ...(options.spec === resolve(options.root, "sandtable.json") ? ["--root", options.root] : ["--spec", options.spec]),
  ];
  const child = spawn(process.execPath, args, {
    cwd: options.root,
    // A session token in the environment is the daemon's, as when it is started on its own.
    env: { ...process.env, SANDTABLE_SESSION_TOKEN: process.env["SANDTABLE_SESSION_TOKEN"] || options.token },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const stream of [child.stdout, child.stderr]) createInterface({ input: stream }).on("line", (line) => options.log(line));
  const exited = new Promise<number | null>((resolveExit) => {
    child.once("exit", (code) => resolveExit(code));
    child.once("error", () => resolveExit(null));
  });
  return {
    exited,
    async stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      const late = setTimeout(() => child.kill("SIGKILL"), 15_000);
      await exited;
      clearTimeout(late);
    },
  };
}

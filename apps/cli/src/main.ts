#!/usr/bin/env node
// sandtable: the command line over the daemon's control API.
//
//   node apps/cli/src/main.ts <command> [arguments] [--root <dir>] [--json]
//
// The command table is the core's commands plus every features/<name>/shared/index.ts that exports
// `cliCommands`. `sandtable help` lists them.

import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { discoverCliCommands } from "./commands.ts";
import { runCli } from "./run.ts";

const features = await discoverCliCommands(resolve(import.meta.dirname, "../../../features"));
process.exitCode = await runCli(process.argv.slice(2), {
  cwd: process.cwd(),
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
  fetch: (url, init) => fetch(url, init),
  features,
  sleep: (ms) => sleep(ms),
  // A person can be asked only at a terminal.
  ...(process.stdin.isTTY === true ? { ask: (question: string) => askAtTerminal(question) } : {}),
});

async function askAtTerminal(question: string): Promise<string> {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await prompt.question(question);
  } finally {
    prompt.close();
  }
}

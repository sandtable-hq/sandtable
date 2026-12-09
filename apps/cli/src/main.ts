#!/usr/bin/env node
// sandtable: the command line over the daemon's control API.
//
//   node apps/cli/src/main.ts <command> [arguments] [--root <dir>] [--json]
//
// The command table is the core's commands plus every features/<name>/shared/index.ts that exports
// `cliCommands`. `sandtable help` lists them. `start` starts the daemon itself, as a child process
// running the daemon's entry with this same Node: apps/daemon/src/main.ts in a checkout, its
// compiled .js in the installed package (packages/install).

import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { createInterface as createPromptInterface } from "node:readline/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { sandtableHome } from "@sandtable/home";
import { install, staleWebBuild, staleWebBuildMessage, versionOf } from "@sandtable/install";
import { createComposeDriver } from "@sandtable/runtime";
import { discoverCliCommands } from "./commands.ts";
import { interruptWaiter } from "./interrupt.ts";
import type { DaemonProcess, StartDaemonOptions } from "./start.ts";
import { runCli } from "./run.ts";

// Everything the command uses is declared above the await below: a `let` or `const` declared after
// it is not initialized while the command runs (main.test.ts checks this).
// Ctrl-C reaches the daemon too, which stops itself; start waits for it.
const untilInterrupted = interruptWaiter();
const features = await discoverCliCommands(install.features, install.moduleExtension);
const argv = process.argv.slice(2);
const starting = argv[0] === "start";
// destroy starts a daemon for as long as it takes when none is running.
const destroying = argv[0] === "destroy";
process.exitCode = await runCli(argv, {
  cwd: process.cwd(),
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
  fetch: (url, init) => fetch(url, init),
  features,
  sleep: (ms) => sleep(ms),
  // ~/Sandtable, or SANDTABLE_HOME: where DARs named by URL are cached.
  home: sandtableHome(process.env),
  // docs: the documentation that comes with this Sandtable.
  docsIndex: join(install.docsDist, "index.html"),
  openUrl: openInBrowser,
  // version: the root package.json's, the repository's in a checkout and the package's when installed.
  version: () => versionOf(install),
  // list and destroy --orphaned ask Docker directly, with no daemon.
  ...(argv[0] === "list" || destroying ? { docker: createComposeDriver() } : {}),
  // A person can be asked only at a terminal.
  ...(process.stdin.isTTY === true ? { ask: (question: string) => askAtTerminal(question) } : {}),
  ...(destroying ? { startDaemon } : {}),
  ...(starting
    ? {
        startDaemon,
        untilInterrupted,
        webBuildWarning: async () => {
          const stale = await staleWebBuild(install);
          return stale === null ? null : staleWebBuildMessage(stale);
        },
      }
    : {}),
  runDaemon: (args) => runEntry(install.daemonMain, args, "the daemon"),
  runMcp: (args) => runEntry(install.mcpMain, args, "the MCP server"),
});
// `start` may leave a follow loop waiting on a daemon it stopped: it is done.
// Once its output has left this process: process.exit drops what a pipe has not taken yet, such as
// the last lines of `sandtable destroy --yes | tee destroy.log`.
if (starting || destroying) {
  await Promise.all([process.stdout, process.stderr].map((stream) => new Promise<void>((resolve) => stream.write("", () => resolve()))));
  process.exit();
}

// `sandtable docs`: opens an address with the system's own opener, without waiting for the browser.
// Resolves false when the opener could not be started or failed.
function openInBrowser(url: string): Promise<boolean> {
  const [command, args]: [string, string[]] =
    process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  return new Promise((done) => {
    const child = spawn(command, args, { stdio: "ignore" });
    child.once("error", () => done(false));
    child.once("exit", (code) => done(code === 0));
  });
}

// `sandtable daemon` and `sandtable mcp`: the entry with this same Node, on this process's standard
// input and output, and Ctrl-C passed on to it, which stops itself.
function runEntry(entry: string, args: string[], what: string): Promise<number> {
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", entry, ...args], { stdio: "inherit" });
  const forward = (signal: NodeJS.Signals) => () => child.kill(signal);
  const onInt = forward("SIGINT");
  const onTerm = forward("SIGTERM");
  process.on("SIGINT", onInt);
  process.on("SIGTERM", onTerm);
  return new Promise((resolveExit) => {
    child.once("exit", (code, signal) => {
      process.off("SIGINT", onInt);
      process.off("SIGTERM", onTerm);
      resolveExit(code ?? (signal === null ? 1 : 0));
    });
    child.once("error", (error) => {
      process.stderr.write(`${what} could not start: ${error.message}\n`);
      resolveExit(1);
    });
  });
}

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

async function startDaemon(options: StartDaemonOptions): Promise<DaemonProcess> {
  const args = [
    "--disable-warning=ExperimentalWarning",
    install.daemonMain,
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

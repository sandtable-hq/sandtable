// `sandtable start` against an in-process daemon on the services' fakes. Shared by the start tests.

import { runCli, type CliIo, type DaemonProcess, type StartDaemonOptions } from "../src/index.ts";
// TODO(testkit): use packages/testkit's fixture daemon once it exists.
import { createDaemon, type Daemon } from "../../daemon/src/index.ts";
import type { Harness } from "../../../packages/services/test/fakes.ts";

export interface Run {
  code: number;
  out: string;
  err: string;
  started: number;
  stopped: number;
  // The questions start asked.
  asked: string[];
}

export interface StartOptions {
  // The answers to give, in order; the last one is given again. Absent: nobody can be asked.
  ask?: string | string[];
  // The Sandtable home, for DARs named by URL.
  home?: string;
  cwd?: string;
  // How start waits for Ctrl-C. Absent: the test presses it once start says it waits.
  untilInterrupted?: CliIo["untilInterrupted"];
  webBuildWarning?: CliIo["webBuildWarning"];
}

export async function start(h: Harness, argv: string[], options: StartOptions = {}): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const asked: string[] = [];
  let started = 0;
  let stopped = 0;
  let finished: () => void = () => undefined;
  const done = new Promise<void>((resolve) => (finished = resolve));
  const answers = options.ask === undefined ? undefined : Array.isArray(options.ask) ? [...options.ask] : [options.ask];
  const io: CliIo = {
    cwd: options.cwd ?? h.dir,
    out: (text) => {
      out.push(text);
      // What start prints once it waits for Ctrl-C: the test presses it.
      if (text.startsWith("Sandtable runs until you press Ctrl-C")) finished();
    },
    err: (text) => err.push(text),
    fetch: (url, init) => fetch(url, init),
    features: [],
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    pollMs: 5,
    waitLimitMs: 10_000,
    daemonStartMs: 10_000,
    ...(options.home === undefined ? {} : { home: options.home }),
    ...(options.webBuildWarning === undefined ? {} : { webBuildWarning: options.webBuildWarning }),
    ...(answers === undefined
      ? {}
      : {
          ask: async (question: string) => {
            asked.push(question);
            return (answers.length > 1 ? answers.shift() : answers[0]) ?? "";
          },
        }),
    startDaemon: async (given: StartDaemonOptions): Promise<DaemonProcess> => {
      started++;
      const daemon: Daemon = createDaemon({
        root: given.root,
        layout: h.ctx.layout,
        kinds: h.ctx.kinds,
        driver: h.ctx.driver,
        nodes: h.ctx.nodes,
        tokens: h.ctx.tokens,
        stack: async () => h.ctx.stack,
        upstreamDir: () => "/upstream",
        webDist: null,
        token: given.token,
        modules: [],
        network: { engine: { probeTimeoutMs: 2_000 }, publishDelayMs: 1 },
        log: (line) => given.log(line),
      });
      // The child process would write its daemon file a moment later. Stopping waits for the start
      // to settle: a daemon that finished starting after it was stopped would keep listening and
      // hold the test process open, which a slow machine running every test file at once can reach.
      const starting = new Promise<void>((resolve) => setTimeout(() => resolve(daemon.start().then(() => undefined)), 20)).catch(() => undefined);
      let ended: (code: number | null) => void = () => undefined;
      const exited = new Promise<number | null>((resolve) => (ended = resolve));
      return {
        exited,
        stop: async () => {
          stopped++;
          await starting;
          await daemon.stop();
          ended(0);
        },
      };
    },
    untilInterrupted: options.untilInterrupted ?? (() => done),
  };
  const code = await runCli(argv, io);
  return { code, out: out.join("\n"), err: err.join("\n"), started, stopped, asked };
}

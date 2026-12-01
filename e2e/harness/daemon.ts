// Starts, kills, and restarts the daemon for a suite, and gives a control client for it. Suites
// drive the network only through the control API.
//
// How the daemon is started is an assumption until apps/daemon exists: the harness runs the daemon
// command with `--spec <path> --port <port>`, and the session token in SANDTABLE_SESSION_TOKEN. If the
// daemon prints its URL with `#token=<token>`, the printed URL and token are used instead.

import { spawn, type ChildProcess } from "node:child_process";
import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { coreRoutes } from "@sandtable/model";
import { ControlApiError, createControlClient, type ControlClient } from "@sandtable/testkit";

export const SESSION_TOKEN_ENV = "SANDTABLE_SESSION_TOKEN";
const PRINTED_URL = /(https?:\/\/[^\s/#]+)\/?#token=([^\s&]+)/;

export interface DaemonOptions {
  command: readonly string[];
  cwd: string;
  specPath: string;
  port: number;
  token: string;
  // Everything the daemon prints is appended here.
  logFile?: string;
  readyTimeoutMs?: number;
}

export class DaemonProcess {
  readonly #options: DaemonOptions;
  #child: ChildProcess | null = null;
  #exited: Promise<void> = Promise.resolve();
  #output = "";
  // This run's output: the URL a daemon prints is read from the latest run only.
  #runOutput = "";
  #url: string;
  #token: string;
  #client: ControlClient;

  constructor(options: DaemonOptions) {
    this.#options = options;
    this.#url = `http://127.0.0.1:${options.port}`;
    this.#token = options.token;
    this.#client = createControlClient({ baseUrl: this.#url, token: this.#token });
  }

  get url(): string {
    return this.#url;
  }

  get token(): string {
    return this.#token;
  }

  get client(): ControlClient {
    return this.#client;
  }

  get running(): boolean {
    return this.#child !== null;
  }

  // What the daemon printed, all runs together.
  get output(): string {
    return this.#output;
  }

  // Starts the daemon and returns once /api/network answers.
  async start(): Promise<void> {
    if (this.#child) throw new Error("the daemon is already running");
    const [command, ...args] = this.#options.command;
    if (!command) throw new Error("no daemon command");
    const child = spawn(command, [...args, "--spec", this.#options.specPath, "--port", String(this.#options.port)], {
      cwd: this.#options.cwd,
      env: { ...process.env, [SESSION_TOKEN_ENV]: this.#options.token },
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.#child = child;
    this.#runOutput = "";
    this.#exited = new Promise((resolve) => child.once("exit", () => resolve()));
    void this.#exited.then(() => {
      if (this.#child === child) this.#child = null;
    });
    const onOutput = (chunk: Buffer): void => {
      const text = chunk.toString();
      this.#output += text;
      this.#runOutput += text;
      // The log is owner-only and never holds the session token: the printed URL carries it.
      if (this.#options.logFile) {
        const logFile = this.#options.logFile;
        void mkdir(dirname(logFile), { recursive: true, mode: 0o700 }).then(() => appendFile(logFile, redactToken(text), { mode: 0o600 }));
      }
      const printed = PRINTED_URL.exec(this.#runOutput);
      if (printed && (printed[1] !== this.#url || printed[2] !== this.#token)) {
        this.#url = printed[1]!;
        this.#token = printed[2]!;
        this.#client = createControlClient({ baseUrl: this.#url, token: this.#token });
      }
    };
    child.stdout?.on("data", onOutput);
    child.stderr?.on("data", onOutput);
    await this.#waitUntilReady(this.#options.readyTimeoutMs ?? 120_000);
  }

  // Sends a signal and waits for the process to end. SIGKILL is the crash the recovery suite needs.
  async kill(signal: NodeJS.Signals = "SIGKILL"): Promise<void> {
    const child = this.#child;
    if (!child) return;
    child.kill(signal);
    await this.#exited;
  }

  // Asks the daemon to stop, and kills it if it has not after the grace period.
  async stop(graceMs = 30_000): Promise<void> {
    const child = this.#child;
    if (!child) return;
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), graceMs);
    await this.#exited;
    clearTimeout(timer);
  }

  async restart(): Promise<void> {
    await this.stop();
    await this.start();
  }

  async #waitUntilReady(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let last: unknown = null;
    while (Date.now() < deadline) {
      if (!this.#child) throw new Error(`the daemon exited before it was ready. Output:\n${this.#output.slice(-2000)}`);
      try {
        await this.#client.call(coreRoutes.network);
        return;
      } catch (error) {
        last = error;
        // Answering with an error body still means it is up, unless the token is wrong.
        if (error instanceof ControlApiError && error.code !== "unauthorized" && error.status !== 0) return;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error(`the daemon was not ready after ${timeoutMs} ms: ${String(last)}`);
  }
}

// Replaces the token in a printed URL ("#token=...") so the daemon's log can be kept and shared.
export function redactToken(text: string): string {
  return text.replace(/#token=[^\s&]+/g, "#token=<redacted>");
}

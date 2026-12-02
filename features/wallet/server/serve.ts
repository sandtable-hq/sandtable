// Keeps the wallet's endpoint listening on its port while Sandtable runs: the port wallet.json
// records, or a new one the first time. A port another program holds, or a file that cannot be read,
// is reported on the Wallet screen and tried again every few seconds. Returns once the first attempt
// is made; `stopped` settles once the listener has closed.

import { relative } from "node:path";
import type { ServerContext } from "@sandtable/model";
import { rpcUrlOf } from "../shared/protocol.ts";
import { createEndpoint, type WalletEndpoint } from "./endpoint.ts";
import { readPort, walletFileOf, writePort } from "./port.ts";
import type { WalletService } from "./wallet.ts";

export interface ServeOptions {
  retryMs?: number;
  endpoint?: (port: number, wallet: WalletService, log: (message: string) => void) => WalletEndpoint;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function serveWallet(
  ctx: ServerContext,
  wallet: WalletService,
  signal: AbortSignal,
  options: ServeOptions = {},
): Promise<{ stopped: Promise<void> }> {
  const file = walletFileOf(ctx.paths.stateDir);
  const shown = relative(ctx.paths.specDir, file) || file;
  let endpoint: WalletEndpoint | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastProblem: string | null = null;
  // The attempt in progress, which stopping waits for before it closes what the attempt opened.
  let running: Promise<void> = Promise.resolve();

  const report = (state: "failed" | "off", problem: string, port: number | null): void => {
    wallet.setEndpoint({ state, url: port === null ? null : rpcUrlOf(port), port, problem });
    if (problem !== lastProblem) ctx.log(`wallet: ${problem}`);
    lastProblem = problem;
  };

  async function attempt(): Promise<void> {
    timer = null;
    if (signal.aborted || endpoint !== null) return;
    const recorded = await readPort(file);
    if ("problem" in recorded) {
      report("off", `the wallet does not listen: ${recorded.problem}. Sandtable reads it again every few seconds`, null);
      schedule();
      return;
    }
    const created = (options.endpoint ?? createEndpoint)(recorded.port ?? 0, wallet, ctx.log);
    try {
      await created.listen();
    } catch (error) {
      const held = (error as NodeJS.ErrnoException).code === "EADDRINUSE";
      report(
        "failed",
        held
          ? `port ${recorded.port} is held by another program, so the wallet does not listen. Sandtable tries again every few seconds. To move the wallet to another port, stop Sandtable and remove ${shown}; dApps then need the new URL`
          : `the wallet cannot listen on port ${recorded.port ?? "(any)"}: ${messageOf(error)}`,
        recorded.port,
      );
      schedule();
      return;
    }
    if (signal.aborted) {
      await created.close();
      return;
    }
    endpoint = created;
    lastProblem = null;
    let problem: string | null = null;
    if (recorded.port === null) {
      try {
        await writePort(file, created.port);
      } catch (error) {
        problem = `the wallet listens on port ${created.port}, and cannot record it in ${shown}, so its URL may change when Sandtable restarts: ${messageOf(error)}`;
        ctx.log(`wallet: ${problem}`);
      }
    }
    wallet.setEndpoint({ state: "listening", url: rpcUrlOf(created.port), port: created.port, problem });
    ctx.log(`wallet: dApps reach it at ${rpcUrlOf(created.port)}`);
  }

  function schedule(): void {
    if (signal.aborted || timer !== null) return;
    timer = setTimeout(() => {
      running = attempt();
    }, options.retryMs ?? 15_000);
  }

  const stopped = new Promise<void>((resolve) => {
    const stop = (): void => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      void running
        .then(async () => {
          const closing = endpoint;
          endpoint = null;
          await closing?.close();
        })
        .then(resolve, resolve);
    };
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
  running = attempt();
  await running;
  return { stopped };
}

// The wallet's port stays the same across Sandtable's restarts, in an owner-only wallet.json; a file
// it cannot read keeps the wallet off, and a port another program holds is tried again.

import assert from "node:assert/strict";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { rpcUrlOf } from "../shared/protocol.ts";
import { WALLET_FILE, readPort, walletFileOf } from "./port.ts";
import { serveWallet } from "./serve.ts";
import { until, world, type World } from "./testing/world.ts";
import { WalletService } from "./wallet.ts";

const cleanups: (() => Promise<void>)[] = [];
after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

async function start(w: World, retryMs = 20): Promise<{ wallet: WalletService; stop: () => Promise<void> }> {
  const wallet = new WalletService(w.ctx, { ledger: w.ledger });
  const controller = new AbortController();
  await wallet.follow(controller.signal);
  const { stopped } = await serveWallet(w.ctx, wallet, controller.signal, { retryMs });
  return {
    wallet,
    stop: async () => {
      controller.abort();
      await stopped;
    },
  };
}

async function answers(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000) });
    return response.ok;
  } catch {
    return false;
  }
}

test("the first start picks a port and records it, owner-only; the next start listens on the same one", async () => {
  const w = await world();
  cleanups.push(w.cleanup);
  const first = await start(w);
  const endpoint = first.wallet.endpoint;
  assert.equal(endpoint.state, "listening");
  assert.ok(endpoint.port !== null && endpoint.port > 0);
  assert.equal(endpoint.url, rpcUrlOf(endpoint.port));
  const file = walletFileOf(w.ctx.paths.stateDir);
  assert.ok(file.endsWith(`.sandtable/demo/${WALLET_FILE}`));
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { walletVersion: 1, port: endpoint.port });
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.ok(await answers(endpoint.port));
  assert.ok(w.logs.some((line) => line.includes(`dApps reach it at ${endpoint.url}`)));
  await first.stop();
  assert.equal(await answers(endpoint.port), false, "stopping closes the listener");

  const second = await start(w);
  assert.equal(second.wallet.endpoint.port, endpoint.port);
  assert.ok(await answers(endpoint.port));
  await second.stop();
});

test("a wallet.json that cannot be read keeps the wallet off and is not overwritten", async () => {
  const w = await world();
  cleanups.push(w.cleanup);
  const file = walletFileOf(w.ctx.paths.stateDir);
  await mkdir(w.ctx.paths.stateDir, { recursive: true });
  await writeFile(file, "{ not json");
  const served = await start(w);
  const endpoint = served.wallet.endpoint;
  assert.equal(endpoint.state, "off");
  assert.equal(endpoint.url, null);
  assert.match(endpoint.problem ?? "", /is not JSON/);
  assert.equal(await readFile(file, "utf8"), "{ not json");
  assert.ok("problem" in (await readPort(file)));

  // Fixed by hand: the next look finds it.
  await writeFile(file, JSON.stringify({ walletVersion: 1, port: 0 }));
  assert.ok("problem" in (await readPort(file)), "port 0 is not a port");
  await served.stop();
});

test("a port another program holds is reported and tried again until it is free", async () => {
  const w = await world();
  cleanups.push(w.cleanup);
  const holder = createServer();
  await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", resolve));
  const port = (holder.address() as AddressInfo).port;
  await mkdir(w.ctx.paths.stateDir, { recursive: true });
  await writeFile(walletFileOf(w.ctx.paths.stateDir), JSON.stringify({ walletVersion: 1, port }));
  const served = await start(w);
  assert.equal(served.wallet.endpoint.state, "failed");
  assert.equal(served.wallet.endpoint.port, port);
  assert.match(served.wallet.endpoint.problem ?? "", new RegExp(`port ${port} is held by another program`));
  assert.match(served.wallet.endpoint.problem ?? "", /remove \.sandtable\/demo\/wallet\.json/);
  await new Promise<void>((resolve) => holder.close(() => resolve()));
  await until(() => served.wallet.endpoint.state === "listening", "the retry", 3000);
  assert.equal(served.wallet.endpoint.port, port);
  await served.stop();
});

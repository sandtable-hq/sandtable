// A network for the wallet's tests, without Docker: a spec whose seed gives alice-app, bob-app, and
// issuer-app primary parties on two validators, the env with their party ids, a network snapshot
// with every unit running, and a ledger client that records what it is asked and answers what the
// test says.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseSpec, type NetworkService, type NetworkSnapshot, type NetworkSpec, type NetworkSpecInput, type ServerContext } from "@sandtable/model";
import { buildEnv, buildNetworkSnapshot, buildState } from "@sandtable/testkit";
import type { EventSink } from "../wallet.ts";
import { LedgerError, type LedgerClient } from "../ledger.ts";

export const PARTIES = {
  alice: "alice::1220aa11",
  issuer: "issuer::1220aa11",
  bob: "bob::1220bb22",
} as const;

export const SPEC: NetworkSpecInput = {
  apiVersion: "sandtable/v1",
  name: "demo",
  stack: "splice-0.10.3",
  units: [
    { id: "global", kind: "sv" },
    { id: "bank-a", kind: "validator" },
    { id: "bank-b", kind: "validator" },
  ],
  seed: {
    parties: [
      { alias: "issuer", on: "bank-a" },
      { alias: "alice", on: "bank-a" },
      { alias: "bob", on: "bank-b" },
    ],
    users: [
      { id: "alice-app", on: "bank-a", rights: [{ actAs: "alice" }], primaryParty: "alice" },
      { id: "issuer-app", on: "bank-a", rights: [{ actAs: "issuer" }], primaryParty: "issuer" },
      { id: "bob-app", on: "bank-b", rights: [{ actAs: "bob" }], primaryParty: "bob" },
      // No primary party: not an account.
      { id: "reader", on: "bank-b", rights: [{ readAs: "bob" }] },
    ],
  },
};

export interface LedgerCall {
  kind: "submit" | "call";
  base: string;
  token: string;
  body?: unknown;
  request?: { method: string; path: string; query: string; body: unknown };
}

// A ledger client whose answers the test sets. Submissions wait for `release` when `hold` is set.
export class FakeLedger implements LedgerClient {
  readonly calls: LedgerCall[] = [];
  submitAnswer: { updateId: string; completionOffset: number } | LedgerError = { updateId: "1220update", completionOffset: 42 };
  callAnswer: unknown | LedgerError = { offset: 7 };
  hold = false;
  #release: (() => void)[] = [];

  release(): void {
    for (const resolve of this.#release.splice(0)) resolve();
  }

  async submitAndWait(base: string, token: string, body: Record<string, unknown>): Promise<{ updateId: string; completionOffset: number }> {
    this.calls.push({ kind: "submit", base, token, body });
    if (this.hold) await new Promise<void>((resolve) => this.#release.push(resolve));
    if (this.submitAnswer instanceof LedgerError) throw this.submitAnswer;
    return this.submitAnswer;
  }

  async call(base: string, token: string, request: { method: string; path: string; query: URLSearchParams; body: unknown }): Promise<unknown> {
    this.calls.push({
      kind: "call",
      base,
      token,
      request: { method: request.method, path: request.path, query: request.query.toString(), body: request.body },
    });
    if (this.callAnswer instanceof LedgerError) throw this.callAnswer;
    return this.callAnswer;
  }
}

export interface World {
  dir: string;
  ctx: ServerContext;
  spec: NetworkSpec;
  snapshot: NetworkSnapshot;
  ledger: FakeLedger;
  published: { topic: string; data: unknown }[];
  logs: string[];
  tokensMinted: { unit: string; user: string }[];
  deliver(snapshot: NetworkSnapshot): void;
  cleanup(): Promise<void>;
}

export function parsed(input: NetworkSpecInput): NetworkSpec {
  const result = parseSpec(input);
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.value;
}

export async function world(input: NetworkSpecInput = SPEC): Promise<World> {
  const dir = await mkdtemp(join(tmpdir(), "st-wallet-"));
  const spec = parsed(input);
  const state = buildState(spec);
  const listeners: ((snapshot: NetworkSnapshot) => void)[] = [];
  const w: World = {
    dir,
    spec,
    snapshot: buildNetworkSnapshot({ spec, state }),
    ledger: new FakeLedger(),
    published: [],
    logs: [],
    tokensMinted: [],
    ctx: undefined as unknown as ServerContext,
    deliver(snapshot) {
      w.snapshot = snapshot;
      for (const listener of listeners) listener(snapshot);
    },
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
  const network: NetworkService = {
    snapshot: async () => w.snapshot,
    subscribe: (listener) => {
      listeners.push(listener);
      return () => listeners.splice(listeners.indexOf(listener), 1);
    },
    spec: async () => w.spec,
    state: async () => state,
    lock: async () => null,
    env: async () => buildEnv(w.snapshot, { parties: { "bank-a": { alice: PARTIES.alice, issuer: PARTIES.issuer }, "bank-b": { bob: PARTIES.bob } } }),
    token: async (request) => {
      w.tokensMinted.push({ unit: request.unit, user: request.user });
      return { ...request, audience: "test-audience", token: `ledger-token-${request.user}-${request.unit}` };
    },
    change: () => Promise.reject(new Error("not used")),
  };
  const unused = new Proxy({}, { get: () => Promise.reject(new Error("not used")) }) as never;
  w.ctx = {
    paths: { specDir: dir, stateDir: join(dir, ".sandtable", "demo") },
    network,
    nodes: unused,
    collectors: unused,
    events: { publish: (topic, data) => w.published.push({ topic, data }) },
    log: (message) => w.logs.push(message),
  };
  return w;
}

// An event stream that keeps what it is sent.
export class RecordingSink implements EventSink {
  readonly events: { event: string; args: unknown[] }[] = [];
  closed = false;
  send(event: string, args: unknown[]): void {
    this.events.push({ event, args });
  }
  close(): void {
    this.closed = true;
  }
  named(event: string): unknown[] {
    return this.events.filter((item) => item.event === event).map((item) => item.args[0]);
  }
}

// Waits until the check holds, a turn of the event loop at a time.
export async function until(check: () => boolean, what: string, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

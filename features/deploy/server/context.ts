// What every deploy handler needs besides the ServerContext: where the spec and the network's state
// directory are, the DAR store, a clock, and command ids. Tests replace each of them.

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { LedgerApi, NetworkSpec, ServerContext } from "@sandtable/model";
import { SANDTABLE_USER } from "../shared/types.ts";
import { createFileDarStore, type DarStore } from "./dar-store.ts";
import { invalid, notFound } from "./errors.ts";
import type { WatchOptions } from "./watch.ts";

export interface DeployPaths {
  // The directory of sandtable.json. Spec paths, such as a DAR's, are relative to it.
  specDir: string;
  // The network's state directory, .sandtable/<network>. Uploaded DARs are kept under it.
  stateDir: string;
}

export interface DeployOptions {
  // Where the spec and the state directory are. The default reads them from the context.
  paths?: (ctx: ServerContext) => Promise<DeployPaths>;
  store?: (paths: DeployPaths) => DarStore;
  now?: () => Date;
  newCommandId?: () => string;
  // Watch mode's runner, watcher, and timers. Tests replace them.
  watch?: WatchOptions;
}

export interface DeployDeps {
  paths(ctx: ServerContext): Promise<DeployPaths>;
  store(paths: DeployPaths): DarStore;
  now(): Date;
  newCommandId(): string;
}

export function defaultPaths(ctx: ServerContext): Promise<DeployPaths> {
  return Promise.resolve({ specDir: ctx.paths.specDir, stateDir: ctx.paths.stateDir });
}

export function resolveDeps(options: DeployOptions): DeployDeps {
  const stores = new Map<string, DarStore>();
  const makeStore = options.store ?? ((paths: DeployPaths) => createFileDarStore(join(paths.stateDir, "dars")));
  return {
    paths: options.paths ?? defaultPaths,
    // One store per state directory, so writes to its index are serialized.
    store(paths) {
      let store = stores.get(paths.stateDir);
      if (store === undefined) {
        store = makeStore(paths);
        stores.set(paths.stateDir, store);
      }
      return store;
    },
    now: options.now ?? (() => new Date()),
    newCommandId: options.newCommandId ?? (() => `st-deploy-${randomUUID()}`),
  };
}

export function validatorsOf(spec: NetworkSpec): string[] {
  return spec.units.filter((unit) => unit.kind === "validator").map((unit) => unit.id);
}

// Parties, users, DARs, and submissions go to validators, as the spec's seed does.
export function requireValidator(spec: NetworkSpec, unit: string): void {
  const found = spec.units.find((candidate) => candidate.id === unit);
  if (found === undefined) throw notFound(`"${unit}" is not a unit of network ${spec.name}`);
  if (found.kind !== "validator") throw invalid(`"${unit}" is the ${found.kind} unit. Choose a validator`);
}

export function requireUnit(spec: NetworkSpec, unit: string): void {
  if (!spec.units.some((candidate) => candidate.id === unit)) throw notFound(`"${unit}" is not a unit of network ${spec.name}`);
}

// The Ledger API of a unit as Sandtable's own user, which is an admin on every participant.
export function adminLedger(ctx: ServerContext, unit: string): LedgerApi {
  return ctx.nodes.ledger(unit, { userId: SANDTABLE_USER });
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

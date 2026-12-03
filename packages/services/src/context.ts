// What the services are built from. The daemon injects every implementation: the layout, the unit
// kinds, the runtime driver, node access, and token minting. Nothing here names a concrete one.

import type { Layout, NodeAccess, RuntimeDriver, StackManifest, UnitKind } from "@sandtable/model";
import type { NetworkPaths, ProjectPaths } from "@sandtable/store";
import { ServiceError } from "./errors.ts";

// Unit kind name to its implementation.
export type UnitKinds = Readonly<Record<string, UnitKind>>;

export interface StackInput {
  manifest: StackManifest;
  // Checksum of the manifest file, recorded in the lock.
  sha256: string;
}

// Mints Ledger API tokens: the admin tokens in `/api/env` and env.json, and a token for any user from
// `POST /api/tokens`. packages/canton-client implements it: the token format is upstream's (PLAN.md
// section 6.6).
export interface TokenIssuer {
  audience: string;
  token(userId: string): string;
}

export interface NetworkContext {
  project: ProjectPaths;
  network: NetworkPaths;
  layout: Layout;
  kinds: UnitKinds;
  driver: RuntimeDriver;
  nodes: NodeAccess;
  stack: StackInput;
  // Where the stack's pinned upstream files are.
  upstreamDir: string;
  tokens: TokenIssuer;
  now(): Date;
  // A new unique id: plan ids, operation ids, instance ids.
  newId(prefix: string): string;
  log(message: string): void;
}

// The user Sandtable acts as on every participant.
export { ADMIN_USER } from "@sandtable/model";

// Sandtable version recorded in the lock. It equals the root package.json's version, which
// test/version.test.ts checks.
export const SANDTABLE_VERSION = "0.1.0";

export function kindOf(kinds: UnitKinds, name: string): UnitKind {
  const kind = kinds[name];
  if (kind === undefined) throw new ServiceError("internal", `no unit kind "${name}" is installed`);
  return kind;
}

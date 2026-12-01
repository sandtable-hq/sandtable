// The lock, sandtable.lock.json (PLAN.md sections 10.2 and 15): the daemon records port blocks as
// units are created and forgotten, and each seed DAR's checksum and main package when a plan is made.
// A lock that cannot be read is never overwritten.

import { EPHEMERAL_PORT_START, PORT_BLOCK_SIZE, appsOf, canonicalJson, type Lock, type NetworkSpec, type Problem, type UnitState } from "@sandtable/model";
import { lockFile } from "@sandtable/store";
import { SANDTABLE_VERSION, type NetworkContext } from "./context.ts";
import { messageOf } from "./errors.ts";

export function newLock(ctx: Pick<NetworkContext, "stack">): Lock {
  return {
    lockVersion: 1,
    sandtable: SANDTABLE_VERSION,
    stack: { id: ctx.stack.manifest.id, manifest: ctx.stack.sha256 },
    images: {},
    portBlocks: {},
    dars: {},
  };
}

// Reads the lock, or a new one, applies the change, and writes it when something changed. Returns
// the lock before the change, or null when there was none or it could not be read.
export async function updateLock(ctx: Pick<NetworkContext, "stack" | "project" | "log">, change: (lock: Lock) => Lock): Promise<Lock | null> {
  const file = lockFile(ctx.project.lock);
  let lock: Lock | null;
  try {
    lock = await file.read();
  } catch (error) {
    ctx.log(`not updating the lock: ${messageOf(error)}`);
    return null;
  }
  const next = change(lock ?? newLock(ctx));
  if (lock === null || canonicalJson(lock) !== canonicalJson(next)) await file.write(next);
  return lock;
}

// The port block that holds the lock's app ports, by the spec's port base: the block of the first
// app port that is inside the network's range. Null when the lock has none.
export function appBlockOf(spec: Pick<NetworkSpec, "runtime">, lock: Pick<Lock, "apps"> | null): number | null {
  const base = spec.runtime.portBase;
  for (const entry of Object.values(lock?.apps ?? {})) {
    if (entry.port >= base) return Math.floor((entry.port - base) / PORT_BLOCK_SIZE);
  }
  return null;
}

// Each app's gateway port (phase A2), recorded in the lock so an app's URL stays the same across
// restarts and machines. Every app's port is in one block of its own after the units' blocks: the
// block the lock's app ports are in while no unit uses it, otherwise the lowest block from the
// number of units on that no unit in state uses and the lock keeps for no unit of the spec. An app
// keeps its port while it is in that block. A port in the ephemeral range is a problem, as for a
// unit's block.
export function appPorts(
  spec: NetworkSpec,
  units: Readonly<Record<string, Pick<UnitState, "block">>>,
  lock: Pick<Lock, "apps" | "portBlocks"> | null,
): { ports: Record<string, number>; problems: Problem[] } {
  const apps = appsOf(spec);
  if (apps.length === 0) return { ports: {}, problems: [] };
  const base = spec.runtime.portBase;
  const taken = new Set(Object.values(units).map((unit) => unit.block));
  for (const unit of spec.units) {
    const block = lock?.portBlocks[unit.id];
    if (block !== undefined) taken.add(block);
  }
  let block = appBlockOf(spec, lock);
  if (block === null || block < 1 || taken.has(block)) {
    block = Math.max(1, spec.units.length);
    while (taken.has(block)) block++;
  }
  const first = base + PORT_BLOCK_SIZE * block;
  const inBlock = (port: number): boolean => port >= first && port < first + PORT_BLOCK_SIZE;
  const ports: Record<string, number> = {};
  const used = new Set<number>();
  // Ports the lock records are kept first, in spec order, so a new app never takes one.
  for (const app of apps) {
    const known = lock?.apps?.[app.id]?.port;
    if (known !== undefined && inBlock(known) && !used.has(known)) {
      ports[app.id] = known;
      used.add(known);
    }
  }
  const problems: Problem[] = [];
  apps.forEach((app, index) => {
    if (ports[app.id] !== undefined) return;
    let port = first;
    while (port < first + PORT_BLOCK_SIZE && (used.has(port) || !inBlock(port))) port++;
    if (port >= first + PORT_BLOCK_SIZE) {
      problems.push({ path: `apps.${index}`, message: `the apps' port block ${block} has no free port for ${app.id}: at most ${PORT_BLOCK_SIZE} apps` });
      return;
    }
    ports[app.id] = port;
    used.add(port);
  });
  for (const [id, port] of Object.entries(ports)) {
    if (port >= EPHEMERAL_PORT_START)
      problems.push({ path: "runtime.portBase", message: `app ${id}'s port ${port} is in the ephemeral port range, which starts at ${EPHEMERAL_PORT_START}` });
  }
  return { ports, problems };
}

// The lock with these app ports: no `apps` field when there are none.
export function withAppPorts(lock: Lock, ports: Record<string, number>): Lock {
  const { apps: _apps, ...rest } = lock;
  const entries = Object.entries(ports);
  return entries.length === 0 ? rest : { ...rest, apps: Object.fromEntries(entries.map(([id, port]) => [id, { port }])) };
}

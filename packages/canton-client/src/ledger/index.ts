// LedgerApi over the JSON Ledger API: one function per method, each in the file for its API area.
// Every method takes the model's LedgerCallOptions last, which `withCallOptions` turns into a
// context whose requests carry the caller's signal and the call's deadline.

import { NodeError, type LedgerApi, type LedgerCallOptions } from "@sandtable/model";
import { submit } from "./commands.ts";
import type { LedgerContext } from "./context.ts";
import { packages, uploadDar, vetting } from "./packages.ts";
import { allocateParty, parties } from "./parties.ts";
import { connectedSynchronizers, latestPrunedOffset, ledgerEnd, participantId, ready, recordTimeToOffset } from "./state.ts";
import { activeContracts, updateById, updateByOffset, updatesPage } from "./updates.ts";
import { createUser, deleteUser, grantRights, revokeRights, rights, setPrimaryParty, users } from "./users.ts";

// Runs one call with the caller's options. The signal cancels every request the call makes, and the
// call rejects with its reason. The timeout bounds the whole call: when it passes, the request in
// flight is cancelled and the call rejects with NodeError "unreachable", code TIMEOUT, as a request
// that ran out of time does.
export async function withCallOptions<T>(ctx: LedgerContext, options: LedgerCallOptions | undefined, run: (ctx: LedgerContext) => Promise<T>): Promise<T> {
  if (options === undefined || (options.signal === undefined && options.timeoutMs === undefined)) return run(ctx);
  const signals: AbortSignal[] = [];
  if (ctx.transport.signal !== undefined) signals.push(ctx.transport.signal);
  if (options.signal !== undefined) signals.push(options.signal);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const { timeoutMs } = options;
  if (timeoutMs !== undefined) {
    const deadline = new AbortController();
    timer = setTimeout(() => deadline.abort(new NodeError("unreachable", `${ctx.unit}: the call did not finish within ${timeoutMs} ms`, "TIMEOUT")), timeoutMs);
    signals.push(deadline.signal);
  }
  const bounded = (limit: number): number => (timeoutMs === undefined ? limit : Math.min(limit, timeoutMs));
  try {
    return await run({
      ...ctx,
      transport: { ...ctx.transport, signal: AbortSignal.any(signals), timeoutMs: bounded(ctx.transport.timeoutMs) },
      longTimeoutMs: bounded(ctx.longTimeoutMs),
    });
  } finally {
    clearTimeout(timer);
  }
}

export function ledgerApi(ctx: LedgerContext): LedgerApi {
  const go = <T>(options: LedgerCallOptions | undefined, run: (ctx: LedgerContext) => Promise<T>): Promise<T> => withCallOptions(ctx, options, run);
  return {
    ready: (options) => go(options, (c) => ready(c)),
    participantId: (options) => go(options, (c) => participantId(c)),
    connectedSynchronizers: (options) => go(options, (c) => connectedSynchronizers(c)),
    ledgerEnd: (synchronizerIds, options) => go(options, (c) => ledgerEnd(c, synchronizerIds)),
    latestPrunedOffset: (options) => go(options, (c) => latestPrunedOffset(c)),
    parties: (options) => go(options, (c) => parties(c)),
    allocateParty: (input, options) => go(options, (c) => allocateParty(c, input)),
    users: (options) => go(options, (c) => users(c)),
    createUser: (input, options) => go(options, (c) => createUser(c, input)),
    deleteUser: (userId, options) => go(options, (c) => deleteUser(c, userId)),
    setPrimaryParty: (userId, party, options) => go(options, (c) => setPrimaryParty(c, userId, party)),
    rights: (userId, options) => go(options, (c) => rights(c, userId)),
    grantRights: (userId, granted, options) => go(options, (c) => grantRights(c, userId, granted)),
    revokeRights: (userId, revoked, options) => go(options, (c) => revokeRights(c, userId, revoked)),
    uploadDar: (dar, upload, options) => go(options, (c) => uploadDar(c, dar, upload)),
    packages: (options) => go(options, (c) => packages(c)),
    vetting: (options) => go(options, (c) => vetting(c)),
    updatesPage: (input, options) => go(options, (c) => updatesPage(c, input)),
    updateById: (updateId, filter, options) => go(options, (c) => updateById(c, updateId, filter)),
    updateByOffset: (offset, filter, options) => go(options, (c) => updateByOffset(c, offset, filter)),
    recordTimeToOffset: (synchronizerId, recordTime, options) => go(options, (c) => recordTimeToOffset(c, synchronizerId, recordTime)),
    activeContracts: (input, options) => go(options, (c) => activeContracts(c, input)),
    submit: (submission, options) => go(options, (c) => submit(c, submission)),
  };
}

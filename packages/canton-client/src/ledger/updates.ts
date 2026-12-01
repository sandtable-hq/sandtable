// Reading the ledger: pages of updates, one update by id or offset, and pages of active contracts.
// JSON Ledger API, UpdateService and StateService, through their paged endpoints (PLAN.md section 8.2).

import type { ActiveContract, LedgerUpdate, UpdateFilter } from "@sandtable/model";
import type { Failure } from "../errors.ts";
import { integer, list, nextPageToken, object, parseBody, type WireObject } from "../wire.ts";
import { ledgerCall, type LedgerContext } from "./context.ts";
import { activeContractFrom, eventFormat, updateFormat, updateFrom } from "./update-codec.ts";

// POST /v2/updates/get-updates-page { updateFormat, beginOffsetExclusive, maxPageSize }
//   -> { updates: [{ update }], lowestPageOffsetExclusive, highestPageOffsetInclusive, nextPageToken }.
// Updates with offsets after `afterOffset`, oldest first. The next page starts after `highestOffset`.
// Offset checkpoints are left out. A start before the pruning offset answers
// PARTICIPANT_PRUNED_DATA_ACCESSED, reported as "rejected" with that code.
export async function updatesPage(
  ctx: LedgerContext,
  input: { afterOffset: number; maxPageSize: number; filter: UpdateFilter },
): Promise<{ updates: LedgerUpdate[]; highestOffset: number }> {
  const request = { updateFormat: updateFormat(input.filter), beginOffsetExclusive: input.afterOffset, maxPageSize: input.maxPageSize };
  return ledgerCall(
    ctx,
    { method: "POST", path: "/v2/updates/get-updates-page", body: { json: request } },
    {
      decode: (response) => {
        const where = response.what;
        const body = object(parseBody(response), where);
        const updates = list(body, "updates", where)
          .map((item) => updateFrom(ctx.unit, object(item, where).update, where))
          .filter((update): update is LedgerUpdate => update !== null);
        return { updates, highestOffset: integer(body, "highestPageOffsetInclusive", where) };
      },
    },
  );
}

// POST /v2/updates/update-by-id { updateId, updateFormat } -> { update }. Null when this participant
// answers UPDATE_NOT_FOUND: it holds no such update visible to the filter (spike, F19).
export async function updateById(ctx: LedgerContext, updateId: string, filter: UpdateFilter): Promise<LedgerUpdate | null> {
  return lookup(ctx, "/v2/updates/update-by-id", { updateId, updateFormat: updateFormat(filter) });
}

// POST /v2/updates/update-by-offset { offset, updateFormat } -> { update }. Null on UPDATE_NOT_FOUND.
export async function updateByOffset(ctx: LedgerContext, offset: number, filter: UpdateFilter): Promise<LedgerUpdate | null> {
  return lookup(ctx, "/v2/updates/update-by-offset", { offset, updateFormat: updateFormat(filter) });
}

function lookup(ctx: LedgerContext, path: string, request: WireObject): Promise<LedgerUpdate | null> {
  return ledgerCall<LedgerUpdate | null>(
    ctx,
    { method: "POST", path, body: { json: request } },
    {
      decode: (response) => updateFrom(ctx.unit, object(parseBody(response), response.what).update, response.what),
      // Only the documented code means "no such update". A bare 404 could be a wrong address, and a
      // reader must not report absent for that.
      recover: (failure: Failure) => (failure.code === "UPDATE_NOT_FOUND" ? { value: null } : null),
    },
  );
}

// POST /v2/state/active-contracts-page { activeAtOffset, eventFormat, maxPageSize, pageToken }
//   -> { activeContracts: [{ contractEntry }], activeAtOffset, nextPageToken }.
// Every page of one snapshot must be read with the same offset and filter. Incomplete reassignments
// are not asked for.
export async function activeContracts(
  ctx: LedgerContext,
  input: { atOffset: number; filter: UpdateFilter; pageSize: number; pageToken: string | null },
): Promise<{ contracts: ActiveContract[]; nextPageToken: string | null }> {
  const request: Record<string, unknown> = { activeAtOffset: input.atOffset, eventFormat: eventFormat(input.filter), maxPageSize: input.pageSize };
  if (input.pageToken !== null) request.pageToken = input.pageToken;
  return ledgerCall(
    ctx,
    { method: "POST", path: "/v2/state/active-contracts-page", body: { json: request } },
    {
      decode: (response) => {
        const where = response.what;
        const body = object(parseBody(response), where);
        const contracts = list(body, "activeContracts", where)
          .map((entry) => activeContractFrom(entry, where))
          .filter((contract): contract is ActiveContract => contract !== null);
        return { contracts, nextPageToken: nextPageToken(body, "nextPageToken", where) };
      },
    },
  );
}

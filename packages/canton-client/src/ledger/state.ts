// The participant's identity and where its ledger stands: readiness, participant id, connected
// synchronizers, the ledger end, and record-time conversion. JSON Ledger API, StateService and
// PartyManagementService.

import type { RecordTimeLookup } from "@sandtable/model";
import { protocolError } from "../errors.ts";
import { integer, list, object, parseBody, string } from "../wire.ts";
import { ledgerCall, ledgerReadiness, type LedgerContext } from "./context.ts";

// GET /readyz. True when the participant serves its Ledger API.
export function ready(ctx: LedgerContext): Promise<boolean> {
  return ledgerReadiness(ctx, "/readyz");
}

// GET /v2/state/latest-pruned-offsets -> { participantPrunedUpToInclusive, allDivulgedContractsPrunedUpToInclusive }.
// The shape is from the JSON Ledger API reference on docs.canton.network, whose example writes the
// int64 values as strings; both forms are accepted. Not verified live: the spike network was down.
// 0 means nothing is pruned.
export function latestPrunedOffset(ctx: LedgerContext): Promise<number> {
  return ledgerCall(
    ctx,
    { method: "GET", path: "/v2/state/latest-pruned-offsets" },
    {
      decode: (response) => {
        const body = object(parseBody(response), response.what);
        return body.participantPrunedUpToInclusive === undefined ? 0 : integer(body, "participantPrunedUpToInclusive", response.what);
      },
    },
  );
}

// GET /v2/parties/participant-id -> { participantId }.
export function participantId(ctx: LedgerContext): Promise<string> {
  return ledgerCall(
    ctx,
    { method: "GET", path: "/v2/parties/participant-id" },
    { decode: (response) => string(object(parseBody(response), response.what), "participantId", response.what) },
  );
}

// GET /v2/state/connected-synchronizers -> { connectedSynchronizers: [{ synchronizerAlias, synchronizerId }] }.
// Asked without a party, so the permission field is unset.
export function connectedSynchronizers(ctx: LedgerContext): Promise<{ alias: string; synchronizerId: string }[]> {
  return ledgerCall(
    ctx,
    { method: "GET", path: "/v2/state/connected-synchronizers" },
    {
      decode: (response) => {
        const where = response.what;
        return list(object(parseBody(response), where), "connectedSynchronizers", where).map((entry) => {
          const synchronizer = object(entry, where);
          return { alias: string(synchronizer, "synchronizerAlias", where), synchronizerId: string(synchronizer, "synchronizerId", where) };
        });
      },
    },
  );
}

// GET /v2/state/ledger-end?synchronizer_id=<id>&... -> { offset, synchronizerTimes: [{ synchronizerId, recordTime }] }.
// The final record time comes back only for the synchronizers named in the query (spike, F19). With
// none named, the list is empty. Offset 0 means the participant's ledger is empty.
export function ledgerEnd(ctx: LedgerContext, synchronizerIds: readonly string[]): Promise<{ offset: number; recordTimes: Record<string, string> }> {
  return ledgerCall(
    ctx,
    { method: "GET", path: "/v2/state/ledger-end", query: synchronizerIds.map((id) => ["synchronizer_id", id] as const) },
    {
      decode: (response) => {
        const where = response.what;
        const body = object(parseBody(response), where);
        const recordTimes: Record<string, string> = {};
        for (const entry of list(body, "synchronizerTimes", where)) {
          const time = object(entry, where);
          recordTimes[string(time, "synchronizerId", where)] = string(time, "recordTime", where);
        }
        return { offset: body.offset === undefined ? 0 : integer(body, "offset", where), recordTimes };
      },
    },
  );
}

// GET /v2/state/convert-record-time-to-offset?record-time=<time>&synchronizer-id=<id> -> { offset }.
// RECORD_TIME_NOT_OBSERVED_YET when the participant has not reached that time on that synchronizer,
// usually a lag of under a minute. RECORD_TIME_NOT_FOUND when the time is pruned. A time before the
// participant joined returns offset 1 rather than RECORD_TIME_NOT_FOUND (spike, F19).
export function recordTimeToOffset(ctx: LedgerContext, synchronizerId: string, recordTime: string): Promise<RecordTimeLookup> {
  return ledgerCall<RecordTimeLookup>(
    ctx,
    {
      method: "GET",
      path: "/v2/state/convert-record-time-to-offset",
      query: [
        ["record-time", recordTime],
        ["synchronizer-id", synchronizerId],
      ],
    },
    {
      decode: (response) => {
        const offset = integer(object(parseBody(response), response.what), "offset", response.what);
        if (offset < 1) throw protocolError(response.what, `offset ${offset} is not a valid absolute offset`);
        return { kind: "offset", offset };
      },
      recover: (failure) => {
        if (failure.code === "RECORD_TIME_NOT_OBSERVED_YET") return { value: { kind: "not-observed-yet" } };
        if (failure.code === "RECORD_TIME_NOT_FOUND") return { value: { kind: "not-found" } };
        return null;
      },
    },
  );
}

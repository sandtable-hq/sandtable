// Parties known to a participant, and party allocation. JSON Ledger API, PartyManagementService.

import { boolean, list, nextPageToken, object, parseBody, string, type WireObject } from "../wire.ts";
import { ledgerCall, type LedgerContext } from "./context.ts";
import { allPages } from "../paging.ts";

// GET /v2/parties[?pageToken=<token>] -> { partyDetails: [{ party, isLocal, ... }], nextPageToken }.
// Every page is read. `local` is true when the party is hosted on this participant.
export function parties(ctx: LedgerContext): Promise<{ party: string; local: boolean }[]> {
  return allPages("GET /v2/parties", (pageToken) =>
    ledgerCall(
      ctx,
      { method: "GET", path: "/v2/parties", query: pageToken === null ? [] : [["pageToken", pageToken]] },
      {
        decode: (response) => {
          const where = response.what;
          const body = object(parseBody(response), where);
          const items = list(body, "partyDetails", where).map((entry) => partyOf(object(entry, where), where));
          return { items, next: nextPageToken(body, "nextPageToken", where) };
        },
      },
    ),
  );
}

// POST /v2/parties { partyIdHint, synchronizerId?, userId? } -> { partyDetails: { party } }.
// The participant may ignore the hint, so the returned id is the one to record. `grantActAsTo`
// names a user who gets CanActAs for the new party in the same call; the user must exist.
export function allocateParty(ctx: LedgerContext, input: { hint: string; synchronizerId?: string; grantActAsTo?: string }): Promise<string> {
  const body: Record<string, string> = { partyIdHint: input.hint, identityProviderId: "" };
  if (input.synchronizerId !== undefined) body.synchronizerId = input.synchronizerId;
  if (input.grantActAsTo !== undefined) body.userId = input.grantActAsTo;
  return ledgerCall(
    ctx,
    { method: "POST", path: "/v2/parties", body: { json: body } },
    {
      decode: (response) => {
        const where = response.what;
        return string(object(object(parseBody(response), where).partyDetails, where), "party", where);
      },
    },
  );
}

function partyOf(details: WireObject, where: string): { party: string; local: boolean } {
  return { party: string(details, "party", where), local: boolean(details, "isLocal", where, false) };
}

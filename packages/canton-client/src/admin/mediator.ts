// The SV's mediator, for traffic (milestone M5, phase T1): its verdicts, with each view's hash and
// informees, which is how an envelope the sequencer charged is matched to the parties it went to.
// Shapes are from mediator_inspection_service.proto in the stack's protos.
//
// Verdicts is a server stream that stays open for verdicts to come, so it is read until the limit,
// its own end marker, or a quiet spell (transport.ts, serverStream).
//
// Not verified against a live node yet: that `most_recently_received_record_time` is exclusive, and
// how soon a quiet spell can be told from a mediator that is slow to send its history.

import type { MediatorVerdict, VerdictView } from "@sandtable/model";
import { protocolError } from "../errors.ts";
import { adminStream, type AdminContext } from "./context.ts";
import {
  enumName,
  enumWord,
  hex,
  integer,
  list,
  message,
  object,
  oneof,
  requiredMessage,
  requiredTimestamp,
  string,
  strings,
  timestampToWire,
  type WireObject,
} from "./decode.ts";

// How long without a verdict before the mediator is taken to have sent what it has.
export const VERDICT_IDLE_MS = 1500;

function viewOf(id: number, view: WireObject, where: string): VerdictView {
  const hash = view.viewHash;
  if (!(hash instanceof Uint8Array)) throw protocolError(where, `view ${id} has no hash`);
  return {
    id,
    hash: hex(hash),
    informees: strings(view, "informees", where),
    confirmingParties: list(view, "confirmingParties", where).map((value) => {
      const quorum = object(value, where);
      return { parties: strings(quorum, "parties", where), threshold: integer(quorum, "threshold", where) };
    }),
    subViews: list(view, "subViews", where).map((value) => Number(value)),
  };
}

export function verdictOf(verdict: WireObject, where: string): MediatorVerdict {
  const word = enumWord(enumName(verdict, "verdict", where), "VERDICT_RESULT_", where);
  if (word !== "accepted" && word !== "rejected") throw protocolError(where, `unknown verdict ${word}`);
  const views = oneof(verdict, "views", where) === "transactionViews" ? message(verdict, "transactionViews", where) : null;
  const byId: WireObject = views === null || views.views === null || views.views === undefined ? {} : object(views.views, where);
  return {
    updateId: string(verdict, "updateId", where),
    recordTime: requiredTimestamp(verdict, "recordTime", where),
    finalizationTime: requiredTimestamp(verdict, "finalizationTime", where),
    result: word,
    submittingParticipant: string(verdict, "submittingParticipantUid", where),
    submittingParties: strings(verdict, "submittingParties", where),
    mediatorGroup: integer(verdict, "mediatorGroup", where),
    views: Object.entries(byId)
      .map(([id, view]) => viewOf(Number(id), object(view, where), where))
      .sort((a, b) => a.id - b.id),
    rootViews: views === null ? [] : list(views, "rootViews", where).map((value) => Number(value)),
  };
}

export function verdicts(ctx: AdminContext, query: { after: string | null; limit: number }, idleMs = VERDICT_IDLE_MS): Promise<MediatorVerdict[]> {
  return adminStream(ctx, "mediatorInspection", "Verdicts", query.after === null ? {} : { mostRecentlyReceivedRecordTime: timestampToWire(query.after) }, {
    limit: query.limit,
    idleMs,
    // After `complete`, the mediator sends nothing more (a logical synchronizer upgrade passed).
    last: (response) => oneof(response, "payload", "Verdicts") === "complete",
    decode: (response, where) => (oneof(response, "payload", where) === "verdict" ? verdictOf(requiredMessage(response, "verdict", where), where) : null),
  });
}

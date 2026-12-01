// What every Ledger API adapter function receives: one unit's JSON Ledger API, and the actor whose
// token signs each request. An adapter function never picks a user itself.

import { ENDPOINT_NAMES, type Actor } from "@sandtable/model";
import { call, readiness, type CallOptions } from "../call.ts";
import { addressOf, type EndpointsOf } from "../endpoints.ts";
import { signToken, type TokenOptions } from "../tokens.ts";
import type { HttpRequest, TransportOptions } from "../transport.ts";

export interface LedgerContext {
  unit: string;
  actor: Actor;
  transport: TransportOptions;
  // For calls that wait on the ledger: DAR uploads and submissions.
  longTimeoutMs: number;
  // The unit a participant belongs to, or null for a departed or foreign one.
  unitOfParticipant(participantId: string): string | null;
  // The JSON Ledger API's address. Throws NodeError when the unit publishes none.
  address(): string;
  // "Bearer <token>" for the actor.
  authorization: string;
}

export interface LedgerContextInput {
  unit: string;
  actor: Actor;
  endpoints: EndpointsOf;
  transport: TransportOptions;
  longTimeoutMs: number;
  token: TokenOptions;
  unitOfParticipant(participantId: string): string | null;
}

export function ledgerContext(input: LedgerContextInput): LedgerContext {
  return {
    unit: input.unit,
    actor: { userId: input.actor.userId },
    transport: input.transport,
    longTimeoutMs: input.longTimeoutMs,
    unitOfParticipant: input.unitOfParticipant,
    address: () => addressOf(input.endpoints, input.unit, ENDPOINT_NAMES.jsonApi),
    authorization: `Bearer ${signToken(input.actor.userId, input.token)}`,
  };
}

export type LedgerRequest = Omit<HttpRequest, "base" | "headers">;

// One JSON Ledger API request as the context's actor.
export async function ledgerCall<T>(ctx: LedgerContext, request: LedgerRequest, options: CallOptions<T>): Promise<T> {
  return call(ctx.transport, { ...request, base: ctx.address(), headers: { Authorization: ctx.authorization } }, options);
}

export async function ledgerReadiness(ctx: LedgerContext, path: string): Promise<boolean> {
  return readiness(ctx.transport, () => ({ method: "GET", path, base: ctx.address(), headers: { Authorization: ctx.authorization } }));
}

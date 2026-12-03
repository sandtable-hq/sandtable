// What experiments E21, E22, and E23 (PLAN.md milestones B and M5) do on the qual-a0 network: allocate
// a party, propose a topology mapping on chosen participants and see when it takes effect, act as a
// party, and see which participants hold an update. The network's three participants are the SV's
// and the two validators', bank-a and bank-b, so a party can have three hosts.
//
// Ledger API calls go through ledger-wire.ts; Admin API calls through admin-wire.ts. Tokens stay in
// the targets: nothing here puts one in a finding.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ADMIN_USER, READER_USER, type HostingPermission, type TopologyStoreRef } from "@sandtable/model";
import { permissionsRoutes } from "@sandtable/feature-permissions/shared";
import { adminWire, type AdminWire, type AuthorizeOutcome } from "./admin-wire.ts";
import { directTarget, jsonOf, ledgerCall, ledgerErrorOf, submitForTransaction, type LedgerTarget } from "./ledger-wire.ts";
import { A0_UNITS, openA0Network, type A0Network } from "./network.ts";
import { participantUid } from "./topology-proposals.ts";

export const UNITS = { a: A0_UNITS.a, b: A0_UNITS.b, sv: A0_UNITS.sv } as const;
export type UnitKey = keyof typeof UNITS;
export const HELLO_DAR = join("daml", "sandtable-hello-0.1.0.dar");

export interface Mapping {
  serial: number;
  threshold: number;
  participants: { participant: string; permission: HostingPermission }[];
}

export interface HostingContext {
  net: A0Network;
  wire: AdminWire;
  // Each unit's participant uid, and the reverse, for findings.
  uid: Record<string, string>;
  unitOf: Map<string, string>;
  // The synchronizer store, as bank-a's participant names it.
  store: TopologyStoreRef;
  admin: Record<string, LedgerTarget>;
  reader: Record<string, LedgerTarget>;
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export async function openHosting(experiment: "E21" | "E22" | "E23"): Promise<HostingContext> {
  const net = await openA0Network(experiment);
  const wire = await adminWire((unit) => net.unit(unit).endpoints);
  const uid: Record<string, string> = {};
  const unitOf = new Map<string, string>();
  const admin: Record<string, LedgerTarget> = {};
  const reader: Record<string, LedgerTarget> = {};
  for (const unit of Object.values(UNITS)) {
    const jsonApi = net.endpoint(unit, "json-api").address;
    admin[unit] = directTarget(jsonApi, await net.token(ADMIN_USER, unit));
    reader[unit] = directTarget(jsonApi, await net.token(READER_USER, unit));
    const answer = await ledgerCall(admin[unit], "/v2/parties/participant-id");
    const id = (jsonOf(answer.text) as { participantId?: string } | null)?.participantId;
    if (answer.status !== 200 || id === undefined) throw new Error(`no participant id from ${unit}: ${answer.status} ${answer.text.slice(0, 200)}`);
    uid[unit] = participantUid(id);
    unitOf.set(uid[unit], unit);
  }
  const store = (await wire.topology(UNITS.a).stores()).find((candidate) => candidate.kind === "synchronizer");
  if (store === undefined) throw new Error(`${UNITS.a}'s participant lists no synchronizer store`);
  return { net, wire, uid, unitOf, store, admin, reader };
}

// POST /v2/parties as the participant admin. Returns the party id.
export async function allocate(ctx: HostingContext, unit: string, hint: string): Promise<string> {
  const answer = await ledgerCall(ctx.admin[unit]!, "/v2/parties", { body: { partyIdHint: hint, identityProviderId: "" } });
  const party = (jsonOf(answer.text) as { partyDetails?: { party?: string } } | null)?.partyDetails?.party;
  if (answer.status !== 200 || party === undefined) throw new Error(`allocating ${hint} on ${unit}: ${answer.status} ${answer.text.slice(0, 300)}`);
  return party;
}

// The party's mapping in effect, as one participant reads it. Null when there is none yet.
export async function mappingOn(ctx: HostingContext, unit: string, party: string): Promise<Mapping | null> {
  const rows = await ctx.wire.topology(unit).transactions({ store: ctx.store, mapping: "party-to-participant", filter: party });
  const row = rows.filter((candidate) => candidate.operation === "add-replace" && candidate.content.kind === "party-to-participant").at(-1);
  if (row === undefined || row.content.kind !== "party-to-participant") return null;
  return {
    serial: row.serial,
    threshold: row.content.threshold,
    participants: row.content.participants.map((host) => ({ participant: host.participant, permission: host.permission })),
  };
}

// Polls until `ready` holds, or the time is up. Returns the last value and how long it took.
export async function waitFor<T>(read: () => Promise<T>, ready: (value: T) => boolean, timeoutMs: number): Promise<{ value: T; ms: number; met: boolean }> {
  const start = Date.now();
  let value = await read();
  while (!ready(value) && Date.now() - start < timeoutMs) {
    await sleep(1000);
    value = await read();
  }
  return { value, ms: Date.now() - start, met: ready(value) };
}

// The same proposal on each participant in turn. After each one, waits up to `settleMs` for `done`,
// and stops as soon as it holds: so the answer says which participants' signatures it took.
export async function proposeUntil(
  ctx: HostingContext,
  units: readonly string[],
  request: object,
  done: () => Promise<boolean>,
  settleMs: number,
): Promise<{ signedOn: string[]; outcomes: Record<string, AuthorizeOutcome>; met: boolean; ms: number }> {
  const start = Date.now();
  const outcomes: Record<string, AuthorizeOutcome> = {};
  const signedOn: string[] = [];
  for (const unit of units) {
    outcomes[unit] = await ctx.wire.authorize(unit, request);
    signedOn.push(unit);
    const settled = await waitFor(done, (value) => value, settleMs);
    if (settled.met) return { signedOn, outcomes, met: true, ms: Date.now() - start };
  }
  return { signedOn, outcomes, met: false, ms: Date.now() - start };
}

// A user on a unit, made as Sandtable makes users, and a target that acts as it.
export async function userOn(
  ctx: HostingContext,
  unit: string,
  id: string,
  rights: readonly string[],
): Promise<{ target: LedgerTarget; refused: string | null }> {
  try {
    await ctx.net.suite.daemon.client.call(permissionsRoutes.createUser, { body: { id, on: unit, rights: [...rights] } });
  } catch (error) {
    return { target: directTarget(ctx.net.endpoint(unit, "json-api").address, ""), refused: messageOf(error) };
  }
  return { target: directTarget(ctx.net.endpoint(unit, "json-api").address, await ctx.net.token(id, unit)), refused: null };
}

// A committed submission names its update and the contracts it created, by template id.
export type Submitted =
  | { ok: true; updateId: string; created: { templateId: string; contractId: string }[]; ms: number }
  | { ok: false; status: number; code: string | null; cause: string; ms: number };

// submit-and-wait-for-transaction. Never throws for a refusal.
export async function submit(target: LedgerTarget, user: string, actAs: readonly string[], commands: unknown[], commandId: string): Promise<Submitted> {
  const answer = await ledgerCall(target, "/v2/commands/submit-and-wait-for-transaction", {
    body: submitForTransaction({ commands, commandId, actAs, userId: user }),
    timeoutMs: 120_000,
  });
  const body = jsonOf(answer.text);
  const transaction = (body as { transaction?: { updateId?: string; events?: { CreatedEvent?: { contractId: string; templateId: string } }[] } } | null)
    ?.transaction;
  const updateId = transaction?.updateId;
  if (answer.status === 200 && updateId !== undefined) {
    const created = (transaction?.events ?? []).flatMap((event) =>
      event.CreatedEvent === undefined ? [] : [{ templateId: event.CreatedEvent.templateId, contractId: event.CreatedEvent.contractId }],
    );
    return { ok: true, updateId, created, ms: answer.ms };
  }
  const error = ledgerErrorOf(body);
  return { ok: false, status: answer.status, code: error?.code ?? null, cause: (error?.cause ?? answer.error ?? answer.text).slice(0, 400), ms: answer.ms };
}

// Which participants hold an update, read by Sandtable's reader on each: the number of events each
// returns, or why it returned none.
export async function seenBy(ctx: HostingContext, updateId: string): Promise<Record<string, string>> {
  const wildcard = { cumulative: [{ identifierFilter: { WildcardFilter: { value: { includeCreatedEventBlob: false } } } }] };
  const format = {
    includeTransactions: { eventFormat: { filtersForAnyParty: wildcard, verbose: false }, transactionShape: "TRANSACTION_SHAPE_LEDGER_EFFECTS" },
  };
  const seen: Record<string, string> = {};
  for (const unit of Object.values(UNITS)) {
    const answer = await ledgerCall(ctx.reader[unit]!, "/v2/updates/update-by-id", { body: { updateId, updateFormat: format } });
    const events = (jsonOf(answer.text) as { update?: { Transaction?: { value?: { events?: unknown[] } } } } | null)?.update?.Transaction?.value?.events;
    seen[unit] = answer.status === 200 ? `${events?.length ?? 0} events` : (ledgerErrorOf(jsonOf(answer.text))?.code ?? `HTTP ${answer.status}`);
  }
  return seen;
}

// Uploads the hello DAR to a unit's participant and vets it, as the participant admin.
export async function uploadHelloDar(ctx: HostingContext, unit: string): Promise<{ status: number; detail: string }> {
  const dar = await readFile(join(ctx.net.projectDir, HELLO_DAR));
  const answer = await ledgerCall(ctx.admin[unit]!, "/v2/dars?vetAllPackages=true", {
    body: dar,
    headers: { "content-type": "application/octet-stream" },
    timeoutMs: 120_000,
  });
  return {
    status: answer.status,
    detail: answer.status === 200 ? "uploaded and vetted" : (ledgerErrorOf(jsonOf(answer.text))?.code ?? answer.text.slice(0, 200)),
  };
}

export function outcomeLine(outcome: Submitted): string {
  return outcome.ok
    ? `committed (update ${outcome.updateId.slice(0, 16)}…)`
    : `refused: ${outcome.code ?? `HTTP ${outcome.status}`}, ${outcome.cause.slice(0, 160)}`;
}

export function authorizeLine(outcomes: Record<string, AuthorizeOutcome>): string {
  return Object.entries(outcomes)
    .map(([unit, outcome]) => (outcome.ok ? `${unit} signed${outcome.proposal ? " (a proposal)" : ""}` : `${unit} refused ${outcome.code ?? outcome.status}`))
    .join(", ");
}

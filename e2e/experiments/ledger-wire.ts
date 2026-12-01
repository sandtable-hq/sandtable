// How the phase A0 experiments E15 and E20 talk to the JSON Ledger API: directly with a user's token,
// or through an app's gateway, which adds the token itself. One call function for both, which never
// throws on an HTTP status and keeps what a comparison needs (status, headers, raw and decoded bytes,
// time); the request bodies the experiments send; and one reader for the messages of every stream.
//
// Shapes, from the JSON Ledger API OpenAPI document on docs.canton.network (version 3.7.5, a patch
// newer than the stack) and its AsyncAPI channel pages, and from the Canton source at the stack's
// tag (community/ledger/ledger-json-api/.../json/v2/Endpoints.scala):
//   - GetUpdatesRequest { beginExclusive, endInclusive?, updateFormat }; a stream item is
//     { update: { Transaction | OffsetCheckpoint | Reassignment | TopologyTransaction: { value } } }.
//   - GetActiveContractsRequest { activeAtOffset, eventFormat }; an item is
//     { contractEntry: { JsActiveContract: { createdEvent, synchronizerId } } }.
//   - GetCompletionsRequest { parties?, beginExclusive? } (/v2/commands/command-completions) and the
//     deprecated CompletionStreamRequest { userId?, parties, beginExclusive? } (/v2/commands/completions);
//     an item is { completionResponse: { Completion | OffsetCheckpoint | Empty: { value } } }.
//   - Errors are JsCantonError { code, cause, context, errorCategory, grpcCodeValue, traceId, ... },
//     as an HTTP body or, on a WebSocket, as a message.
//   - A WebSocket authenticates with the subprotocols `daml.ws.auth` and `jwt.token.<token>`; the
//     Authorization header is read first when both are present (Endpoints.scala, baseEndpoint).

import type { IncomingHttpHeaders } from "node:http";
import { request } from "node:http";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";

// Where a call goes and how it is authenticated. The token of a direct target is in its headers and
// subprotocols only: never put a target in a finding.
export interface LedgerTarget {
  via: "direct" | "gateway";
  // Every JSON Ledger API path is appended to it.
  base: string;
  headers: Readonly<Record<string, string>>;
  // What a page offers when it opens a WebSocket there.
  wsProtocols: readonly string[];
}

export function directTarget(base: string, token: string): LedgerTarget {
  return {
    via: "direct",
    base: base.replace(/\/+$/, ""),
    headers: { authorization: `Bearer ${token}` },
    wsProtocols: ["daml.ws.auth", `jwt.token.${token}`],
  };
}

// The gateway adds the token, so a page sends none and offers only `daml.ws.auth`.
export function gatewayTarget(gateway: string, unit: string, user: string): LedgerTarget {
  return {
    via: "gateway",
    base: `${gateway.replace(/\/+$/, "")}/sandtable/ledger/${encodeURIComponent(unit)}/${encodeURIComponent(user)}`,
    headers: {},
    wsProtocols: ["daml.ws.auth"],
  };
}

export function wsUrl(target: LedgerTarget, path: string): string {
  return `${target.base}${path}`.replace(/^http/, "ws");
}

export interface HttpAnswer {
  // 0 when no answer arrived.
  status: number;
  headers: IncomingHttpHeaders;
  // The body as it crossed the wire, and decoded when it was compressed.
  wireBytes: number;
  bytes: number;
  text: string;
  ms: number;
  // A connection error, also after part of an answer arrived. Null when the answer completed.
  error: string | null;
  // An error while the request was still being sent, when an answer arrived anyway: a server that
  // answers before reading the whole body, then closes.
  sendError: string | null;
}

export interface HttpCallOptions {
  method?: string;
  headers?: Readonly<Record<string, string>>;
  // A string or Buffer is sent as it is; anything else as JSON.
  body?: unknown;
  // Send the body with Transfer-Encoding: chunked instead of a Content-Length, in two pieces.
  chunked?: boolean;
  timeoutMs?: number;
}

function decoded(body: Buffer, encoding: string | undefined): Buffer {
  switch ((encoding ?? "").trim().toLowerCase()) {
    case "gzip":
    case "x-gzip":
      return gunzipSync(body);
    case "deflate":
      return inflateSync(body);
    case "br":
      return brotliDecompressSync(body);
    default:
      return body;
  }
}

function bodyBytes(body: unknown): { bytes: Buffer | null; json: boolean } {
  if (body === undefined) return { bytes: null, json: false };
  if (Buffer.isBuffer(body)) return { bytes: body, json: false };
  if (typeof body === "string") return { bytes: Buffer.from(body, "utf8"), json: false };
  return { bytes: Buffer.from(JSON.stringify(body), "utf8"), json: true };
}

// One HTTP request with node:http, outside any connection pool. Never throws for a status or a
// connection failure: the answer says what happened.
export function httpCall(url: string, options: HttpCallOptions = {}): Promise<HttpAnswer> {
  const target = new URL(url);
  const method = options.method ?? (options.body === undefined ? "GET" : "POST");
  const { bytes, json } = bodyBytes(options.body);
  const headers: Record<string, string> = { ...options.headers };
  const named = new Set(Object.keys(headers).map((name) => name.toLowerCase()));
  if (json && !named.has("content-type")) headers["content-type"] = "application/json";
  if (bytes !== null) {
    if (options.chunked) headers["transfer-encoding"] = "chunked";
    else headers["content-length"] = String(bytes.length);
  }
  const started = performance.now();
  return new Promise<HttpAnswer>((resolve) => {
    let settled = false;
    let status = 0;
    let answerHeaders: IncomingHttpHeaders = {};
    let sendError: string | null = null;
    const chunks: Buffer[] = [];
    const finish = (error: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const wire = Buffer.concat(chunks);
      let body: Buffer = wire;
      let decodeError: string | null = null;
      try {
        body = decoded(wire, typeof answerHeaders["content-encoding"] === "string" ? answerHeaders["content-encoding"] : undefined);
      } catch (cause) {
        decodeError = `the body could not be decoded: ${cause instanceof Error ? cause.message : String(cause)}`;
      }
      resolve({
        status,
        headers: answerHeaders,
        wireBytes: wire.length,
        bytes: body.length,
        text: body.toString("utf8"),
        ms: Math.round(performance.now() - started),
        error: error ?? decodeError,
        sendError,
      });
    };
    const outgoing = request(
      { hostname: target.hostname, port: target.port, path: `${target.pathname}${target.search}`, method, headers, agent: false },
      (answer) => {
        status = answer.statusCode ?? 0;
        answerHeaders = answer.headers;
        answer.on("data", (chunk: Buffer) => chunks.push(chunk));
        answer.on("end", () => finish(null));
        answer.on("error", (error) => finish(error.message));
        answer.on("close", () => finish(answer.complete ? null : "the answer was cut off"));
      },
    );
    const timeoutMs = options.timeoutMs ?? 60_000;
    const timer = setTimeout(() => {
      outgoing.destroy();
      finish(`no complete answer within ${timeoutMs} ms`);
    }, timeoutMs);
    outgoing.on("error", (error: NodeJS.ErrnoException) => {
      const reason = error.code ?? error.message;
      // An answer that has begun is read to its end: the error was in sending.
      if (status !== 0) sendError = reason;
      else finish(reason);
    });
    if (bytes === null) {
      outgoing.end();
    } else if (options.chunked) {
      const half = Math.floor(bytes.length / 2);
      outgoing.write(bytes.subarray(0, half));
      setTimeout(() => outgoing.end(bytes.subarray(half)), 20);
    } else {
      outgoing.end(bytes);
    }
  });
}

// A call to a JSON Ledger API path on a target.
export function ledgerCall(target: LedgerTarget, path: string, options: HttpCallOptions = {}): Promise<HttpAnswer> {
  return httpCall(`${target.base}${path}`, { ...options, headers: { ...target.headers, ...options.headers } });
}

export function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function integer(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
  return undefined;
}

// ---- Errors --------------------------------------------------------------------------------------

export interface LedgerError {
  code: string;
  cause: string;
  grpcCodeValue: number | null;
  errorCategory: number | null;
}

// A JsCantonError, or null for anything else.
export function ledgerErrorOf(value: unknown): LedgerError | null {
  const body = record(value);
  const code = text(body?.["code"]);
  const cause = text(body?.["cause"]);
  if (body === null || code === undefined || cause === undefined) return null;
  return { code, cause, grpcCodeValue: integer(body["grpcCodeValue"]) ?? null, errorCategory: integer(body["errorCategory"]) ?? null };
}

// Fields of an error that differ on every call even when the error is the same: the trace and
// correlation ids, and the trace and submission ids the node also puts in the context.
const VOLATILE_ERROR_FIELDS = ["traceId", "correlationId"];
const VOLATILE_CONTEXT_FIELD = /^(tid|trace[_-]?id|correlation[_-]?id|submission[_-]?id)$/i;

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  const object = record(value);
  if (object === null) return value;
  return Object.fromEntries(
    Object.keys(object)
      .sort()
      .map((key) => [key, canonical(object[key])]),
  );
}

// A body to compare two answers by: JSON with sorted keys and an error's trace ids removed, or the
// text trimmed.
export function comparableBody(body: string): string {
  const parsed = jsonOf(body);
  if (parsed === undefined) return body.trim();
  const object = record(parsed);
  if (object !== null && ledgerErrorOf(object) !== null) {
    const copy: Record<string, unknown> = { ...object };
    for (const field of VOLATILE_ERROR_FIELDS) delete copy[field];
    const context = record(copy["context"]);
    if (context !== null) copy["context"] = Object.fromEntries(Object.entries(context).filter(([key]) => !VOLATILE_CONTEXT_FIELD.test(key)));
    return JSON.stringify(canonical(copy));
  }
  return JSON.stringify(canonical(parsed));
}

export function contentTypeOf(headers: IncomingHttpHeaders): string {
  return String(headers["content-type"] ?? "")
    .replace(/\s+/g, "")
    .toLowerCase();
}

// How two answers to the same call differ: status, content type, and body as comparableBody reads
// them. Empty when they are the same.
export function answerDifferences(direct: HttpAnswer, gateway: HttpAnswer): string[] {
  const differences: string[] = [];
  if (direct.status !== gateway.status) differences.push(`status ${direct.status} directly, ${gateway.status} through the gateway`);
  if (contentTypeOf(direct.headers) !== contentTypeOf(gateway.headers))
    differences.push(`content type "${contentTypeOf(direct.headers)}" directly, "${contentTypeOf(gateway.headers)}" through the gateway`);
  if (comparableBody(direct.text) !== comparableBody(gateway.text)) differences.push(`the bodies differ (${direct.bytes} and ${gateway.bytes} bytes)`);
  if ((direct.error === null) !== (gateway.error === null))
    differences.push(`the connection failed ${direct.error === null ? "through the gateway" : "directly"}: ${direct.error ?? gateway.error ?? ""}`);
  return differences;
}

// Headers that belong to one connection or one moment, left out when comparing answers.
const PER_CONNECTION_HEADERS = new Set(["date", "connection", "keep-alive", "transfer-encoding", "content-length"]);

// Which response headers one side has and the other lacks, and which have other values.
export function headerDifferences(
  direct: IncomingHttpHeaders,
  gateway: IncomingHttpHeaders,
): { onlyDirect: string[]; onlyGateway: string[]; changed: string[] } {
  const names = (headers: IncomingHttpHeaders): Set<string> =>
    new Set(
      Object.keys(headers)
        .map((name) => name.toLowerCase())
        .filter((name) => !PER_CONNECTION_HEADERS.has(name)),
    );
  const left = names(direct);
  const right = names(gateway);
  const value = (headers: IncomingHttpHeaders, name: string): string => {
    const found = headers[name];
    return Array.isArray(found) ? found.join(", ") : String(found ?? "");
  };
  return {
    onlyDirect: [...left].filter((name) => !right.has(name)).sort(),
    onlyGateway: [...right].filter((name) => !left.has(name)).sort(),
    changed: [...left].filter((name) => right.has(name) && value(direct, name) !== value(gateway, name)).sort(),
  };
}

// ---- Requests ------------------------------------------------------------------------------------

export const WILDCARD = { cumulative: [{ identifierFilter: { WildcardFilter: { value: { includeCreatedEventBlob: false } } } }] };

export function templateFilter(templateIds: readonly string[]): unknown {
  return {
    cumulative: templateIds.map((templateId) => ({ identifierFilter: { TemplateFilter: { value: { templateId, includeCreatedEventBlob: false } } } })),
  };
}

export function eventFormat(parties: readonly string[], filter: unknown = WILDCARD): Record<string, unknown> {
  return { filtersByParty: Object.fromEntries(parties.map((party) => [party, filter])), verbose: false };
}

// POST /v2/state/active-contracts-page.
export function acsPageRequest(parties: readonly string[], activeAtOffset: number, maxPageSize: number, pageToken: string | null): Record<string, unknown> {
  const body: Record<string, unknown> = { activeAtOffset, eventFormat: eventFormat(parties), maxPageSize };
  if (pageToken !== null) body["pageToken"] = pageToken;
  return body;
}

// POST /v2/state/active-contracts, and the first message of its WebSocket.
export function acsRequest(parties: readonly string[], activeAtOffset: number): Record<string, unknown> {
  return { activeAtOffset, eventFormat: eventFormat(parties) };
}

// The first message of the /v2/updates WebSocket, and the body of POST /v2/updates. Without an end the
// stream follows the ledger end and does not terminate.
export function updatesRequest(parties: readonly string[], beginExclusive: number): Record<string, unknown> {
  return {
    beginExclusive,
    updateFormat: { includeTransactions: { eventFormat: eventFormat(parties), transactionShape: "TRANSACTION_SHAPE_ACS_DELTA" } },
  };
}

// GetCompletionsRequest, for /v2/commands/command-completions. Null parties leaves them out, which
// only a user that may read as any party is allowed (the request's documentation).
export function completionsRequest(parties: readonly string[] | null, beginExclusive: number): Record<string, unknown> {
  return parties === null ? { beginExclusive } : { parties, beginExclusive };
}

// CompletionStreamRequest, for the deprecated /v2/commands/completions. Without a user id the token's
// user is used.
export function completionStreamRequest(parties: readonly string[], beginExclusive: number, userId: string | null): Record<string, unknown> {
  return userId === null ? { parties, beginExclusive } : { userId, parties, beginExclusive };
}

export function createCommand(templateId: string, createArguments: Record<string, unknown>): Record<string, unknown> {
  return { CreateCommand: { templateId, createArguments } };
}

export function exerciseCommand(templateId: string, contractId: string, choice: string, choiceArgument: unknown): Record<string, unknown> {
  return { ExerciseCommand: { templateId, contractId, choice, choiceArgument } };
}

// JsCommands: the body of /v2/commands/submit-and-wait and /v2/commands/async/submit.
export function jsCommands(input: { commands: unknown[]; commandId: string; actAs: readonly string[]; userId: string }): Record<string, unknown> {
  return { commands: input.commands, commandId: input.commandId, actAs: input.actAs, readAs: [], userId: input.userId };
}

// The body of /v2/commands/submit-and-wait-for-transaction: the commands, and the transaction as the
// acting parties see it.
export function submitForTransaction(input: { commands: unknown[]; commandId: string; actAs: readonly string[]; userId: string }): Record<string, unknown> {
  return {
    commands: jsCommands(input),
    transactionFormat: { eventFormat: eventFormat(input.actAs), transactionShape: "TRANSACTION_SHAPE_LEDGER_EFFECTS" },
  };
}

// ---- Stream items --------------------------------------------------------------------------------

export interface CompletionItem {
  commandId: string;
  userId: string | null;
  actAs: string[];
  offset: number | null;
  updateId: string | null;
  submissionId: string | null;
  // The record time on the synchronizer, from synchronizerTime.
  recordTime: string | null;
  // Null for a completion that carries no status, which is a success.
  status: { code: number; message: string; details: number } | null;
  deduplication: unknown;
}

export type StreamItem =
  | { kind: "transaction"; updateId: string | null; offset: number | null; bytes: number }
  | { kind: "checkpoint"; offset: number | null; bytes: number }
  | { kind: "reassignment" | "topology" | "empty" | "incomplete" | "other"; bytes: number }
  | { kind: "contract"; contractId: string | null; bytes: number }
  | { kind: "completion"; completion: CompletionItem; bytes: number }
  | { kind: "error"; error: LedgerError; bytes: number }
  | { kind: "not-json"; bytes: number };

// Reads the inner value of a one-of: { Name: { value: {...} } } or { Name: {...} }.
function variant(value: unknown): [string, Record<string, unknown>] | null {
  const object = record(value);
  if (object === null) return null;
  const [name] = Object.keys(object);
  if (name === undefined) return null;
  const inner = record(object[name]);
  if (inner === null) return [name, {}];
  return [name, record(inner["value"]) ?? inner];
}

function completionFrom(value: Record<string, unknown>): CompletionItem {
  const status = record(value["status"]);
  const details = status?.["details"];
  return {
    commandId: text(value["commandId"]) ?? "",
    userId: text(value["userId"]) ?? null,
    actAs: Array.isArray(value["actAs"]) ? value["actAs"].filter((item): item is string => typeof item === "string") : [],
    offset: integer(value["offset"]) ?? null,
    updateId: text(value["updateId"]) ?? null,
    submissionId: text(value["submissionId"]) ?? null,
    recordTime: text(record(value["synchronizerTime"])?.["recordTime"]) ?? null,
    status:
      status === null
        ? null
        : { code: integer(status["code"]) ?? 0, message: text(status["message"]) ?? "", details: Array.isArray(details) ? details.length : 0 },
    deduplication: value["deduplicationPeriod"] ?? null,
  };
}

// One message of any of the JSON Ledger API's streams, or one element of a list endpoint's answer.
export function classifyItem(message: string): StreamItem {
  const bytes = Buffer.byteLength(message);
  const parsed = jsonOf(message);
  if (parsed === undefined) return { kind: "not-json", bytes };
  const error = ledgerErrorOf(parsed);
  if (error !== null) return { kind: "error", error, bytes };
  const object = record(parsed);
  if (object === null) return { kind: "other", bytes };
  if ("update" in object) {
    const found = variant(object["update"]);
    if (found === null) return { kind: "other", bytes };
    const [name, value] = found;
    if (name === "Transaction") return { kind: "transaction", updateId: text(value["updateId"]) ?? null, offset: integer(value["offset"]) ?? null, bytes };
    if (name === "OffsetCheckpoint") return { kind: "checkpoint", offset: integer(value["offset"]) ?? null, bytes };
    if (name === "Reassignment") return { kind: "reassignment", bytes };
    if (name === "TopologyTransaction") return { kind: "topology", bytes };
    return { kind: "other", bytes };
  }
  if ("completionResponse" in object) {
    const found = variant(object["completionResponse"]);
    if (found === null) return { kind: "other", bytes };
    const [name, value] = found;
    if (name === "Completion") return { kind: "completion", completion: completionFrom(value), bytes };
    if (name === "OffsetCheckpoint") return { kind: "checkpoint", offset: integer(value["offset"]) ?? null, bytes };
    if (name === "Empty") return { kind: "empty", bytes };
    return { kind: "other", bytes };
  }
  if ("contractEntry" in object) {
    const entry = record(object["contractEntry"]);
    const active = record(entry?.["JsActiveContract"]);
    if (active !== null) return { kind: "contract", contractId: text(record(active["createdEvent"])?.["contractId"]) ?? null, bytes };
    if (entry !== null && ("JsIncompleteAssigned" in entry || "JsIncompleteUnassigned" in entry)) return { kind: "incomplete", bytes };
    return { kind: "empty", bytes };
  }
  return { kind: "other", bytes };
}

// The elements of a list endpoint's answer (a JSON array), each read as a stream item. Null when the
// body is not an array.
export function listItems(body: string): StreamItem[] | null {
  const parsed = jsonOf(body);
  if (!Array.isArray(parsed)) return null;
  return parsed.map((item) => classifyItem(JSON.stringify(item)));
}

// Counts of items by kind, such as { transaction: 1, checkpoint: 3 }.
export function countKinds(items: readonly StreamItem[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) counts[item.kind] = (counts[item.kind] ?? 0) + 1;
  return counts;
}

export function completionsIn(items: readonly StreamItem[]): CompletionItem[] {
  return items.flatMap((item) => (item.kind === "completion" ? [item.completion] : []));
}

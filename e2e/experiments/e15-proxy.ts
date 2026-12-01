// What experiment E15 (e15-proxy.qual.ts) works out from what it observed, kept apart from the live
// calls so it is tested without Docker: the reads it compares, how an active-contracts page is read,
// what a stream did over its life, and the sentences its findings say.

import { classifyItem, countKinds, jsonOf, type CompletionItem, type StreamItem } from "./ledger-wire.ts";
import type { WsClosed, WsMessage } from "./ws-client.ts";

export function seconds(ms: number): string {
  return ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`;
}

export function kib(bytes: number): string {
  return bytes < 1024 ? `${bytes} bytes` : `${(bytes / 1024).toFixed(bytes < 102_400 ? 1 : 0)} KiB`;
}

export function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return value !== undefined && value.trim() !== "" && Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

// ---- Plain HTTP ----------------------------------------------------------------------------------

export interface Read {
  method: "GET" | "POST";
  path: string;
  body?: unknown;
}

// The reads compared directly and through the gateway, as one user: every GET a UI makes to learn
// about the node and itself, the health endpoints outside /v2, and a page of active contracts at a
// fixed offset, so both sides answer from the same state.
export function parityReads(user: string, acsPage: unknown): Read[] {
  const id = encodeURIComponent(user);
  return [
    { method: "GET", path: "/v2/version" },
    { method: "GET", path: "/v2/state/connected-synchronizers" },
    { method: "GET", path: "/v2/state/latest-pruned-offsets" },
    { method: "GET", path: "/v2/parties/participant-id" },
    { method: "GET", path: "/v2/authenticated-user" },
    { method: "GET", path: `/v2/users/${id}` },
    { method: "GET", path: `/v2/users/${id}/rights` },
    { method: "GET", path: "/v2/packages" },
    { method: "GET", path: "/livez" },
    { method: "GET", path: "/readyz" },
    { method: "POST", path: "/v2/state/active-contracts-page", body: acsPage },
  ];
}

export interface ParityResult {
  method: string;
  path: string;
  direct: { status: number; bytes: number; ms: number };
  gateway: { status: number; bytes: number; ms: number };
  differences: string[];
}

export function parityAnswer(results: readonly ParityResult[], ledgerEnd: { before: number; through: number; after: number }): string {
  const same = results.filter((result) => result.differences.length === 0);
  const differing = results.filter((result) => result.differences.length > 0);
  const endInOrder = ledgerEnd.before <= ledgerEnd.through && ledgerEnd.through <= ledgerEnd.after;
  const overhead = results.reduce((sum, result) => sum + (result.gateway.ms - result.direct.ms), 0) / Math.max(1, results.length);
  const parts = [
    `${same.length} of ${results.length} reads gave the same status, content type, and body through the gateway as directly` +
      (differing.length === 0 ? "" : `; ${differing.map((result) => `${result.method} ${result.path}: ${result.differences.join(", ")}`).join("; ")}`) +
      ".",
    `The ledger end read through the gateway (${ledgerEnd.through}) ${endInOrder ? "lay between" : "did not lie between"} two direct reads (${ledgerEnd.before} and ${ledgerEnd.after}).`,
    `The gateway added ${Math.round(overhead)} ms per call on average.`,
  ];
  parts.push(
    differing.length === 0 && endInOrder
      ? "So the gateway passes a UI's plain HTTP calls through unchanged."
      : "So the gateway changes some answers, and each difference above needs a fix in features/apps/server/gateway.ts or a note in the gateway's docs.",
  );
  return parts.join(" ");
}

// ---- Active contracts ----------------------------------------------------------------------------

// One answer of POST /v2/state/active-contracts-page: the contract ids on it and the next page's
// token, or what it holds instead.
export function acsPageOf(body: string): { ids: string[]; next: string | null } | { problem: string } {
  const parsed = jsonOf(body);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return { problem: `not a page: ${body.slice(0, 200)}` };
  const page = parsed as { activeContracts?: unknown; nextPageToken?: unknown };
  if (!Array.isArray(page.activeContracts)) {
    const item = classifyItem(body);
    return { problem: item.kind === "error" ? `${item.error.code}: ${item.error.cause}` : `no activeContracts in ${body.slice(0, 200)}` };
  }
  const ids: string[] = [];
  for (const entry of page.activeContracts) {
    const item = classifyItem(JSON.stringify(entry));
    if (item.kind === "contract" && item.contractId !== null) ids.push(item.contractId);
  }
  return { ids, next: typeof page.nextPageToken === "string" && page.nextPageToken !== "" ? page.nextPageToken : null };
}

// How two sets of contract ids compare.
export function compareIds(left: Iterable<string>, right: Iterable<string>): { same: boolean; onlyLeft: number; onlyRight: number } {
  const a = new Set(left);
  const b = new Set(right);
  const onlyLeft = [...a].filter((id) => !b.has(id)).length;
  const onlyRight = [...b].filter((id) => !a.has(id)).length;
  return { same: onlyLeft === 0 && onlyRight === 0, onlyLeft, onlyRight };
}

// ---- Streams -------------------------------------------------------------------------------------

// What one WebSocket did, from what was observed of it.
export interface StreamObservation {
  // Which stream and how it was opened, such as "updates via gateway".
  label: string;
  openedAt: number;
  messages: readonly WsMessage[];
  pings: readonly number[];
  closed: WsClosed | null;
}

export interface StreamReport {
  label: string;
  messages: number;
  kinds: Record<string, number>;
  pings: number;
  // Seconds from opening to the last message, or null without one.
  lastMessageAfterS: number | null;
  // Null while open.
  closedAfterS: number | null;
  closedBy: WsClosed["by"] | null;
  closeCode: number | null;
  closeReason: string;
  clean: boolean | null;
  // Seconds between the last message (or the opening) and the close.
  quietBeforeCloseS: number | null;
}

export function streamReport(observation: StreamObservation): StreamReport {
  const items = observation.messages.map((message) => classifyItem(message.text));
  const last = observation.messages.at(-1)?.at ?? null;
  const closed = observation.closed;
  const round = (ms: number): number => Math.round(ms / 100) / 10;
  return {
    label: observation.label,
    messages: observation.messages.length,
    kinds: countKinds(items),
    pings: observation.pings.length,
    lastMessageAfterS: last === null ? null : round(last - observation.openedAt),
    closedAfterS: closed === null ? null : round(closed.at - observation.openedAt),
    closedBy: closed?.by ?? null,
    closeCode: closed?.code ?? null,
    closeReason: closed?.reason ?? "",
    clean: closed?.clean ?? null,
    quietBeforeCloseS: closed === null ? null : round(closed.at - (last ?? observation.openedAt)),
  };
}

export function describeClose(report: StreamReport): string {
  if (report.closedAfterS === null) return "stayed open";
  const code =
    report.closeCode === null ? "without a close code" : `with code ${report.closeCode}${report.closeReason === "" ? "" : ` ("${report.closeReason}")`}`;
  const who = report.closedBy === "network" ? "the connection ended without a close frame" : `the ${report.closedBy} closed it ${code}`;
  return `${who} after ${report.closedAfterS} s, ${report.quietBeforeCloseS} s after its last message${report.clean === false ? ", not cleanly" : ""}`;
}

// The idle question: what each stream did while nothing was submitted.
export function idleAnswer(reports: readonly StreamReport[], idleMs: number): string {
  const open = reports.filter((report) => report.closedAfterS === null);
  const closed = reports.filter((report) => report.closedAfterS !== null);
  const parts = [`Of ${reports.length} WebSockets kept idle for ${seconds(idleMs)}, ${open.length} stayed open.`];
  for (const report of closed) parts.push(`${report.label}: ${describeClose(report)}.`);
  const checkpoints = reports.reduce((sum, report) => sum + (report.kinds["checkpoint"] ?? 0), 0);
  const pings = reports.reduce((sum, report) => sum + report.pings, 0);
  parts.push(`Over the whole run they received ${checkpoints} offset checkpoints and ${pings} pings.`);
  const viaGateway = (label: string): boolean => label.includes("gateway");
  const closedDirect = closed.filter((report) => !viaGateway(report.label)).length;
  const closedGateway = closed.filter((report) => viaGateway(report.label)).length;
  // A WebSocket that carried nothing at all, such as one that never sent its request, against one that
  // received items or checkpoints.
  const silentClosed = closed.filter((report) => report.messages === 0);
  const liveOpen = open.filter((report) => report.messages > 0);
  if (closed.length === 0) parts.push("So an idle stream outlives this period both directly and through the gateway, and a UI need not reconnect within it.");
  else if (closedGateway > 0 && closedDirect === 0)
    parts.push("So the gateway ends idle streams the node keeps open, and features/apps/server/gateway.ts must keep upgraded sockets open.");
  else if (silentClosed.length === closed.length && liveOpen.length > 0) {
    const quiet = silentClosed.map((report) => report.quietBeforeCloseS ?? 0);
    parts.push(
      `So the node closes a WebSocket that carries nothing for about ${Math.round(Math.min(...quiet))} s, directly and through the gateway alike, while a live stream's messages and checkpoints keep it open: a UI's stream stays open once it has asked for something, and a UI must still reconnect from its last offset after any close.`,
    );
  } else
    parts.push(
      "So the node ends a stream that stays quiet that long, directly and through the gateway alike: a UI must reconnect from its last offset, and sandtable.js should offer that.",
    );
  return parts.join(" ");
}

export function closeAnswer(results: readonly { label: string; closed: WsClosed | null; ms: number | null }[]): string {
  const clean = results.filter((result) => result.closed?.clean === true && result.closed.by === "client");
  const parts = [`${clean.length} of ${results.length} WebSockets closed from the client side completed the closing handshake.`];
  for (const result of results) {
    if (result.closed?.clean === true && result.closed.by === "client") continue;
    parts.push(
      result.closed === null
        ? `${result.label}: was not open any more.`
        : `${result.label}: ${result.closed.by === "client" ? "no close frame came back" : `closed by the ${result.closed.by}`}, code ${String(result.closed.code)}.`,
    );
  }
  const answers = results.flatMap((result) => (result.closed?.code === null || result.closed === null ? [] : [result.closed.code]));
  if (answers.length > 0) parts.push(`The node answered with code${new Set(answers).size > 1 ? "s" : ""} ${[...new Set(answers)].join(", ")}.`);
  parts.push(
    clean.length === results.length
      ? "So a page that closes its stream ends it cleanly through the gateway, and the node sees the close."
      : "So closing through the gateway loses the closing handshake in the cases above: features/apps/server/gateway.ts must pass the close frames through before it ends the sockets.",
  );
  return parts.join(" ");
}

// Whether one WebSocket got the item a submission made after it opened.
export interface Delivery {
  label: string;
  via: "direct" | "gateway";
  opened: boolean;
  // Why it did not open.
  error: string | null;
  protocol: string | null;
  // From the submission to the item's arrival. Null when it did not arrive.
  afterMs: number | null;
}

function describeDelivery(delivery: Delivery, waitedMs: number): string {
  if (!delivery.opened) return `${delivery.label} did not open (${delivery.error ?? "no reason given"})`;
  if (delivery.afterMs === null) return `${delivery.label} opened but got nothing within ${seconds(waitedMs)}`;
  return `${delivery.label} got it ${seconds(delivery.afterMs)} after the submission`;
}

export function deliveryAnswer(stream: string, what: string, deliveries: readonly Delivery[], waitedMs: number): string {
  const throughGateway = deliveries.filter((delivery) => delivery.via === "gateway");
  const gatewayGot = throughGateway.filter((delivery) => delivery.afterMs !== null);
  const directGot = deliveries.filter((delivery) => delivery.via === "direct" && delivery.afterMs !== null);
  const parts = [`${what}: ${deliveries.map((delivery) => describeDelivery(delivery, waitedMs)).join("; ")}.`];
  if (throughGateway.length > 0 && gatewayGot.length === throughGateway.length)
    parts.push(`So the gateway carries the ${stream} stream: it opens and delivers what happens after it opened.`);
  else if (directGot.length > 0)
    parts.push(
      `So the gateway did not carry the ${stream} stream in the cases above while the node did directly: features/apps/server/gateway.ts needs a fix before a UI relies on it.`,
    );
  else
    parts.push(`So the ${stream} stream delivered nothing directly either: the request differs from what the node expects, and the evidence has its messages.`);
  return parts.join(" ");
}

// What the subprotocol a page offers changes: the node names daml.ws.auth in every handshake answer
// (Endpoints.scala), and a browser fails a handshake whose answer names a subprotocol it did not offer.
export function subprotocolNote(cases: {
  gatewayNone: Delivery | undefined;
  gatewayAuth: Delivery | undefined;
  directTokenOnly: Delivery | undefined;
}): string {
  const parts: string[] = [];
  if (cases.gatewayNone !== undefined)
    parts.push(
      cases.gatewayNone.opened
        ? "A page that offers no subprotocol opens through the gateway, which leaves the node's daml.ws.auth out of the answer."
        : `A page that offers no subprotocol does not open through the gateway (${cases.gatewayNone.error ?? "no reason given"}).`,
    );
  if (cases.gatewayAuth !== undefined)
    parts.push(
      cases.gatewayAuth.opened ? "A page that offers daml.ws.auth opens through it as well." : "A page that offers daml.ws.auth does not open through it.",
    );
  if (cases.directTokenOnly !== undefined)
    parts.push(
      cases.directTokenOnly.opened
        ? "Directly, a page offering only jwt.token.<token> opened, so the node does not always name daml.ws.auth."
        : `Directly, a page offering only jwt.token.<token> fails (${cases.directTokenOnly.error ?? "no reason given"}): the node answers daml.ws.auth, which the page did not offer.`,
    );
  return parts.join(" ");
}

// The first item of a stream that a predicate accepts, and when it arrived.
export function firstItem(messages: readonly WsMessage[], match: (item: StreamItem) => boolean): { item: StreamItem; at: number } | null {
  for (const message of messages) {
    const item = classifyItem(message.text);
    if (match(item)) return { item, at: message.at };
  }
  return null;
}

export function isCompletionOf(commandId: string): (item: StreamItem) => boolean {
  return (item) => item.kind === "completion" && item.completion.commandId === commandId;
}

export function isTransaction(updateId: string): (item: StreamItem) => boolean {
  return (item) => item.kind === "transaction" && item.updateId === updateId;
}

export function completionOf(item: StreamItem | undefined): CompletionItem | null {
  return item?.kind === "completion" ? item.completion : null;
}

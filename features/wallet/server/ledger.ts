// The wallet's two calls to a unit's JSON Ledger API, made with a token for the account's user:
//
// - Submitting a dApp's commands: POST /v2/commands/submit-and-wait with JsCommands, whose answer is
//   SubmitAndWaitResponse { updateId, completionOffset } (the JSON Ledger API's OpenAPI document,
//   version 3.7.5, on docs.canton.network). That is exactly CIP-103's TxChangedExecutedPayload.
// - `ledgerApi`: one JSON Ledger API request, passed on as the dApp wrote it, as the app gateway passes
//   an app's calls on (features/apps). Reads only, by READ_ROUTES below.
//
// Like the app gateway, the wallet is a pass-through for a format the standard fixes: CIP-103 defines
// prepareExecute's commands and ledgerApi's requests as the JSON Ledger API's own, so they are not
// translated into Sandtable's domain model (whose Submission has no disclosed contracts, no
// create-and-exercise, and no exercise-by-key).
//
// A failure is a LedgerError: "unreachable" when no answer came, "refused" when the node answered
// with an error, with its JsCantonError `code` and `cause` when it sent one. The token is only ever
// in the Authorization header.

import { RPC_CODES, RpcError } from "./errors.ts";

export class LedgerError extends Error {
  readonly kind: "unreachable" | "refused";
  readonly status: number | null;
  readonly nodeCode: string | null;
  constructor(kind: "unreachable" | "refused", message: string, status: number | null = null, nodeCode: string | null = null) {
    super(message);
    this.name = "LedgerError";
    this.kind = kind;
    this.status = status;
    this.nodeCode = nodeCode;
  }
}

export interface LedgerClient {
  submitAndWait(base: string, token: string, body: Record<string, unknown>, signal: AbortSignal): Promise<{ updateId: string; completionOffset: number }>;
  call(base: string, token: string, request: { method: string; path: string; query: URLSearchParams; body: unknown }, signal: AbortSignal): Promise<unknown>;
}

// The most of a node's answer the wallet reads.
const ANSWER_LIMIT = 16 * 1024 * 1024;
const SUBMIT_TIMEOUT_MS = 120_000;
const CALL_TIMEOUT_MS = 30_000;

function object(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

// What a refusal says: JsCantonError's code and cause, or the node's plain text.
function refusal(status: number, text: string): LedgerError {
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Plain text, such as "Invalid value for: body".
  }
  const error = object(parsed);
  const code = typeof error?.["code"] === "string" ? error["code"] : null;
  const cause = typeof error?.["cause"] === "string" ? error["cause"] : null;
  if (code !== null) return new LedgerError("refused", cause === null ? code : `${code}: ${cause}`, status, code);
  const plain = text.trim().slice(0, 500);
  return new LedgerError("refused", plain === "" ? `HTTP ${status}` : `HTTP ${status}: ${plain}`, status, null);
}

async function send(
  base: string,
  token: string,
  request: { method: string; path: string; query?: URLSearchParams; body?: unknown },
  signal: AbortSignal,
  timeoutMs: number,
): Promise<unknown> {
  const url = new URL(`${base.replace(/\/$/, "")}${request.path}`);
  if (request.query !== undefined) url.search = request.query.toString();
  let response: Response;
  try {
    response = await fetch(url, {
      method: request.method.toUpperCase(),
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        ...(request.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    });
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    const cause = (error as { cause?: { code?: string } } | undefined)?.cause?.code;
    const why =
      cause === "ECONNREFUSED"
        ? "nothing listens there"
        : error instanceof Error && error.name === "TimeoutError"
          ? "it did not answer in time"
          : String(error);
    throw new LedgerError("unreachable", `the JSON Ledger API at ${url.origin} does not answer: ${why}`);
  }
  const length = Number(response.headers.get("content-length") ?? "0");
  if (length > ANSWER_LIMIT) throw new LedgerError("refused", `the node's answer is ${length} bytes, more than the wallet passes on`, response.status);
  const text = await response.text();
  if (!response.ok) throw refusal(response.status, text);
  if (text.trim() === "") return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new LedgerError("refused", `the node answered ${response.headers.get("content-type") ?? "something"} that is not JSON`, response.status);
  }
}

export const fetchLedger: LedgerClient = {
  async submitAndWait(base, token, body, signal) {
    const answer = object(await send(base, token, { method: "post", path: "/v2/commands/submit-and-wait", body }, signal, SUBMIT_TIMEOUT_MS));
    const updateId = answer?.["updateId"];
    const completionOffset = answer?.["completionOffset"];
    if (typeof updateId !== "string" || typeof completionOffset !== "number")
      throw new LedgerError("refused", "the node's answer to submit-and-wait has no updateId and completionOffset");
    return { updateId, completionOffset };
  },
  call(base, token, request, signal) {
    return send(base, token, request, signal, CALL_TIMEOUT_MS);
  },
};

// ---------------------------------------------------------------------------------------------
// ledgerApi: reads only

// CIP-103: "The requests are authenticated to read as the party associated with the account." Every
// GET under /v2/ reads. These POST operations read too (the OpenAPI document above, version 3.7.5).
// Everything else changes the ledger or the participant, and is refused: commands go through
// prepareExecute, which the person approves.
export const READ_POSTS: ReadonlySet<string> = new Set([
  "/v2/commands/completions",
  "/v2/commands/command-completions",
  "/v2/commands/completion-by-hash",
  "/v2/contracts/contract-by-id",
  "/v2/events/events-by-contract-id",
  // Prepares a transaction for external signing and changes nothing: what it returns can only be
  // executed with /v2/interactive-submission/execute, which is refused.
  "/v2/interactive-submission/prepare",
  "/v2/interactive-submission/preferred-packages",
  "/v2/package-vetting/list",
  "/v2/state/active-contracts",
  "/v2/state/active-contracts-page",
  "/v2/updates",
  "/v2/updates/get-updates-page",
  "/v2/updates/update-by-hash",
  "/v2/updates/update-by-id",
  "/v2/updates/update-by-offset",
]);

// The request a ledgerApi call makes, or why it is refused. `{name}` in the resource is filled from
// `path`, each value percent-encoded.
export function ledgerRequest(params: {
  requestMethod: string;
  resource: string;
  path?: Record<string, unknown> | undefined;
  query?: Record<string, unknown> | undefined;
  body?: unknown;
}): { method: string; path: string; query: URLSearchParams; body: unknown } {
  const missing: string[] = [];
  const path = params.resource.replace(/\{([^{}]+)\}/g, (_, name: string) => {
    const value = params.path?.[name];
    if (value === undefined || value === null) {
      missing.push(name);
      return "";
    }
    return encodeURIComponent(String(value));
  });
  if (missing.length > 0)
    throw new RpcError(RPC_CODES.invalidParams, `ledgerApi: the resource names ${missing.map((name) => `{${name}}`).join(", ")}, which path does not give`);
  if (!path.startsWith("/v2/") || /[?#\\]/.test(path) || path.split("/").some((part) => part === ".." || part === "."))
    throw new RpcError(
      RPC_CODES.invalidParams,
      `ledgerApi: ${params.resource} is not a JSON Ledger API path such as /v2/state/ledger-end. Put query parameters in query`,
    );
  const method = params.requestMethod.toLowerCase();
  const reads = method === "get" || (method === "post" && READ_POSTS.has(path));
  if (!reads)
    throw new RpcError(
      RPC_CODES.unauthorized,
      `ledgerApi reads only: ${method.toUpperCase()} ${path} is refused. Submit commands with prepareExecute, which you approve in Sandtable's Wallet screen`,
    );
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(params.query ?? {})) {
    if (value === undefined || value === null) continue;
    for (const item of Array.isArray(value) ? value : [value]) query.append(name, typeof item === "string" ? item : JSON.stringify(item));
  }
  return { method, path, query, body: method === "get" ? undefined : (params.body ?? {}) };
}

// The JSON-RPC error a failed ledgerApi call answers with: the node's status read as CIP-103's codes,
// with the node's error in `data`.
export function ledgerApiError(error: LedgerError): RpcError {
  const data = { status: error.status, code: error.nodeCode };
  if (error.kind === "unreachable") return new RpcError(RPC_CODES.resourceUnavailable, error.message, data);
  const status = error.status ?? 500;
  if (status === 401 || status === 403) return new RpcError(RPC_CODES.unauthorized, error.message, data);
  if (status === 404) return new RpcError(RPC_CODES.resourceNotFound, error.message, data);
  if (status === 400) return new RpcError(RPC_CODES.invalidParams, error.message, data);
  if (status === 413 || status === 429) return new RpcError(RPC_CODES.limitExceeded, error.message, data);
  if (status >= 502 && status <= 504) return new RpcError(RPC_CODES.resourceUnavailable, error.message, data);
  return new RpcError(RPC_CODES.internal, error.message, data);
}

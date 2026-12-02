// JSON-RPC 2.0 for the dApp API (https://www.jsonrpc.org/specification): one request object or a batch
// of them in a POST body, a response object for each request that has an id, and the error codes
// CIP-103 adopts (errors.ts). The methods are the asynchronous dApp API's
// (openrpc-dapp-remote-api.json at canton-network/wallet 69b01e5): status, connect, disconnect,
// isConnected, getActiveNetwork, listAccounts, getPrimaryAccount, prepareExecute, signMessage, and
// ledgerApi. Its other entries (connected, onStatusChanged, accountsChanged, txChanged,
// messageSignature) are events, delivered on the event stream.

import { EVENTS_PATH } from "../shared/protocol.ts";
import { LedgerApiSchema, PrepareExecuteSchema, SignMessageSchema, parseParams } from "./cip103.ts";
import { RPC_CODES, RpcError, type RpcErrorObject } from "./errors.ts";
import type { Caller, WalletService } from "./wallet.ts";

type Id = string | number | null;

export type RpcResponse = { jsonrpc: "2.0"; id: Id; result: unknown } | { jsonrpc: "2.0"; id: Id; error: RpcErrorObject };

// At most this many requests in one batch.
export const BATCH_LIMIT = 20;

const EVENTS = new Set(["connected", "onStatusChanged", "statusChanged", "accountsChanged", "txChanged", "messageSignature"]);

export interface RpcContext {
  wallet: WalletService;
  caller: Caller;
  signal: AbortSignal;
  log(message: string): void;
}

function failure(id: Id, error: RpcError): RpcResponse {
  return { jsonrpc: "2.0", id, error: error.toJSON() };
}

async function dispatch(method: string, params: unknown, ctx: RpcContext): Promise<unknown> {
  const { wallet, caller } = ctx;
  switch (method) {
    case "status":
      return wallet.status(caller);
    case "connect":
      return wallet.connect(caller);
    case "disconnect":
      return wallet.disconnect(caller);
    case "isConnected":
      return wallet.isConnected(caller);
    case "getActiveNetwork":
      return wallet.activeNetwork(caller);
    case "listAccounts":
      return wallet.listAccounts(caller);
    case "getPrimaryAccount":
      return wallet.primaryAccount(caller);
    case "prepareExecute":
      return wallet.prepareExecute(caller, parseParams(PrepareExecuteSchema, params, method));
    case "ledgerApi":
      return wallet.ledgerApi(caller, parseParams(LedgerApiSchema, params, method), ctx.signal);
    case "signMessage":
      parseParams(SignMessageSchema, params, method);
      throw new RpcError(
        RPC_CODES.unsupportedMethod,
        "Sandtable's wallet cannot sign messages: its accounts are parties hosted on the local network's participants, which hold no signing key a message could be signed with",
      );
    case "prepareExecuteAndWait":
      throw new RpcError(
        RPC_CODES.unsupportedMethod,
        `prepareExecuteAndWait is the synchronous dApp API's. This remote wallet takes prepareExecute and reports the outcome as txChanged on ${EVENTS_PATH}; the dApp SDK does that for you`,
      );
    default:
      if (EVENTS.has(method))
        throw new RpcError(RPC_CODES.methodNotFound, `${method} is an event, not a method: it arrives on the event stream at ${EVENTS_PATH}`);
      throw new RpcError(RPC_CODES.methodNotFound, `Method not found: ${method}`);
  }
}

function idOf(value: unknown): Id | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) return value;
  return null;
}

// One request object. Undefined for a notification, which has no id and gets no response.
async function one(request: unknown, ctx: RpcContext): Promise<RpcResponse | undefined> {
  if (typeof request !== "object" || request === null || Array.isArray(request))
    return failure(null, new RpcError(RPC_CODES.invalidRequest, "Invalid request: a request is a JSON object"));
  const fields = request as Record<string, unknown>;
  const id = idOf(fields["id"]);
  const reply = id === undefined ? null : id;
  if (fields["jsonrpc"] !== "2.0") return failure(reply, new RpcError(RPC_CODES.invalidRequest, 'Invalid request: jsonrpc must be "2.0"'));
  if (typeof fields["method"] !== "string" || fields["method"] === "")
    return failure(reply, new RpcError(RPC_CODES.invalidRequest, "Invalid request: method must be a string"));
  if (fields["id"] !== undefined && id === null && fields["id"] !== null)
    return failure(null, new RpcError(RPC_CODES.invalidRequest, "Invalid request: id must be a string, a number, or null"));
  const params = fields["params"];
  if (params !== undefined && (typeof params !== "object" || params === null))
    return failure(reply, new RpcError(RPC_CODES.invalidRequest, "Invalid request: params must be an array or an object"));
  let response: RpcResponse;
  try {
    response = { jsonrpc: "2.0", id: reply, result: (await dispatch(fields["method"], params, ctx)) ?? null };
  } catch (error) {
    if (error instanceof RpcError) response = failure(reply, error);
    else {
      ctx.log(`wallet: ${fields["method"]} failed: ${error instanceof Error ? error.message : String(error)}`);
      response = failure(reply, new RpcError(RPC_CODES.internal, `Internal error: ${error instanceof Error ? error.message : String(error)}`));
    }
  }
  return id === undefined ? undefined : response;
}

// Answers a POST body: a response, a batch of responses, or null when every request was a
// notification.
export async function handleRpc(text: string, ctx: RpcContext): Promise<RpcResponse | RpcResponse[] | null> {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return failure(null, new RpcError(RPC_CODES.parseError, "Parse error: the body is not JSON"));
  }
  if (!Array.isArray(body)) return (await one(body, ctx)) ?? null;
  if (body.length === 0) return failure(null, new RpcError(RPC_CODES.invalidRequest, "Invalid request: an empty batch"));
  if (body.length > BATCH_LIMIT) return failure(null, new RpcError(RPC_CODES.limitExceeded, `A batch holds at most ${BATCH_LIMIT} requests`));
  const responses: RpcResponse[] = [];
  // In order, one at a time, so a batch's effects happen in the order it lists them.
  for (const request of body) {
    const response = await one(request, ctx);
    if (response !== undefined) responses.push(response);
  }
  return responses.length === 0 ? null : responses;
}

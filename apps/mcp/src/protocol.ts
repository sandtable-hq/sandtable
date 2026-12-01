// The Model Context Protocol, the part a tools-only server needs, written by hand: JSON-RPC 2.0
// messages, one per line on stdio. It serves both eras of the protocol (spec 2026-07-28, "Dual-era
// servers"): a client that opens with `initialize` gets the handshake of 2025-11-25 and earlier,
// and a request that names its version in `_meta` is answered statelessly, as 2026-07-28 asks.

export const MODERN_VERSIONS = ["2026-07-28"] as const;
// Newest first: an `initialize` asking for a version not listed gets the first.
export const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const VERSION_META = "io.modelcontextprotocol/protocolVersion";
export const SERVER_INFO_META = "io.modelcontextprotocol/serverInfo";

export const ERROR = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  unsupportedVersion: -32022,
} as const;

export type JsonRpcId = string | number;

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: JsonRpcId | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface ToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface ToolDescription {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: ToolAnnotations;
}

export interface ToolResult {
  content: { type: "text"; text: string }[];
  isError?: boolean;
}

// Thrown by `call` for a request the protocol rejects, such as an unknown tool. A tool that runs
// and fails answers a ToolResult with isError instead, so the model can read why and try again.
export class ProtocolError extends Error {
  readonly code: number;
  readonly data: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "ProtocolError";
    this.code = code;
    this.data = data;
  }
}

export interface ServerInfo {
  name: string;
  title: string;
  version: string;
}

export interface ToolServer {
  info: ServerInfo;
  instructions(): Promise<string>;
  list(): Promise<ToolDescription[]>;
  call(name: string, args: Record<string, unknown>): Promise<ToolResult>;
}

// How long a modern client may keep a tools list or a discovery result. The list depends on the
// agent's access, so caches are private to it.
export const LIST_TTL_MS = 60_000;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function failure(id: JsonRpcId | null, code: number, message: string, data?: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: data === undefined ? { code, message } : { code, message, data } };
}

// Answers one JSON-RPC message, or a batch of them. Null when nothing is owed: notifications, and
// responses the client sends.
export async function handleMessage(server: ToolServer, message: unknown): Promise<JsonRpcResponse | JsonRpcResponse[] | null> {
  if (Array.isArray(message)) {
    if (message.length === 0) return failure(null, ERROR.invalidRequest, "An empty batch");
    const answers = (await Promise.all(message.map((item) => handleOne(server, item)))).filter((answer) => answer !== null);
    return answers.length === 0 ? null : answers;
  }
  return handleOne(server, message);
}

async function handleOne(server: ToolServer, message: unknown): Promise<JsonRpcResponse | null> {
  if (!isObject(message) || message["jsonrpc"] !== "2.0") return failure(null, ERROR.invalidRequest, "Not a JSON-RPC 2.0 message");
  const id = message["id"];
  const hasId = typeof id === "string" || typeof id === "number";
  const method = message["method"];
  if (typeof method !== "string") {
    // A response to a request of ours: this server sends none, so there is nothing to answer.
    if ("result" in message || "error" in message) return null;
    return failure(hasId ? id : null, ERROR.invalidRequest, "No method");
  }
  // A notification, such as notifications/initialized or notifications/cancelled.
  if (!hasId) return null;
  const params = isObject(message["params"]) ? message["params"] : {};
  try {
    return { jsonrpc: "2.0", id, result: await dispatch(server, method, params) };
  } catch (error) {
    if (error instanceof ProtocolError) return failure(id, error.code, error.message, error.data);
    return failure(id, ERROR.internal, error instanceof Error ? error.message : String(error));
  }
}

// The version a modern request names, or null for a legacy one.
function modernVersion(params: Record<string, unknown>): string | null {
  const meta = params["_meta"];
  if (!isObject(meta)) return null;
  const version = meta[VERSION_META];
  return typeof version === "string" ? version : null;
}

async function dispatch(server: ToolServer, method: string, params: Record<string, unknown>): Promise<unknown> {
  if (method === "initialize") {
    const requested = params["protocolVersion"];
    const version = LEGACY_VERSIONS.find((candidate) => candidate === requested) ?? LEGACY_VERSIONS[0];
    return {
      protocolVersion: version,
      capabilities: { tools: { listChanged: false } },
      serverInfo: server.info,
      instructions: await server.instructions(),
    };
  }
  if (method === "ping") return {};

  const version = modernVersion(params);
  const modern = version !== null || method === "server/discover";
  if (version !== null && !MODERN_VERSIONS.some((candidate) => candidate === version)) {
    throw new ProtocolError(ERROR.unsupportedVersion, `Unsupported protocol version ${version}`, {
      supported: [...MODERN_VERSIONS, ...LEGACY_VERSIONS],
      requested: version,
    });
  }
  const complete = modern ? { resultType: "complete" } : {};
  switch (method) {
    case "server/discover":
      return {
        ...complete,
        supportedVersions: [...MODERN_VERSIONS],
        capabilities: { tools: {} },
        instructions: await server.instructions(),
        ttlMs: LIST_TTL_MS,
        cacheScope: "private",
        _meta: { [SERVER_INFO_META]: server.info },
      };
    case "tools/list":
      return { ...complete, tools: await server.list(), ...(modern ? { ttlMs: LIST_TTL_MS, cacheScope: "private" } : {}) };
    case "tools/call": {
      const name = params["name"];
      if (typeof name !== "string") throw new ProtocolError(ERROR.invalidParams, "tools/call needs the tool's name");
      const args = params["arguments"] ?? {};
      if (!isObject(args)) throw new ProtocolError(ERROR.invalidParams, "The tool's arguments must be an object");
      return { ...complete, ...(await server.call(name, args)) };
    }
    default:
      throw new ProtocolError(ERROR.methodNotFound, `Method not found: ${method}. This server offers tools only`);
  }
}

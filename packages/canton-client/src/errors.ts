// Turns an HTTP answer that is not a success into a NodeError with one of the model's reasons, and
// keeps the upstream error code. The same rules apply to the JSON Ledger API and to the Splice APIs.
//
// The JSON Ledger API answers errors with a JsCantonError body: { code, cause, context, grpcCodeValue,
// errorCategory, ... }. It maps gRPC codes to HTTP statuses: INVALID_ARGUMENT, FAILED_PRECONDITION,
// and OUT_OF_RANGE to 400, UNAUTHENTICATED to 401, PERMISSION_DENIED to 403, NOT_FOUND to 404, ABORTED
// and ALREADY_EXISTS to 409, UNAVAILABLE to 503 (the "Errors" section of the JSON Ledger API reference
// on docs.canton.network). A body it cannot decode is answered with 400 and plain text.
//
// The Splice APIs answer errors with { "error": "<message>" } (ErrorResponse in their OpenAPI
// documents), which has no code.

import { NodeError } from "@sandtable/model";
import type { HttpResponse } from "./transport.ts";

// gRPC status codes, as JsCantonError.grpcCodeValue carries them.
const GRPC = { NOT_FOUND: 5, ALREADY_EXISTS: 6, PERMISSION_DENIED: 7, ABORTED: 10, UNAVAILABLE: 14, UNAUTHENTICATED: 16 } as const;

// What an error answer said, before it is classified.
export interface Failure {
  status: number;
  // The upstream error code, such as UPDATE_NOT_FOUND. Null when the body carried none.
  code: string | null;
  grpcCode: number | null;
  // The upstream message, or the start of the body when it could not be decoded.
  cause: string;
  // JsCantonError.context: strings such as completion_offset for DUPLICATE_COMMAND.
  context: Readonly<Record<string, string>>;
  // True when the body was an error object the API documents.
  parsed: boolean;
  what: string;
}

export function readFailure(response: HttpResponse): Failure {
  const base = { status: response.status, what: response.what };
  const json = tryJson(response.text);
  if (json !== null && typeof json === "object" && !Array.isArray(json)) {
    const body = json as Record<string, unknown>;
    if (typeof body.code === "string" && typeof body.cause === "string") {
      return {
        ...base,
        code: body.code,
        grpcCode: typeof body.grpcCodeValue === "number" ? body.grpcCodeValue : null,
        cause: body.cause,
        context: stringMap(body.context),
        parsed: true,
      };
    }
    if (typeof body.error === "string") return { ...base, code: null, grpcCode: null, cause: body.error, context: {}, parsed: true };
  }
  return { ...base, code: null, grpcCode: null, cause: response.text.trim().slice(0, 300), context: {}, parsed: false };
}

export type Reason = NodeError["reason"];

// The order matters: an authorization failure is reported as such whatever else the body says.
export function reasonOf(failure: Failure): Reason {
  const { status, code, grpcCode } = failure;
  if (status === 401 || status === 403 || grpcCode === GRPC.UNAUTHENTICATED || grpcCode === GRPC.PERMISSION_DENIED) return "unauthorized";
  if (status === 404 || grpcCode === GRPC.NOT_FOUND || code?.endsWith("_NOT_FOUND")) return "not-found";
  if (status === 409 || grpcCode === GRPC.ALREADY_EXISTS || grpcCode === GRPC.ABORTED || code?.endsWith("_ALREADY_EXISTS") || code === "DUPLICATE_COMMAND") {
    return "conflict";
  }
  // The node, or something in front of it, cannot serve the request now.
  if (status === 502 || status === 503 || status === 504 || grpcCode === GRPC.UNAVAILABLE) return "unreachable";
  // The node understood the request and refused it.
  if (status >= 400 && status < 500 && failure.parsed) return "rejected";
  return "protocol";
}

export function errorOf(failure: Failure, reason: Reason = reasonOf(failure)): NodeError {
  const code = failure.code === null ? "" : ` ${failure.code}`;
  const cause = failure.cause.length > 0 ? `: ${failure.cause}` : "";
  return new NodeError(reason, `${failure.what} answered ${failure.status}${code}${cause}`, failure.code);
}

// A success status whose body is not what the API documents.
export function protocolError(what: string, problem: string): NodeError {
  return new NodeError("protocol", `${what}: ${problem}`);
}

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function stringMap(value: unknown): Record<string, string> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) if (typeof entry === "string") out[key] = entry;
  return out;
}

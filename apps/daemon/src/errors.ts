// The control API's error body and status codes (model api.ts). Every failed request answers
// `{ error: { code, message, details? } }`.

import { API_ERROR_CODES, API_ERROR_STATUS, NodeError, RouteError, type ApiErrorBody, type ApiErrorCode } from "@sandtable/model";

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly details: unknown;
  constructor(code: ApiErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.details = details;
  }
}

function isCode(value: unknown): value is ApiErrorCode {
  return typeof value === "string" && (API_ERROR_CODES as readonly string[]).includes(value);
}

// Errors that carry an API code: the services' ServiceError, the model's RouteError that feature
// handlers throw, and the daemon's own ApiError. Recognised by name and code, so each package keeps
// its own class.
const CODED = new Set(["ServiceError", "RouteError", "ApiError"]);

export function errorResponse(error: unknown): { status: number; body: ApiErrorBody } {
  const coded = error as { code?: unknown; details?: unknown };
  if ((error instanceof RouteError || (error instanceof Error && CODED.has(error.name))) && isCode(coded.code)) {
    const code = coded.code;
    const details = coded.details;
    return { status: API_ERROR_STATUS[code], body: { error: { code, message: error.message, ...(details !== undefined ? { details } : {}) } } };
  }
  if (error instanceof NodeError) {
    // A node that cannot be reached, a thing it does not have, or a refusal of any other kind.
    const code: ApiErrorCode = error.reason === "unreachable" ? "node-unreachable" : error.reason === "not-found" ? "not-found" : "node-refused";
    return { status: API_ERROR_STATUS[code], body: { error: { code, message: error.message, details: { reason: error.reason, code: error.code } } } };
  }
  if (error instanceof Error && error.name === "InvalidFileError") {
    const problems = (error as { problems?: unknown }).problems;
    return { status: 500, body: { error: { code: "internal", message: error.message, details: { problems } } } };
  }
  return { status: 500, body: { error: { code: "internal", message: error instanceof Error ? error.message : String(error) } } };
}

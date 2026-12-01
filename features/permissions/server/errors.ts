// Errors the permissions handlers throw. Every one is the model's RouteError, so the daemon answers
// with its code from API_ERROR_CODES. A node failure on a call Sandtable makes as its own admin
// user becomes a RouteError here too, with the node's reason and code in `details`. A refusal of the
// user being checked is never an error: it is the answer, reported as denied.

import { API_ERROR_CODES, NodeError, RouteError, type ApiErrorCode } from "@sandtable/model";
import type { NodeFailure } from "../shared/types.ts";

export class PermissionsError extends RouteError {
  constructor(code: ApiErrorCode, message: string, details?: unknown) {
    super(code, message, details);
  }
}

export function invalid(message: string, details?: unknown): PermissionsError {
  return new PermissionsError("invalid-request", message, details);
}

export function notFound(message: string): PermissionsError {
  return new PermissionsError("not-found", message);
}

export function failureOf(error: unknown): NodeFailure {
  if (error instanceof NodeError) return { reason: error.reason, code: error.code, message: error.message };
  return { reason: "error", code: null, message: error instanceof Error ? error.message : String(error) };
}

// One line for a read that failed, for "unknown" answers.
export function unknownReason(error: unknown): string {
  const failure = failureOf(error);
  const code = failure.code === null ? "" : ` (${failure.code})`;
  return failure.reason === "error" ? `${failure.message}${code}` : `${failure.reason}: ${failure.message}${code}`;
}

// Whether the node said the user does not exist. Only the documented code counts: a bare 404 could
// be a wrong address, which is unknown, not absent.
export function isUserNotFound(error: unknown): boolean {
  return error instanceof NodeError && error.reason === "not-found" && error.code === "USER_NOT_FOUND";
}

// A node failure on a call made as Sandtable's admin user, as a RouteError. A refusal of that
// user is Sandtable's problem, not the caller's, so it is `internal`, never `unauthorized`, which
// the control API keeps for the session token.
export function routeErrorOf(error: unknown, doing: string): RouteError {
  if (error instanceof RouteError) return error;
  if (!(error instanceof NodeError)) return new PermissionsError("internal", `${doing}: ${error instanceof Error ? error.message : String(error)}`);
  const details = { reason: error.reason, code: error.code };
  const code: ApiErrorCode =
    error.reason === "unreachable"
      ? "node-unreachable"
      : error.reason === "not-found"
        ? "not-found"
        : error.reason === "rejected" || error.reason === "conflict"
          ? "invalid-request"
          : "internal";
  const prefix = error.reason === "unauthorized" ? `${doing}: the node refused Sandtable's admin user` : doing;
  return new PermissionsError(code, `${prefix}: ${error.message}`, details);
}

// A failure of a service from the context, such as the network service refusing a change for a stale
// revision, as a RouteError with the same code. Errors without an API code are left as they are.
export function asRouteError(error: unknown): unknown {
  if (error instanceof RouteError || !(error instanceof Error)) return error;
  const coded = error as Error & { code?: unknown; details?: unknown };
  if (typeof coded.code !== "string" || !(API_ERROR_CODES as readonly string[]).includes(coded.code)) return error;
  return new PermissionsError(coded.code as ApiErrorCode, error.message, coded.details);
}

// Runs a node call made as Sandtable's admin user, turning its failure into a RouteError.
export async function asAdmin<T>(doing: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw routeErrorOf(error, doing);
  }
}

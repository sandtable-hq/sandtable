// Errors the deploy handlers throw for a request they refuse. DeployError is the model's RouteError,
// so the daemon answers with its code from API_ERROR_CODES and the matching status. Node failures are
// thrown as the NodeError the node access gave, except where a route reports them in its answer.

import { NodeError, RouteError, type ApiErrorCode } from "@sandtable/model";
import type { NodeErrorReason } from "../shared/types.ts";

export class DeployError extends RouteError {
  constructor(code: ApiErrorCode, message: string, details?: unknown) {
    super(code, message, details);
  }
}

export function invalid(message: string, details?: unknown): DeployError {
  return new DeployError("invalid-request", message, details);
}

export function notFound(message: string): DeployError {
  return new DeployError("not-found", message);
}

export interface DescribedError {
  reason: NodeErrorReason | "error";
  code: string | null;
  message: string;
}

export function describeError(error: unknown): DescribedError {
  if (error instanceof NodeError) return { reason: error.reason, code: error.code, message: error.message };
  return { reason: "error", code: null, message: error instanceof Error ? error.message : String(error) };
}

// One line for a read that failed, for "unknown" answers.
export function unknownReason(error: unknown): string {
  const described = describeError(error);
  const code = described.code === null ? "" : ` (${described.code})`;
  return described.reason === "error" ? `${described.message}${code}` : `${described.reason}: ${described.message}${code}`;
}

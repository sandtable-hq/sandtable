// Errors services report to the daemon, with the control API's error codes (model api.ts). The
// daemon turns them into the error body and an HTTP status.

import type { ApiErrorCode } from "@sandtable/model";

export class ServiceError extends Error {
  readonly code: ApiErrorCode;
  readonly details: unknown;
  constructor(code: ApiErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "ServiceError";
    this.code = code;
    this.details = details;
  }
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

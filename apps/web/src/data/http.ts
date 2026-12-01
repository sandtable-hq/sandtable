// A thin typed client for the control API: JSON over HTTP, with the session token in a header on
// every request (PLAN.md sections 10.6 and 12). Routes, the header, and the error body come from
// @sandtable/model.

import { API_ERROR_CODES, pathOf, TOKEN_HEADER, tokenHeaderValue, type ApiClient, type ApiErrorCode, type CallInput, type RouteDef } from "@sandtable/model";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ApiClientOptions {
  /** "" for the same origin, which is how the daemon serves the UI. */
  baseUrl: string;
  getToken: () => string | null;
  fetch: FetchLike;
}

/**
 * Codes for failures the client finds itself, next to the daemon's `API_ERROR_CODES`:
 * the daemon could not be reached, its answer was not JSON, or a failed answer did not carry the
 * model's error body (a proxy's error page, or a code the model does not list).
 */
export const CLIENT_ERROR_CODES = ["unreachable", "bad-response", "http-error"] as const;
export type ClientErrorCode = (typeof CLIENT_ERROR_CODES)[number];

export function isApiErrorCode(value: unknown): value is ApiErrorCode {
  return typeof value === "string" && (API_ERROR_CODES as readonly string[]).includes(value);
}

/** Why a call failed. `status` is 0 when the daemon could not be reached at all. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode | ClientErrorCode;
  /** The error body's `details`, such as the problems of an invalid spec. */
  readonly details: unknown;

  constructor(status: number, code: ApiErrorCode | ClientErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }

  get unreachable(): boolean {
    return this.code === "unreachable";
  }

  /** The daemon refused this tab: its token, or its origin. Retrying will not help. */
  get unauthorized(): boolean {
    return this.code === "unauthorized" || this.code === "forbidden-origin" || this.status === 401 || this.status === 403;
  }
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

export function createApiClient(options: ApiClientOptions): ApiClient {
  return {
    async call<Params, Body, Response>(route: RouteDef<Params, Body, Response>, input: CallInput<Params, Body>): Promise<Response> {
      const params = (input as { params?: Record<string, string> }).params ?? {};
      const body = (input as { body?: unknown }).body;
      const query = new URLSearchParams(input.query ?? {}).toString();
      const url = `${options.baseUrl}${pathOf(route, params)}${query === "" ? "" : `?${query}`}`;
      const headers: Record<string, string> = { Accept: "application/json" };
      const token = options.getToken();
      if (token !== null) headers[TOKEN_HEADER] = tokenHeaderValue(token);
      if (body !== undefined) headers["Content-Type"] = "application/json";

      let response: globalThis.Response;
      try {
        response = await options.fetch(url, {
          method: route.method,
          headers,
          body: body === undefined ? null : JSON.stringify(body),
          signal: input.signal ?? null,
          cache: "no-store",
          credentials: "same-origin",
        });
      } catch (error) {
        if (isAbortError(error)) throw error;
        throw new ApiError(0, "unreachable", `The Sandtable daemon could not be reached (${describe(error)}).`);
      }

      if (!response.ok) throw await toApiError(response);
      if (response.status === 204) return undefined as Response;
      try {
        return (await response.json()) as Response;
      } catch (error) {
        if (isAbortError(error)) throw error;
        throw new ApiError(response.status, "bad-response", `The daemon sent a response that is not JSON (${describe(error)}).`);
      }
    },
  };
}

/** Reads a failed response. The model's error body gives the code; anything else is an `http-error`. */
export async function toApiError(response: Response): Promise<ApiError> {
  let text = "";
  try {
    text = await response.text();
  } catch {
    // Keep the status alone.
  }
  try {
    const body = JSON.parse(text) as unknown;
    if (isErrorBody(body)) {
      const { code, message, details } = body.error;
      if (isApiErrorCode(code)) return new ApiError(response.status, code, message, details);
      return new ApiError(response.status, "http-error", `${message} (code "${code}")`, details);
    }
  } catch {
    // Not JSON.
  }
  const message = text.trim() !== "" ? text.trim().slice(0, 300) : response.statusText || `HTTP ${response.status}`;
  return new ApiError(response.status, "http-error", message);
}

function isErrorBody(value: unknown): value is { error: { code: string; message: string; details?: unknown } } {
  if (typeof value !== "object" || value === null) return false;
  const error = (value as { error?: unknown }).error;
  return (
    typeof error === "object" &&
    error !== null &&
    typeof (error as { code?: unknown }).code === "string" &&
    typeof (error as { message?: unknown }).message === "string"
  );
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

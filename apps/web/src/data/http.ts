// A thin typed client for the control API: JSON over HTTP, with the session
// token in a header on every request (PLAN.md sections 10.6 and 12).

import { buildPath } from "../router/match.ts";
import { TOKEN_HEADER, tokenHeaderValue, type ApiClient, type CallInput, type RouteDef } from "../provisional-contracts.ts";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ApiClientOptions {
  /** "" for the same origin, which is how the daemon serves the UI. */
  baseUrl: string;
  getToken: () => string | null;
  fetch: FetchLike;
}

/** Why a call failed. `status` is 0 when the daemon could not be reached at all. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }

  get unreachable(): boolean {
    return this.status === 0;
  }

  get unauthorized(): boolean {
    return this.status === 401 || this.status === 403;
  }
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

export function createApiClient(options: ApiClientOptions): ApiClient {
  return {
    async call<Params, Body, Response>(route: RouteDef<Params, Body, Response>, input: CallInput<Params, Body>): Promise<Response> {
      const params = (input as { params?: Record<string, string | number> }).params ?? {};
      const body = (input as { body?: unknown }).body;
      const url = `${options.baseUrl}${buildPath(route.path, params)}`;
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
        throw new ApiError(0, "unreachable", `The workbench daemon could not be reached (${describe(error)}).`);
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

async function toApiError(response: Response): Promise<ApiError> {
  let text = "";
  try {
    text = await response.text();
  } catch {
    // Keep the status alone.
  }
  try {
    const body = JSON.parse(text) as unknown;
    if (isErrorBody(body)) return new ApiError(response.status, body.error.code, body.error.message);
  } catch {
    // Not JSON.
  }
  const message = text.trim() !== "" ? text.trim().slice(0, 300) : response.statusText || `HTTP ${response.status}`;
  return new ApiError(response.status, `http-${response.status}`, message);
}

function isErrorBody(value: unknown): value is { error: { code: string; message: string } } {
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

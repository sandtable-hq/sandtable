// One request to a node, with the answer turned into a model value or a NodeError. Every adapter
// function goes through `call`, so all of them map errors the same way.

import { NodeError } from "@sandtable/model";
import { errorOf, readFailure, reasonOf, type Failure } from "./errors.ts";
import { send, type HttpRequest, type HttpResponse, type TransportOptions } from "./transport.ts";

export interface CallOptions<T> {
  // Reads a success answer (2xx). Throws NodeError "protocol" when the body is not what the API
  // documents.
  decode(response: HttpResponse): T;
  // Turns an error answer the caller expects into a result, such as UPDATE_NOT_FOUND into null.
  // Returning null lets the error through.
  recover?(failure: Failure): { value: T } | null | Promise<{ value: T } | null>;
  // Changes the reason an error answer gets, for an endpoint where the general rule says less than
  // it could. Submitting a command, for example, reports every refusal as "rejected".
  reason?(failure: Failure, reason: NodeError["reason"]): NodeError["reason"];
}

export async function call<T>(transport: TransportOptions, request: HttpRequest, options: CallOptions<T>): Promise<T> {
  const response = await send(transport, request);
  if (response.status >= 200 && response.status < 300) return options.decode(response);
  const failure = readFailure(response);
  const recovered = options.recover ? await options.recover(failure) : null;
  if (recovered !== null) return recovered.value;
  const reason = reasonOf(failure);
  throw errorOf(failure, options.reason ? options.reason(failure, reason) : reason);
}

// Readiness endpoints answer 200 when ready and 503 when not. Not getting an answer at all also
// means not ready. Anything else, such as 401 or 404, means the endpoint or the token is wrong, and
// is thrown.
// A unit that publishes no such endpoint is not ready either.
export async function readiness(transport: TransportOptions, request: () => HttpRequest): Promise<boolean> {
  try {
    return await call(transport, request(), { decode: () => true, recover: (failure) => (failure.status === 503 ? { value: false } : null) });
  } catch (error) {
    if (error instanceof NodeError && error.reason === "unreachable") return false;
    throw error;
  }
}

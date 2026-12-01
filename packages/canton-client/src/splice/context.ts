// What every Splice adapter function receives: one Splice app's HTTP API. The calls Sandtable
// makes in M1 and M2 are public endpoints and carry no token. A later call that needs one takes an
// explicit actor, as Ledger API calls do.

import { call, readiness, type CallOptions } from "../call.ts";
import { addressOf, withPrefix, type EndpointsOf } from "../endpoints.ts";
import type { HttpRequest, TransportOptions } from "../transport.ts";
import type { EndpointName } from "@sandtable/model";

export interface SpliceContext {
  transport: TransportOptions;
  // The API's base URL, such as http://127.0.0.1:21103/api/validator. Throws NodeError when the
  // unit publishes no such endpoint.
  base(): string;
}

// `prefix` is where the app serves its API under its address: /api/validator, /api/sv, /api/scan.
export function spliceContext(input: {
  unit: () => string;
  endpoint: EndpointName;
  prefix: string;
  endpoints: EndpointsOf;
  transport: TransportOptions;
}): SpliceContext {
  return {
    transport: input.transport,
    base: () => withPrefix(addressOf(input.endpoints, input.unit(), input.endpoint), input.prefix),
  };
}

export type SpliceRequest = Omit<HttpRequest, "base">;

export async function spliceCall<T>(ctx: SpliceContext, request: SpliceRequest, options: CallOptions<T>): Promise<T> {
  return call(ctx.transport, { ...request, base: ctx.base() }, options);
}

// GET <base>/readyz.
export function spliceReady(ctx: SpliceContext): Promise<boolean> {
  return readiness(ctx.transport, () => ({ method: "GET", path: "/readyz", base: ctx.base() }));
}

// What every Admin API adapter function receives: one node's Admin API endpoint and the gRPC
// transport. The Admin API has no auth (PLAN.md section 6.6), so there is no actor and no token.

import type { EndpointName } from "@sandtable/model";
import { grpcAddressOf, type EndpointsOf } from "../endpoints.ts";
import { object, type WireObject } from "../wire.ts";
import { grpcError } from "./errors.ts";
import type { AdminService } from "./protos.ts";
import { serverStream, unary, type GrpcTransport } from "./transport.ts";
import type { ServiceError } from "@grpc/grpc-js";

export interface AdminContext {
  unit: string;
  // Which of the unit's Admin API endpoints: admin-api, sequencer-admin-api, or mediator-admin-api.
  endpoint: EndpointName;
  transport: GrpcTransport;
  // host:port. Throws NodeError when the unit publishes no such endpoint, or one off loopback.
  address(): string;
}

export function adminContext(input: { unit: string; endpoint: EndpointName; endpoints: EndpointsOf; transport: GrpcTransport }): AdminContext {
  return {
    unit: input.unit,
    endpoint: input.endpoint,
    transport: input.transport,
    address: () => grpcAddressOf(input.endpoints, input.unit, input.endpoint),
  };
}

export interface AdminCallOptions<T> {
  // Reads the decoded answer. `where` names the call for protocol errors.
  decode(response: WireObject, where: string): T;
  // Turns an error the caller expects into a result. Returning null lets it through.
  recover?(error: ServiceError): { value: T } | null;
  timeoutMs?: number;
}

// One unary call, with its answer decoded or its error mapped to a NodeError.
export async function adminCall<T>(ctx: AdminContext, service: AdminService, method: string, request: object, options: AdminCallOptions<T>): Promise<T> {
  const address = ctx.address();
  const what = `${method} on ${ctx.unit}'s ${ctx.endpoint}`;
  const outcome = await unary(ctx.transport, {
    address,
    service,
    method,
    request,
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  });
  if (!outcome.ok) {
    const recovered = options.recover?.(outcome.error) ?? null;
    if (recovered !== null) return recovered.value;
    throw grpcError(outcome.error, what, address);
  }
  return options.decode(object(outcome.response, what), what);
}

export interface AdminStreamOptions<T> {
  // Reads one decoded message. Null skips it.
  decode(message: WireObject, where: string): T | null;
  // True for a message after which nothing more is read.
  last?(message: WireObject): boolean;
  limit: number;
  idleMs: number;
  timeoutMs?: number;
}

// A server stream read for what the node has now (transport.ts, serverStream), each message decoded,
// or its error mapped to a NodeError.
export async function adminStream<T>(ctx: AdminContext, service: AdminService, method: string, request: object, options: AdminStreamOptions<T>): Promise<T[]> {
  const address = ctx.address();
  const what = `${method} on ${ctx.unit}'s ${ctx.endpoint}`;
  const outcome = await serverStream(ctx.transport, {
    address,
    service,
    method,
    request,
    limit: options.limit,
    idleMs: options.idleMs,
    ...(options.last === undefined ? {} : { last: (message: unknown) => options.last?.(object(message, what)) === true }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  });
  if (!outcome.ok) throw grpcError(outcome.error, what, address);
  return outcome.responses.flatMap((message) => {
    const value = options.decode(object(message, what), what);
    return value === null ? [] : [value];
  });
}

// gRPC for the Admin API with @grpc/grpc-js: one unary call, a deadline, and cancellation, and a
// server stream read for what the node has now. Every
// failure to get an answer becomes a NodeError (errors.ts); a call cancelled through the signal
// rejects with the signal's reason, as the HTTP transport does.
//
// The Admin API has no auth and is published on loopback only (PLAN.md section 6.6), so channels
// are insecure and the address must be a loopback one (endpoints.ts, grpcAddressOf). One channel
// per address is shared by the calls made through one NodeAccess, and closed once it has been idle
// for a while, so a burst of reads reuses its connection and nothing stays open afterwards.

import { Client, credentials, Metadata, type ServiceError } from "@grpc/grpc-js";
import type { AdminDefinitions, AdminService } from "./protos.ts";

export interface GrpcTransport {
  definitions(): Promise<AdminDefinitions>;
  channels: ChannelPool;
  // The deadline of one call, from sending it to the whole answer.
  timeoutMs: number;
  // For calls that wait on a synchronizer, such as reconnecting.
  longTimeoutMs: number;
  signal?: AbortSignal | undefined;
}

export interface ChannelPool {
  acquire(address: string): Client;
  release(address: string): void;
  // Closes every channel now. Later calls open new ones.
  close(): void;
}

// Admin answers are small, but a store's whole history of vetted packages can be large.
const MAX_MESSAGE_BYTES = 64 * 1024 * 1024;

export function channelPool(options: { idleMs: number }): ChannelPool {
  const channels = new Map<string, { client: Client; active: number; timer: ReturnType<typeof setTimeout> | null }>();
  return {
    acquire(address) {
      let entry = channels.get(address);
      if (entry === undefined) {
        const client = new Client(address, credentials.createInsecure(), {
          "grpc.max_receive_message_length": MAX_MESSAGE_BYTES,
          "grpc.enable_retries": 0,
        });
        entry = { client, active: 0, timer: null };
        channels.set(address, entry);
      }
      if (entry.timer !== null) clearTimeout(entry.timer);
      entry.timer = null;
      entry.active++;
      return entry.client;
    },
    release(address) {
      const entry = channels.get(address);
      if (entry === undefined) return;
      entry.active--;
      if (entry.active > 0) return;
      entry.timer = setTimeout(() => {
        channels.delete(address);
        entry.client.close();
      }, options.idleMs);
      // An idle channel never keeps the process running.
      entry.timer.unref();
    },
    close() {
      for (const [address, entry] of channels) {
        if (entry.timer !== null) clearTimeout(entry.timer);
        channels.delete(address);
        entry.client.close();
      }
    },
  };
}

export interface UnaryRequest {
  address: string;
  service: AdminService;
  method: string;
  request: object;
  // Overrides GrpcTransport.timeoutMs for this call.
  timeoutMs?: number;
}

// The raw answer: a decoded message object, or the gRPC error. Mapping the error is the caller's
// job, so a caller can turn an error it expects into a result.
export type UnaryOutcome = { ok: true; response: unknown } | { ok: false; error: ServiceError };

export async function unary(transport: GrpcTransport, request: UnaryRequest): Promise<UnaryOutcome> {
  transport.signal?.throwIfAborted();
  const definitions = await transport.definitions();
  const method = definitions.method(request.service, request.method);
  transport.signal?.throwIfAborted();
  const client = transport.channels.acquire(request.address);
  try {
    return await new Promise<UnaryOutcome>((resolve, reject) => {
      const deadline = new Date(Date.now() + (request.timeoutMs ?? transport.timeoutMs));
      let onAbort: (() => void) | null = null;
      const call = client.makeUnaryRequest(
        method.path,
        method.requestSerialize,
        method.responseDeserialize,
        request.request,
        new Metadata(),
        { deadline },
        (error, response) => {
          if (onAbort !== null) transport.signal?.removeEventListener("abort", onAbort);
          if (transport.signal?.aborted) reject(transport.signal.reason);
          else if (error) resolve({ ok: false, error });
          else resolve({ ok: true, response });
        },
      );
      if (transport.signal !== undefined) {
        onAbort = () => call.cancel();
        transport.signal.addEventListener("abort", onAbort, { once: true });
      }
    });
  } finally {
    transport.channels.release(request.address);
  }
}

export interface StreamRequest extends UnaryRequest {
  // Stops after this many messages.
  limit: number;
  // Stops when no message arrives for this long: a stream such as the mediator's verdicts stays
  // open for what comes later, and the caller wants what the node has now.
  idleMs: number;
  // True for a message after which nothing more is read, such as a stream's own end marker.
  last?(message: unknown): boolean;
}

export type StreamOutcome = { ok: true; responses: unknown[] } | { ok: false; error: ServiceError };

// Reads a server stream until it ends, `limit` messages arrived, a `last` one arrived, or nothing
// arrived for `idleMs`, then cancels it. What arrived is the answer; an error before the stream
// stopped is the outcome instead, as for a unary call.
export async function serverStream(transport: GrpcTransport, request: StreamRequest): Promise<StreamOutcome> {
  transport.signal?.throwIfAborted();
  const definitions = await transport.definitions();
  const method = definitions.streamMethod(request.service, request.method);
  transport.signal?.throwIfAborted();
  const client = transport.channels.acquire(request.address);
  try {
    return await new Promise<StreamOutcome>((resolve, reject) => {
      const deadline = new Date(Date.now() + (request.timeoutMs ?? transport.timeoutMs));
      const responses: unknown[] = [];
      let settled = false;
      let idle: ReturnType<typeof setTimeout> | null = null;
      let onAbort: (() => void) | null = null;
      const call = client.makeServerStreamRequest(method.path, method.requestSerialize, method.responseDeserialize, request.request, new Metadata(), {
        deadline,
      });
      const finish = (outcome: StreamOutcome | { aborted: unknown }): void => {
        if (settled) return;
        settled = true;
        if (idle !== null) clearTimeout(idle);
        if (onAbort !== null) transport.signal?.removeEventListener("abort", onAbort);
        call.cancel();
        if ("aborted" in outcome) reject(outcome.aborted);
        else resolve(outcome);
      };
      const quiet = (): void => {
        if (idle !== null) clearTimeout(idle);
        idle = setTimeout(() => finish({ ok: true, responses }), request.idleMs);
      };
      call.on("data", (message: unknown) => {
        if (settled) return;
        responses.push(message);
        if (responses.length >= request.limit || request.last?.(message) === true) finish({ ok: true, responses });
        else quiet();
      });
      call.on("end", () => finish({ ok: true, responses }));
      call.on("error", (error: ServiceError) => finish({ ok: false, error }));
      if (transport.signal !== undefined) {
        onAbort = () => finish({ aborted: transport.signal?.reason });
        transport.signal.addEventListener("abort", onAbort, { once: true });
      }
      quiet();
    });
  } finally {
    transport.channels.release(request.address);
  }
}

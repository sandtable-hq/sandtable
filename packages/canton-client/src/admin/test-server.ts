// For tests: an in-process gRPC server on 127.0.0.1 and an ephemeral port that serves the Admin API
// services from the committed proto fixtures with canned answers, so the client is tested against
// the real wire format without Docker or a network. Also finds those fixtures.

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  Metadata,
  Server,
  ServerCredentials,
  status,
  type sendUnaryData,
  type ServerUnaryCall,
  type ServerWritableStream,
  type ServiceDefinition,
} from "@grpc/grpc-js";
import { load } from "@grpc/proto-loader";
import { ADMIN_SERVICES, importRoots, type AdminService } from "./protos.ts";

const REPO = join(import.meta.dirname, "..", "..", "..", "..");

// The proto fixtures of the newest stack that has them: fixtures/<stack>/protos, whose files the
// stack manifest pins (checked by packages/runtime/src/protos.test.ts).
export async function protoFixtureDir(): Promise<string> {
  const stacks = (await readdir(join(REPO, "stacks"))).filter((name) => name.endsWith(".json") && !name.includes(".qualification.")).sort();
  for (const file of stacks.reverse()) {
    const manifest = JSON.parse(await readFile(join(REPO, "stacks", file), "utf8")) as { id: string; protos?: unknown };
    if (manifest.protos === undefined) continue;
    const dir = join(REPO, "fixtures", manifest.id, "protos");
    try {
      await readdir(dir);
      return dir;
    } catch {
      continue;
    }
  }
  throw new Error("no stack has proto fixtures in fixtures/<stack>/protos");
}

// What a handler answers: a message in the loader's object shape, an error, or nothing ever (for
// deadline tests). A server-streaming method answers with `stream`: the messages, then the end of the
// stream, or with `open`, the stream left open after them, as a live stream is.
export type Answer =
  | object
  | { error: { code: number; details: string; metadata?: Metadata } }
  | "hang"
  | { stream: object[]; open?: boolean; error?: { code: number; details: string } };
export type Handler = (request: Record<string, unknown>) => Answer | Promise<Answer>;
export type Handlers = Partial<Record<AdminService, Record<string, Handler>>>;

export interface ReceivedCall {
  service: AdminService;
  method: string;
  request: Record<string, unknown>;
}

export interface AdminTestServer {
  // 127.0.0.1:<port>
  address: string;
  port: number;
  calls: ReceivedCall[];
  stop(): Promise<void>;
}

// The server decodes requests with the same loader options as the client, so a test sees the request
// in the shape the adapter wrote it.
export async function startAdminServer(handlers: Handlers, dir?: string): Promise<AdminTestServer> {
  const protos = dir ?? (await protoFixtureDir());
  const definition = await load(
    Object.values(ADMIN_SERVICES).map((service) => service.file),
    { keepCase: false, longs: String, enums: String, defaults: true, arrays: true, objects: true, oneofs: true, includeDirs: await importRoots(protos) },
  );
  const server = new Server();
  const calls: ReceivedCall[] = [];
  const hanging: (() => void)[] = [];
  for (const [service, methods] of Object.entries(handlers) as [AdminService, Record<string, Handler>][]) {
    const serviceDefinition = definition[ADMIN_SERVICES[service].name] as ServiceDefinition;
    const implementation: Record<string, unknown> = {};
    for (const [method, handle] of Object.entries(methods)) {
      if (serviceDefinition[method]?.responseStream === true) {
        implementation[method] = (call: ServerWritableStream<Record<string, unknown>, object>) => {
          calls.push({ service, method, request: call.request });
          Promise.resolve()
            .then(() => handle(call.request))
            .then((answer) => {
              if (typeof answer !== "object" || !("stream" in answer)) throw new Error(`${method} streams: answer with { stream }`);
              for (const item of answer.stream) call.write(item);
              if (answer.error !== undefined) call.emit("error", { code: answer.error.code, details: answer.error.details, metadata: new Metadata() });
              else if (answer.open === true) hanging.push(() => call.end());
              else call.end();
            })
            .catch((error: unknown) => call.emit("error", { code: status.INTERNAL, details: error instanceof Error ? error.message : String(error) }));
        };
        continue;
      }
      implementation[method] = (call: ServerUnaryCall<Record<string, unknown>, object>, callback: sendUnaryData<object>) => {
        calls.push({ service, method, request: call.request });
        Promise.resolve()
          .then(() => handle(call.request))
          .then((answer) => {
            if (answer === "hang") {
              hanging.push(() => callback({ code: status.CANCELLED, details: "server stopped" }));
              return;
            }
            if ("error" in answer && typeof answer.error === "object") {
              const error = answer.error as { code: number; details: string; metadata?: Metadata };
              callback({ code: error.code, details: error.details, metadata: error.metadata ?? new Metadata() });
              return;
            }
            callback(null, answer);
          })
          .catch((error: unknown) => callback({ code: status.INTERNAL, details: error instanceof Error ? error.message : String(error) }));
      };
    }
    server.addService(serviceDefinition, implementation as Parameters<Server["addService"]>[1]);
  }
  const port = await new Promise<number>((resolve, reject) => {
    server.bindAsync("127.0.0.1:0", ServerCredentials.createInsecure(), (error, bound) => (error ? reject(error) : resolve(bound)));
  });
  return {
    address: `127.0.0.1:${port}`,
    port,
    calls,
    stop: async () => {
      for (const release of hanging.splice(0)) release();
      server.forceShutdown();
    },
  };
}

// A google.protobuf.Timestamp in the loader's shape, from an RFC 3339 time with up to microseconds.
export function ts(iso: string): { seconds: string; nanos: number } {
  const match = /^(.*?)(?:\.(\d{1,9}))?Z$/.exec(iso);
  if (match === null) throw new Error(`not a UTC time: ${iso}`);
  const seconds = Math.floor(new Date(`${match[1]}Z`).getTime() / 1000);
  const nanos = Number((match[2] ?? "").padEnd(9, "0"));
  return { seconds: String(seconds), nanos };
}

// google.rpc.Status with one google.rpc.ErrorInfo, encoded as Canton puts it in the
// grpc-status-details-bin trailer.
export function statusDetails(code: number, message: string, reason: string): Buffer {
  const field = (number: number, bytes: Uint8Array): Buffer => Buffer.concat([varint(number * 8 + 2), varint(bytes.length), bytes]);
  const utf8 = (text: string): Buffer => Buffer.from(text, "utf8");
  const errorInfo = Buffer.concat([field(1, utf8(reason)), field(2, utf8("com.digitalasset.canton"))]);
  const any = Buffer.concat([field(1, utf8("type.googleapis.com/google.rpc.ErrorInfo")), field(2, errorInfo)]);
  return Buffer.concat([varint(8), varint(code), field(2, utf8(message)), field(3, any)]);
}

function varint(value: number): Buffer {
  const bytes: number[] = [];
  let rest = value;
  while (rest >= 0x80) {
    bytes.push((rest & 0x7f) | 0x80);
    rest = Math.floor(rest / 128);
  }
  bytes.push(rest);
  return Buffer.from(bytes);
}

// Turns a gRPC error into a NodeError with one of the model's reasons, keeping the gRPC status in
// the message and Canton's error id as the code. The rules follow the table in README.md, applied to
// gRPC status codes.
//
// Canton reports its error id two ways (the error codes page on docs.canton.network): at the start
// of the status message, as `<ERROR_ID>(<category>,<correlation id>): <cause>`, and as the `reason`
// of a google.rpc.ErrorInfo in the `grpc-status-details-bin` trailer. The trailer is read first.
// Neither form has been seen from a live node by this package yet.

import { status as Status, type Metadata, type ServiceError } from "@grpc/grpc-js";
import { NodeError } from "@sandtable/model";

const STATUS_NAMES: Readonly<Record<number, string>> = Object.fromEntries(
  Object.entries(Status)
    .filter(([, value]) => typeof value === "number")
    .map(([name, value]) => [value, name]),
);

export function statusName(code: number): string {
  return STATUS_NAMES[code] ?? `STATUS_${code}`;
}

const ID_IN_MESSAGE = /^([A-Z][A-Z0-9_]{2,})\(\d+,[^)]*\)/;
const ERROR_INFO = "type.googleapis.com/google.rpc.ErrorInfo";

// Canton's error id from the trailer or the message, or null when neither carries one.
export function cantonErrorId(details: string, metadata: Metadata | undefined): string | null {
  for (const value of metadata?.get("grpc-status-details-bin") ?? []) {
    if (typeof value === "string") continue;
    const reason = errorInfoReason(value);
    if (reason !== null) return reason;
  }
  return ID_IN_MESSAGE.exec(details)?.[1] ?? null;
}

export function reasonOf(code: number, id: string | null): NodeError["reason"] {
  if (code === Status.UNAUTHENTICATED || code === Status.PERMISSION_DENIED) return "unauthorized";
  if (code === Status.NOT_FOUND || id?.endsWith("_NOT_FOUND")) return "not-found";
  if (code === Status.ALREADY_EXISTS || code === Status.ABORTED || id?.endsWith("_ALREADY_EXISTS")) return "conflict";
  // The node, or the connection to it, cannot serve the request now.
  if (code === Status.UNAVAILABLE || code === Status.DEADLINE_EXCEEDED || code === Status.CANCELLED) return "unreachable";
  // The node understood the request and refused it.
  if (code === Status.INVALID_ARGUMENT || code === Status.FAILED_PRECONDITION || code === Status.OUT_OF_RANGE || code === Status.RESOURCE_EXHAUSTED)
    return "rejected";
  // UNIMPLEMENTED (a method the node does not have: protos of another version), INTERNAL, UNKNOWN,
  // DATA_LOSS.
  return "protocol";
}

// `what` names the call, such as "TopologyManagerReadService/ListPartyToParticipant".
export function grpcError(error: ServiceError, what: string, address: string): NodeError {
  const details = error.details ?? "";
  const id = cantonErrorId(details, error.metadata);
  const reason = reasonOf(error.code, id);
  // Without a Canton id, transport failures keep a code of their own, as the HTTP transport does.
  const code = id ?? (error.code === Status.DEADLINE_EXCEEDED ? "TIMEOUT" : error.code === Status.UNAVAILABLE ? systemCode(details) : null);
  const named = id === null ? "" : ` ${id}`;
  return new NodeError(reason, `${what} on ${address} answered ${statusName(error.code)} (${error.code})${named}: ${details}`, code);
}

// grpc-js reports a refused connection as UNAVAILABLE with the system error in the details, such as
// "No connection established. Last error: connect ECONNREFUSED 127.0.0.1:20102".
function systemCode(details: string): string | null {
  return /\b(E[A-Z]{3,})\b/.exec(details)?.[1] ?? null;
}

// ---------------------------------------------------------------------------------------------
// A minimal protobuf reader for google.rpc.Status, enough to find ErrorInfo.reason:
//   Status    { int32 code = 1; string message = 2; repeated google.protobuf.Any details = 3; }
//   Any       { string type_url = 1; bytes value = 2; }
//   ErrorInfo { string reason = 1; string domain = 2; map<string, string> metadata = 3; }
// Anything it cannot read gives null, never an exception: the message is still there.

export function errorInfoReason(bytes: Uint8Array): string | null {
  try {
    for (const detail of lengthDelimited(bytes, 3)) {
      const typeUrl = text(lengthDelimited(detail, 1)[0]);
      if (typeUrl !== ERROR_INFO) continue;
      const reason = text(lengthDelimited(lengthDelimited(detail, 2)[0] ?? new Uint8Array(), 1)[0]);
      if (reason !== null && reason !== "") return reason;
    }
  } catch {
    return null;
  }
  return null;
}

function text(bytes: Uint8Array | undefined): string | null {
  return bytes === undefined ? null : new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

// The values of every length-delimited field with this number, in order. Throws on a malformed
// message, which errorInfoReason turns into null.
function lengthDelimited(bytes: Uint8Array, field: number): Uint8Array[] {
  const found: Uint8Array[] = [];
  let at = 0;
  const varint = (): number => {
    let value = 0;
    for (let shift = 0; shift < 64; shift += 7) {
      const byte = bytes[at++];
      if (byte === undefined) throw new Error("truncated");
      if (shift < 49) value += (byte & 0x7f) * 2 ** shift;
      if ((byte & 0x80) === 0) return value;
    }
    throw new Error("varint too long");
  };
  while (at < bytes.length) {
    const key = varint();
    const wire = key % 8;
    const number = Math.floor(key / 8);
    if (wire === 0) varint();
    else if (wire === 1) at += 8;
    else if (wire === 5) at += 4;
    else if (wire === 2) {
      const length = varint();
      if (at + length > bytes.length) throw new Error("truncated");
      if (number === field) found.push(bytes.subarray(at, at + length));
      at += length;
    } else throw new Error(`wire type ${wire}`);
    if (at > bytes.length) throw new Error("truncated");
  }
  return found;
}

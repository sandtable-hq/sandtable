// NodeAccess: the model's way in to the nodes. Finds each unit's APIs by endpoint name, signs a
// token for the actor of every Ledger API call, and maps every failure to a NodeError.

import { ENDPOINT_NAMES, type Actor, type NodeAccess } from "@sandtable/model";
import { adminApi } from "./admin/index.ts";
import { definitionsLoader, type AdminProtoSource } from "./admin/protos.ts";
import { channelPool, type GrpcTransport } from "./admin/transport.ts";
import type { EndpointsOf } from "./endpoints.ts";
import { ledgerContext } from "./ledger/context.ts";
import { ledgerApi } from "./ledger/index.ts";
import { scanApi } from "./splice/scan.ts";
import { spliceContext } from "./splice/context.ts";
import { svAppApi } from "./splice/sv.ts";
import { validatorAppApi } from "./splice/validator.ts";
import { LOCALNET_AUDIENCE, LOCALNET_SECRET } from "./tokens.ts";
import type { FetchFn, TransportOptions } from "./transport.ts";

export interface NodeAccessOptions {
  // The endpoints a unit publishes, under the names in ENDPOINT_NAMES. Called on every request, so a
  // unit whose ports change is followed. May throw for a unit it does not know: the request then
  // fails with NodeError "unreachable", code NO_ENDPOINT.
  endpoints: EndpointsOf;
  // The sv unit's id. svApp() and scan() use its endpoints. May be a function, when the daemon
  // learns it later than it builds NodeAccess.
  svUnit: string | (() => string);
  // Defaults to the global fetch.
  fetch?: FetchFn;
  // Per request. Defaults to 10 seconds.
  timeoutMs?: number;
  // For DAR uploads and submissions, which wait on the ledger. Defaults to 120 seconds.
  longTimeoutMs?: number;
  // Cancels every request in flight and every later one. A cancelled call rejects with the
  // signal's reason, not a NodeError. Give each operation its own NodeAccess to cancel it alone.
  signal?: AbortSignal;
  // Token audience and signing secret. Default to upstream LocalNet's.
  audience?: string;
  secret?: string;
  // The unit a participant id belongs to, for vetting entries. Defaults to none: every entry's
  // unit is null.
  unitOfParticipant?: (participantId: string) => string | null;
  // The Admin API's .proto files: a folder, or a function that makes one ready and returns it, such
  // as the runtime's ensureProtoFiles. Loaded on the first Admin API call. Without it every Admin API
  // call fails with NodeError "unreachable", code NO_PROTOS.
  adminProtos?: AdminProtoSource;
  // How long an Admin API channel stays open without calls. Defaults to 5 seconds.
  adminIdleMs?: number;
}

export const DEFAULT_TIMEOUT_MS = 10_000;
export const DEFAULT_LONG_TIMEOUT_MS = 120_000;
export const DEFAULT_ADMIN_IDLE_MS = 5_000;

export function createNodeAccess(options: NodeAccessOptions): NodeAccess {
  const transport: TransportOptions = {
    fetch: options.fetch ?? ((input, init) => fetch(input, init)),
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    signal: options.signal,
  };
  const token = { audience: options.audience ?? LOCALNET_AUDIENCE, secret: options.secret ?? LOCALNET_SECRET };
  const sv = options.svUnit;
  const svUnit = typeof sv === "function" ? sv : () => sv;
  const unitOfParticipant = options.unitOfParticipant ?? (() => null);
  const { endpoints } = options;
  const grpc: GrpcTransport = {
    definitions: definitionsLoader(options.adminProtos),
    channels: channelPool({ idleMs: options.adminIdleMs ?? DEFAULT_ADMIN_IDLE_MS }),
    timeoutMs: transport.timeoutMs,
    longTimeoutMs: options.longTimeoutMs ?? DEFAULT_LONG_TIMEOUT_MS,
    signal: options.signal,
  };

  return {
    ledger: (unit: string, actor: Actor) =>
      ledgerApi(
        ledgerContext({ unit, actor, endpoints, transport, token, unitOfParticipant, longTimeoutMs: options.longTimeoutMs ?? DEFAULT_LONG_TIMEOUT_MS }),
      ),
    validatorApp: (unit: string) =>
      validatorAppApi(spliceContext({ unit: () => unit, endpoint: ENDPOINT_NAMES.validatorApi, prefix: "/api/validator", endpoints, transport })),
    svApp: () => svAppApi(spliceContext({ unit: svUnit, endpoint: ENDPOINT_NAMES.svApi, prefix: "/api/sv", endpoints, transport })),
    scan: () => scanApi(spliceContext({ unit: svUnit, endpoint: ENDPOINT_NAMES.scanApi, prefix: "/api/scan", endpoints, transport })),
    admin: (unit: string) => adminApi({ unit, endpoints, transport: grpc }),
  };
}

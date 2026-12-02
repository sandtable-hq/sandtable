// Admin API calls for the milestone B experiments (E21, E22), through packages/canton-client's gRPC
// transport and the stack's pinned protos (the committed fixtures, which the stack manifest pins).
// Topology reads come from canton-client as they are. Authorize and the decentralized namespace list
// are called here, because canton-client gains them in B1 and B2, after their model changes are
// reviewed (PLAN.md section 18).

import type { Metadata, ServiceError } from "@grpc/grpc-js";
import { ENDPOINT_NAMES, type Endpoint, type TopologyReadApi, type TopologyStoreRef } from "@sandtable/model";
import { adminContext } from "../../packages/canton-client/src/admin/context.ts";
import { cantonErrorId } from "../../packages/canton-client/src/admin/errors.ts";
import { definitionsLoader } from "../../packages/canton-client/src/admin/protos.ts";
import { protoFixtureDir } from "../../packages/canton-client/src/admin/test-server.ts";
import { topologyReadApi, transactionsRequest } from "../../packages/canton-client/src/admin/topology.ts";
import { channelPool, unary, type GrpcTransport } from "../../packages/canton-client/src/admin/transport.ts";

// What Authorize answered: the signed transaction, still a proposal or not, or the node's refusal.
export type AuthorizeOutcome = { ok: true; proposal: boolean; signatures: number } | { ok: false; status: number; code: string | null; details: string };

export interface NamespaceDefinition {
  namespace: string;
  threshold: number;
  owners: string[];
  serial: number;
}

export interface AdminWire {
  topology(unit: string): TopologyReadApi;
  authorize(unit: string, request: object): Promise<AuthorizeOutcome>;
  decentralizedNamespaces(unit: string, store: TopologyStoreRef, namespace: string): Promise<NamespaceDefinition[]>;
}

function refusal(error: ServiceError): AuthorizeOutcome {
  return { ok: false, status: error.code, code: cantonErrorId(error.details, error.metadata as Metadata | undefined), details: error.details };
}

// `endpoints` gives a unit's endpoints, as the connection contract lists them. `protos` defaults to
// the committed proto fixtures.
export async function adminWire(endpoints: (unit: string) => readonly Endpoint[], protos?: string): Promise<AdminWire> {
  const transport: GrpcTransport = {
    definitions: definitionsLoader(protos ?? (await protoFixtureDir())),
    channels: channelPool({ idleMs: 1000 }),
    timeoutMs: 30_000,
    longTimeoutMs: 120_000,
  };
  const participant = (unit: string) => adminContext({ unit, endpoint: ENDPOINT_NAMES.adminApi, endpoints, transport });
  return {
    topology: (unit) => topologyReadApi(participant(unit)),
    async authorize(unit, request) {
      const outcome = await unary(transport, {
        address: participant(unit).address(),
        service: "topologyWrite",
        method: "Authorize",
        request,
        timeoutMs: 120_000,
      });
      if (!outcome.ok) return refusal(outcome.error);
      const signed = (outcome.response as { transaction?: { proposal?: boolean; signatures?: unknown[] } | null }).transaction;
      return { ok: true, proposal: signed?.proposal ?? false, signatures: signed?.signatures?.length ?? 0 };
    },
    async decentralizedNamespaces(unit, store, namespace) {
      // The base query a party-to-participant read sends, with the namespace filter instead.
      const { baseQuery } = transactionsRequest({ store, mapping: "party-to-participant" }) as { baseQuery: object };
      const outcome = await unary(transport, {
        address: participant(unit).address(),
        service: "topology",
        method: "ListDecentralizedNamespaceDefinition",
        request: { baseQuery, filterNamespace: namespace },
      });
      if (!outcome.ok) throw new Error(`ListDecentralizedNamespaceDefinition on ${unit}: ${outcome.error.details}`);
      const results =
        (outcome.response as { results?: { context?: { serial?: number }; item?: { decentralizedNamespace: string; threshold: number; owners: string[] } }[] })
          .results ?? [];
      return results.flatMap((result) =>
        result.item === undefined || result.item === null
          ? []
          : [
              {
                namespace: result.item.decentralizedNamespace,
                threshold: result.item.threshold,
                owners: [...result.item.owners].sort(),
                serial: result.context?.serial ?? 0,
              },
            ],
      );
    },
  };
}

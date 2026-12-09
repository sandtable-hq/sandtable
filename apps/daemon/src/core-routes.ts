// The routes the core owns (model api.ts coreRoutes), each a RegisteredRoute like a feature's, with
// its body validated by the model's schema before the handler runs.

import {
  ApprovalSchema,
  ChangeRequestSchema,
  DecisionSchema,
  TokenRequestSchema,
  coreRoutes,
  handler,
  publicEnv,
  type RegisteredRoute,
} from "@sandtable/model";
import type { NetworkController } from "@sandtable/services";
import { ApiError } from "./errors.ts";

function tailOf(query: Record<string, string>): number | undefined {
  const raw = query["tail"];
  if (raw === undefined) return undefined;
  const tail = Number(raw);
  if (!Number.isInteger(tail) || tail < 1 || tail > 10_000) throw new ApiError("invalid-request", "tail must be a whole number from 1 to 10000");
  return tail;
}

export function coreHandlers(network: NetworkController): RegisteredRoute[] {
  return [
    handler(coreRoutes.network, undefined, () => network.snapshot()),
    handler(coreRoutes.env, undefined, () => network.env()),
    handler(coreRoutes.publicEnv, undefined, async () => publicEnv(await network.env())),
    handler(coreRoutes.token, TokenRequestSchema, (request) => network.token(request.body)),
    handler(coreRoutes.changeNetwork, ChangeRequestSchema, (request) => network.change(request.body)),
    handler(coreRoutes.destroyNetwork, undefined, () => network.destroy()),
    handler(coreRoutes.planFromSpec, undefined, () => network.planFromSpec()),
    handler(coreRoutes.plans, undefined, async () => network.plans()),
    handler(coreRoutes.plan, undefined, async (request) => network.plan(request.params.id)),
    handler(coreRoutes.approvePlan, ApprovalSchema, (request) => network.approve(request.params.id, request.body)),
    handler(coreRoutes.cancelPlan, undefined, (request) => network.cancel(request.params.id)),
    handler(coreRoutes.decideStep, DecisionSchema, (request) => network.decide(request.params.id, request.params.step, request.body)),
    handler(coreRoutes.unitLogs, undefined, (request) => {
      const tail = tailOf(request.query);
      return network.unitLogs(request.params.id, tail === undefined ? {} : { tail });
    }),
  ];
}

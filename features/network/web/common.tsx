// Small pieces the network screen's panels share: words for times and errors, the close button of a
// panel, and the calls that change the network, approve, or cancel.

import { useMemo } from "react";
import { CORE_QUERY_KEYS, coreRoutes, type NetworkChange, type NetworkSnapshot, type Plan, type WebContext } from "@sandtable/model";
import { IconButton, useToast } from "@sandtable/ui";
import { describeFailure, failureTitle, type CallFailure } from "./api.ts";
import { approvalFor, upsertPlan } from "./plans.ts";

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function clockTime(ms: number | null): string {
  return ms === null || Number.isNaN(ms) ? "an unknown time" : new Date(ms).toLocaleTimeString();
}

export function dateTime(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? iso : new Date(ms).toLocaleString();
}

/** The close button in a panel's header. `label` names what it closes, for assistive technology and the tooltip. */
export function CloseButton({ onClose, label = "Close" }: { onClose: () => void; label?: string }) {
  return <IconButton icon="x" size="sm" label={label} onClick={onClose} />;
}

export type ChangeOutcome = { ok: true; plan: Plan } | { ok: false; failure: CallFailure };

export interface NetworkCalls {
  /** Writes the changes into the spec through the core and returns the plan for the new revision. Nothing runs yet. */
  change(network: NetworkSnapshot, changes: NetworkChange[], what: string): Promise<ChangeOutcome>;
  /** Makes a plan from the spec file as it is on disk. */
  planFromSpec(): Promise<ChangeOutcome>;
  approve(plan: Plan): Promise<boolean>;
  cancel(plan: Plan): Promise<boolean>;
}

/**
 * The calls that change something, each through a core route. Every answer goes into the plans
 * cache right away; the `plan` events that follow carry the same plan and keep it current.
 * `keepInView` is called with a plan the person asked for, so it stays on screen until they close it.
 */
export function useNetworkCalls(ctx: WebContext, keepInView: (planId: string) => void): NetworkCalls {
  const toast = useToast();
  return useMemo(() => {
    const remember = (plan: Plan) => ctx.cache.set<Plan[]>(CORE_QUERY_KEYS.plans, (plans) => upsertPlan(plans, plan));
    const refused = (error: unknown, what: string): CallFailure => {
      const failure = describeFailure(error);
      // The view is behind the spec on disk: read the network again.
      if (failure.code === "stale-revision") ctx.cache.invalidate(CORE_QUERY_KEYS.network);
      toast.show({ tone: "danger", title: failureTitle(failure, what), body: [failure.message, ...failure.problems].join(" ") });
      return failure;
    };
    return {
      async change(network, changes, what) {
        try {
          const plan = await ctx.api.call(coreRoutes.changeNetwork, { body: { baseRevision: network.specRevision, changes } });
          remember(plan);
          ctx.cache.invalidate(CORE_QUERY_KEYS.network);
          keepInView(plan.id);
          toast.show({
            tone: "neutral",
            title: "Plan made",
            body: plan.state === "awaiting-approval" ? `“${plan.title}” waits for your approval. Nothing has run.` : `“${plan.title}” is ${plan.state}.`,
          });
          return { ok: true, plan };
        } catch (error) {
          return { ok: false, failure: refused(error, what) };
        }
      },
      async planFromSpec() {
        try {
          const plan = await ctx.api.call(coreRoutes.planFromSpec, {});
          remember(plan);
          keepInView(plan.id);
          return { ok: true, plan };
        } catch (error) {
          return { ok: false, failure: refused(error, "a plan from the spec") };
        }
      },
      async approve(plan) {
        try {
          const approved = await ctx.api.call(coreRoutes.approvePlan, { params: { id: plan.id }, body: approvalFor(plan) });
          remember(approved);
          keepInView(approved.id);
          toast.show({ title: "Plan approved", body: `“${plan.title}” is running.` });
          return true;
        } catch (error) {
          refused(error, "the approval");
          return false;
        }
      },
      async cancel(plan) {
        try {
          const cancelled = await ctx.api.call(coreRoutes.cancelPlan, { params: { id: plan.id } });
          remember(cancelled);
          toast.show({ title: "Plan cancelled", body: `“${plan.title}” runs no further steps.` });
          return true;
        } catch (error) {
          refused(error, "cancelling the plan");
          return false;
        }
      },
    };
  }, [ctx, keepInView, toast]);
}

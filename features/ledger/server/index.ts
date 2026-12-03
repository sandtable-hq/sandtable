// The ledger feature's server module: update collectors per participant unit, their index, and the
// /api/ledger routes. The daemon loads the default export.
//
// The module keeps its own index, and its routes serve from it. The collector reports its statuses
// and the index into the daemon's collector service, where other features read them.

import type { CollectorDef, ServerModule } from "@sandtable/model";
import { DEFAULT_COLLECTOR_OPTIONS, type CollectorOptions } from "./collector.ts";
import { createTemplateTypes, type TemplateTypesOptions } from "./dar-types.ts";
import { createPrivacyRoute, PrivacyGatherer, type PrivacyOptions } from "./privacy.ts";
import { createRoutes } from "./routes.ts";
import { LedgerIndex, type IndexLimits } from "./store.ts";
import { CollectorSupervisor, DEFAULT_SUPERVISOR_OPTIONS } from "./supervisor.ts";
import { ContractTracer, type TraceOptions } from "./trace.ts";
import type { WorkflowMatching } from "./workflows.ts";

export interface LedgerModuleOptions {
  limits?: Partial<IndexLimits>;
  collector?: Partial<CollectorOptions>;
  privacy?: Partial<PrivacyOptions>;
  trace?: Partial<TraceOptions>;
  types?: TemplateTypesOptions;
  publishMs?: number;
  now?: () => number;
  /** How updates are matched to workflow steps. Defaults to the specs on disk and the nodes. */
  workflows?: WorkflowMatching;
}

export interface LedgerServerModule extends ServerModule {
  index: LedgerIndex;
  privacy: PrivacyGatherer;
  tracer: ContractTracer;
}

export function createLedgerModule(options: LedgerModuleOptions = {}): LedgerServerModule {
  const index = new LedgerIndex(options.limits);
  const privacy = new PrivacyGatherer(index, { ...(options.now ? { now: options.now } : {}), ...options.privacy });
  const tracer = new ContractTracer(index, options.trace);
  const types = createTemplateTypes(options.types);
  const supervisorOptions = {
    publishMs: options.publishMs ?? DEFAULT_SUPERVISOR_OPTIONS.publishMs,
    collector: { ...DEFAULT_COLLECTOR_OPTIONS, ...options.collector },
    now: options.now ?? DEFAULT_SUPERVISOR_OPTIONS.now,
  };
  let active: { supervisor: CollectorSupervisor; stop: AbortController } | null = null;

  const updates: CollectorDef = {
    name: "ledger-updates",
    // Returns once the collectors are running. They follow the network until the signal aborts.
    // Starting again stops the previous run, and collection resumes from the offsets the index holds.
    async start(ctx, signal, report) {
      active?.stop.abort();
      const stop = new AbortController();
      if (signal.aborted) stop.abort();
      else signal.addEventListener("abort", () => stop.abort(), { once: true });
      const deps = { network: ctx.network, nodes: ctx.nodes, events: ctx.events, log: (message: string) => ctx.log(message), report };
      const supervisor = new CollectorSupervisor(deps, index, supervisorOptions);
      active = { supervisor, stop };
      await supervisor.start(stop.signal);
    },
  };

  const lastSnapshot = () => active?.supervisor.snapshot ?? null;
  return {
    name: "ledger",
    routes: [
      ...createRoutes({ index, lastSnapshot, types, tracer, ...(options.workflows ? { workflows: options.workflows } : {}) }),
      createPrivacyRoute({ gatherer: privacy, lastSnapshot }),
    ],
    collectors: [updates],
    index,
    privacy,
    tracer,
  };
}

const ledger: LedgerServerModule = createLedgerModule();
export default ledger;

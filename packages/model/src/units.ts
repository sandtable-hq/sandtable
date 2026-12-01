// Unit kinds, layouts, and steps (PLAN.md sections 6.1, 7.5, and 9). A unit kind says what a node
// needs and never refers to containers or Compose. A layout turns what the units need into Compose
// projects and says what a change costs. Steps are what operations are made of.

import type { Endpoint } from "./network.ts";
import type { NodeAccess } from "./nodes.ts";
import type { ComposeProject, RuntimeDriver } from "./runtime.ts";
import type { NetworkSpec, UnitSpec } from "./spec.ts";
import type { JournalEntry, NetworkState } from "./state.ts";
import type { LayoutName, ObservedStatus, StepClass, UnitKindName } from "./status.ts";
import type { StackManifest } from "./stack.ts";

// ---------------------------------------------------------------------------------------------
// Unit kinds

export interface PortBinding {
  name: string;
  // Published on 127.0.0.1.
  host: number;
  // Where the node listens inside its container.
  container: number;
  protocol: "http" | "grpc";
  auth: "token" | "none";
}

// What one unit needs from whatever hosts it. Pure data.
export interface Contribution {
  // Configuration blocks for a Canton process and for a Splice app process, on top of upstream's
  // base blocks. Null when the unit needs no such process, or when upstream's own files provide it.
  canton: { conf: string; authConf: string } | null;
  splice: { conf: string; authConf: string } | null;
  // Created inside the running Postgres before the unit starts.
  databases: string[];
  ports: PortBinding[];
  // Variables the hosts need for this unit, such as its onboarding secret. Never written to a
  // mounted file.
  env: Record<string, string>;
  // Extra configuration upstream's images read after their own, as ADDITIONAL_CONFIG_* variables.
  additionalConfig: { canton: string[]; splice: string[] };
  // Estimates for pre-flight.
  memoryMiB: number;
  databaseConnections: number;
}

export interface ContributionInput<S extends UnitSpec> {
  unit: S;
  spec: NetworkSpec;
  stack: StackManifest;
  // First port of the unit's block.
  portBase: number;
  onboardingSecret: string | null;
}

export interface Observation {
  status: ObservedStatus;
  detail: string | null;
  participantId: string | null;
  operatorParty: string | null;
  endpoints: Endpoint[];
}

export interface UnitKind<S extends UnitSpec = UnitSpec> {
  kind: S["kind"];
  // Pure: no I/O.
  contribute(input: ContributionInput<S>): Contribution;
  // The steps for an action on one unit, in two phases around the layout's `apply` steps.
  steps(action: UnitAction, unit: S): UnitSteps;
  probe(unit: S, ctx: ProbeContext): Promise<Observation>;
  // The steps that take the unit offline, or bring it back online, while its hosts keep running
  // (PLAN.md section 6.7, run intent `offline`). They run after any `apply` steps of the change and
  // restart nothing. Each probes the node first, so the offline steps also disconnect the unit again
  // after its hosts restarted, and are skipped when it is still disconnected. Absent for a kind that
  // cannot go offline, such as the sv unit, whose nodes are the synchronizer: a change that asks for
  // it is refused.
  connectivity?(direction: ConnectivityDirection, unit: S): StepDef[];
}

// join: bring a new unit into the network. leave: take it out. seed: apply its part of the seed.
export type UnitAction = "join" | "leave" | "seed";

// offline: disconnect the unit's participant from every synchronizer it is connected to. online:
// connect it to every synchronizer it is registered with.
export type ConnectivityDirection = "offline" | "online";

// A change runs every unit's `prepare` steps, then the layout's `apply` steps once for the whole
// network, then every unit's `settle` steps. Joining a validator, for example, prepares by issuing
// its onboarding secret, which its configuration needs, and settles by waiting until it is ready
// and recording its participant id and operator party.
export interface UnitSteps {
  prepare: StepDef[];
  settle: StepDef[];
}

export interface ProbeContext {
  spec: NetworkSpec;
  state: Readonly<NetworkState>;
  nodes: NodeAccess;
  signal: AbortSignal;
}

// ---------------------------------------------------------------------------------------------
// Layouts

export interface GeneratedFile {
  // Relative to the network's directory under .sandtable/.
  path: string;
  content: string;
  // Owner-only, never mounted into a container. Files that hold secrets.
  private: boolean;
}

export interface LayoutInput {
  spec: NetworkSpec;
  stack: StackManifest;
  // Units to include in the running configuration, with what each contributes. Parked units and
  // units without an onboarding secret yet are left out.
  units: { unit: UnitSpec; contribution: Contribution }[];
  // Where generated files go, and where the stack's upstream files are.
  networkDir: string;
  upstreamDir: string;
  // The network's instance id (state.ts). A layout labels every container with it, so a Compose
  // project that another network created is told apart from this network's own (PLAN.md 7.1).
  instanceId?: string;
}

export interface RenderedLayout {
  // Hash of the generated node configuration. It names the configuration's directory, so Compose
  // sees a change exactly when the content changes (spike, F14).
  configHash: string;
  projects: ComposeProject[];
  files: GeneratedFile[];
  ports: PortBinding[];
  databases: string[];
  // Problems found while rendering: name clashes, port collisions, invalid party hints.
  problems: string[];
}

export interface ChangeCost {
  // Hosts that restart, and how long until every node is ready again.
  restarts: string[];
  expectedSeconds: number;
  class: StepClass;
}

export interface Layout {
  name: LayoutName;
  // Pure: no I/O.
  render(input: LayoutInput): RenderedLayout;
  // What going from one rendered configuration to another costs in this layout.
  classify(before: RenderedLayout | null, after: RenderedLayout): ChangeCost;
  // The hosts a unit runs in, for status and logs.
  hostsOf(kind: UnitKindName): string[];
  // The steps that bring the hosts to `ctx.rendered`: write the generated files, create the
  // databases, check the merged configuration against the unit rules, start or restart the hosts,
  // and wait until they are ready. The engine renders right before the first of these runs. A
  // rollback is the same steps with the last configuration that became ready.
  apply(): StepDef[];
  // Destructive: deletes what a removed unit kept, such as its databases in the shared layout.
  release(unit: UnitSpec, contribution: Contribution): StepDef[];
}

// ---------------------------------------------------------------------------------------------
// Steps (PLAN.md section 7.5)

export interface StepDef {
  id: string;
  class: StepClass;
  title: string;
  interrupts: string | null;
  loses: string | null;
  // How long acting may take before the step fails. Every waiting step has one.
  deadlineMs: number;
  // Set by a layout on the one `apply` step that starts or restarts the hosts. What that costs
  // depends on the change, so the engine gives this step the class `Layout.classify` returns for it,
  // and shows the hosts' units as restarting while it runs.
  restartsHosts?: boolean;
  // Asks the system whether the step's effect is already there. Resuming after a crash asks again
  // instead of trusting the journal. "unknown" makes a step that cannot be probed uncertain.
  probe(ctx: StepContext): Promise<"done" | "not-done" | "unknown">;
  act(ctx: StepContext): Promise<void>;
}

export interface StepContext {
  // The spec as the plan was made for it, paths as the spec writes them.
  spec: NetworkSpec;
  // The folder of the spec file. Paths in the spec, such as a seed DAR's, are relative to it: a step
  // reads the file at the path resolved against this folder, and keeps the path as the spec writes
  // it wherever it records one, such as in a seed key, so the record does not depend on where the
  // checkout is.
  specDir: string;
  stack: StackManifest;
  // A working copy. Steps record what they learn, such as an issued secret or a resolved party id,
  // and the engine saves it atomically after each step.
  state: NetworkState;
  // The configuration the layout's `apply` steps bring the hosts to. Null in `prepare` steps, which
  // run before it is rendered.
  rendered: RenderedLayout | null;
  driver: RuntimeDriver;
  nodes: NodeAccess;
  journal: { append(entry: JournalEntry): Promise<void> };
  operationId: string;
  // Aborted on cancel and on the step's deadline.
  signal: AbortSignal;
  log(message: string): void;
  // Says what a long step waits for or does now, in a short phrase such as "waiting for the SV app,
  // Scan". Shown with the running step by the CLI and the UI. Optional: a context without it is
  // quiet.
  progress?(message: string): void;
}

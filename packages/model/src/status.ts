// Vocabularies shared by the daemon, the UI, the CLI, and features.

// Units and layouts. The spec accepts only what is built: `sv` and `validator` in the shared
// layout. The other names are here so views can be written once.
export const UNIT_KINDS = ["sv", "validator", "synchronizer"] as const;
export type UnitKindName = (typeof UNIT_KINDS)[number];

export const LAYOUTS = ["shared", "isolated"] as const;
export type LayoutName = (typeof LAYOUTS)[number];

// Run intent, held in state (PLAN.md section 7.2), so it survives daemon and Docker restarts.
//   running  the unit runs and takes part in the network.
//   stopped  the unit does not run. In the shared layout a stopped validator is parked: left out of
//            the running configuration, its databases kept.
//   offline  the unit stays in the running configuration and its hosts keep running, but its
//            participant is disconnected from every synchronizer through the Admin API (PLAN.md
//            section 6.7, "take a validator offline"). Nothing restarts and nothing is lost. When its
//            hosts restart, the participant connects again by itself, so Sandtable disconnects
//            it again. Only a unit kind with `connectivity` steps (units.ts) can be offline: a
//            validator, never the sv unit, whose nodes are the synchronizer.
export const RUN_INTENTS = ["running", "stopped", "offline"] as const;
export type RunIntent = (typeof RUN_INTENTS)[number];

// Observed status, derived from Docker and the nodes each time it is asked for, never stored as
// truth (PLAN.md section 7.3).
export const OBSERVED_STATUSES = [
  // In the spec, nothing created yet.
  "absent",
  // An operation is creating it, onboarding it, or removing it.
  "creating",
  "joining",
  "removing",
  // Up, and its probes pass.
  "running",
  // Up, and a probe fails.
  "degraded",
  // Not running, and intent is stopped. Shown as "parked" for a validator in the shared layout.
  // Also a unit whose intent is offline once its node confirms it is disconnected from every
  // synchronizer: its processes run, but it takes no part in the network. Its `statusDetail` says
  // so, and its intent tells the two apart.
  "stopped",
  // Not running, but intent is running: a crash, an out-of-memory kill, or a Docker restart.
  "interrupted",
  // An operation step failed and needs a retry or a decision.
  "failed",
  // Exists, but is no longer in the spec. Kept running until its removal is approved.
  "orphaned",
  // Running, but intent is stopped. Something other than Sandtable started it.
  "stray",
  // Removed. Its license and party hostings remain on the synchronizer (spike, F16).
  "departed",
  // Docker or the node cannot be reached. Never shown as absent.
  "unknown",
] as const;
export type ObservedStatus = (typeof OBSERVED_STATUSES)[number];

// In the shared layout, units share processes, so a unit is never interrupted or stray on its own:
// those describe hosts. A host is never orphaned, departed, or joining.
//
// How a unit reads when its hosts are in a host-only status:
// - Its hosts are interrupted (down while intent is running, after a crash or a Docker restart):
//   the unit is `stopped`, and its `statusDetail` says its hosts are not running though it should
//   run. The hosts carry `interrupted`.
// - Its hosts failed in an operation: the unit is `failed`.
// - Its hosts run while the network's intent is stopped (stray): the unit is `stopped`, as its
//   intent says, and the hosts carry `stray`.
// - A unit kind's probe that answers `interrupted` or `stray` is read as `stopped` and `running`.
//
// How a unit whose intent is offline reads while its hosts run, from what its participant's Admin
// API lists as connected, never by guess:
// - Connected to no synchronizer: `stopped`, with a detail that says it is offline.
// - Connected to one again, as when something other than Sandtable reconnected it: `running`
//   or `degraded`, as its other probes say, with a detail that says it should be offline.
// - The list cannot be read: `unknown`.
export const UNIT_STATUSES: readonly ObservedStatus[] = [
  "absent",
  "creating",
  "joining",
  "removing",
  "running",
  "degraded",
  "stopped",
  "failed",
  "orphaned",
  "departed",
  "unknown",
];
export const HOST_STATUSES: readonly ObservedStatus[] = ["absent", "creating", "running", "degraded", "stopped", "interrupted", "failed", "stray", "unknown"];

// What is happening to a unit right now, next to its status. "restarting": the shared processes it
// runs in are restarting for a plan, so it is away for a minute or two while its status stays what
// it was before (answers the UI's question 1).
export const UNIT_ACTIVITIES = ["restarting"] as const;
export type UnitActivity = (typeof UNIT_ACTIVITIES)[number];

// Plans (PLAN.md section 7.4).
export const STEP_CLASSES = ["safe", "disruptive", "destructive"] as const;
export type StepClass = (typeof STEP_CLASSES)[number];

// "uncertain": a step that cannot be probed was interrupted. It is never retried by itself.
export const PLAN_STEP_STATES = ["pending", "awaiting-approval", "running", "done", "failed", "uncertain", "cancelled"] as const;
export type PlanStepState = (typeof PLAN_STEP_STATES)[number];

export const PLAN_STATES = ["awaiting-approval", "running", "done", "failed", "cancelled"] as const;
export type PlanState = (typeof PLAN_STATES)[number];

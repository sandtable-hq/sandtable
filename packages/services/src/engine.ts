// The operation engine (PLAN.md sections 7.4, 7.5, and 7.7). It runs one plan at a time for one
// network and is the only writer of its state.
//
// Every step is probe, act, probe, with its deadline and cancel through an AbortSignal. Safe steps
// run; a disruptive or destructive step waits for an approval that names it. Every event is
// journaled before the step it records begins, and state is saved after each step. The layout is
// rendered right before a round's first apply step. When an apply step fails, the units that were
// joining are condemned and the configuration that last became ready is applied again; units whose
// intent is offline are disconnected again after that restart.
//
// After a crash the operation is rebuilt from its plan record and the journal, and each step is
// probed again instead of trusting the journal. A step that was running when the crash came, and
// whose probe cannot tell whether it finished, becomes uncertain and waits for a decision.

import {
  canonicalJson,
  type Approval,
  type Decision,
  type JournalEntry,
  type NetworkSpec,
  type NetworkState,
  type Plan,
  type PlanStep,
  type StepContext,
  type StepDef,
} from "@sandtable/model";
import { dirname } from "node:path";
import { JournalWriter, JsonFile, PRIVATE_FILE_MODE, StateFile, readJournal } from "@sandtable/store";
import { parseSpec } from "@sandtable/model";
import { kindOf, type NetworkContext } from "./context.ts";
import { STATUS_CALL, boundDriver } from "./driver.ts";
import { updateLock } from "./lock.ts";
import { ServiceError, messageOf } from "./errors.ts";
import { PlansFileSchema, isFinal, type PlanRecord, type PlansFile } from "./plan-record.ts";
import { buildProgram, unitStepId, type ProgramStep, type RunHooks } from "./program.ts";
import { needsOnboardingSecret, refOf, render, renderReady, unitSpecOf, type Rendering, type UnitRef } from "./render.ts";

export interface EngineOptions {
  // How long one probe may take, at most the step's own deadline. Default 30 seconds.
  probeTimeoutMs?: number;
  // How many finished plans plans.json keeps. Default 50.
  keepPlans?: number;
}

export interface EngineEvents {
  // Any change of any plan.
  plan(plan: Plan): void;
  // State, or what the running operation is doing, changed.
  changed(): void;
}

// What the running operation is doing, for status (PLAN.md section 7.3).
export interface Activity {
  planId: string | null;
  // A step is being carried out.
  running: boolean;
  // Units the open plan adds or removes.
  adds: string[];
  removes: string[];
  // Hosts being restarted right now.
  restarting: string[];
  // In the latest plan, when it failed: unit id to why.
  failed: Record<string, string>;
  // The latest plan failed in the layout's apply steps.
  applyFailed: boolean;
}

type Outcome = "done" | "failed" | "uncertain" | "cancelled" | "stopped";

type ContextFor = (signal: AbortSignal, deadlineAt: number) => StepContext;

class DeadlineError extends Error {
  constructor(ms: number) {
    super(`did not finish within ${Math.round(ms / 1000)} seconds`);
    this.name = "DeadlineError";
  }
}

class CancelledError extends Error {
  constructor() {
    super("cancelled");
    this.name = "CancelledError";
  }
}

interface Operation {
  record: PlanRecord;
  program: ProgramStep[];
  approved: Set<string>;
  // Steps journaled as started and not finished when the daemon stopped.
  inFlight: Set<string>;
  running: boolean;
  // Set when the loop should look at the plan again once it stops, such as after an approval that
  // arrived while it was saving.
  rerun: boolean;
  loop: Promise<void>;
  abort: AbortController | null;
  cancelRequested: boolean;
  rendering: { round: number; value: Rendering } | null;
  // The index of the step being run, while one runs.
  current: number | null;
  // Rounds whose step that restarts the hosts has begun to act.
  restartedRounds: Set<number>;
  restarting: string[];
  // A disruptive or destructive step has started: the plan can no longer be replaced.
  committed: boolean;
}

interface JournaledOperation {
  operationId: string;
  planId: string;
  started: Set<string>;
  finished: Set<string>;
  failed: Map<string, string>;
  approved: Set<string>;
  outcome: "done" | "failed" | "cancelled" | null;
}

export class OperationEngine {
  readonly #ctx: NetworkContext;
  readonly #events: EngineEvents;
  readonly #probeTimeoutMs: number;
  readonly #keepPlans: number;
  readonly #stateFile: StateFile;
  readonly #plansFile: JsonFile<PlansFile>;
  readonly #journal: JournalWriter;
  #state: NetworkState | null;
  #records: PlanRecord[];
  #current: Operation | null = null;
  #dockerMiB: number | null = null;
  // The daemon is stopping: the running step is abandoned, and the operation resumes on the next start.
  #closing = false;

  private constructor(
    ctx: NetworkContext,
    events: EngineEvents,
    journal: JournalWriter,
    state: NetworkState | null,
    records: PlanRecord[],
    options: EngineOptions,
  ) {
    this.#ctx = ctx;
    this.#events = events;
    this.#journal = journal;
    this.#state = state;
    this.#records = records;
    this.#probeTimeoutMs = options.probeTimeoutMs ?? 30_000;
    this.#keepPlans = options.keepPlans ?? 50;
    this.#stateFile = new StateFile(ctx.network.state);
    this.#plansFile = new JsonFile(ctx.network.plans, PlansFileSchema, PRIVATE_FILE_MODE);
  }

  // Loads state, plans, and the journal, and resumes an operation the daemon was running when it
  // stopped. A plan that had not committed to anything is cancelled instead when the spec on disk
  // has a different revision now.
  static async open(ctx: NetworkContext, events: EngineEvents, options: EngineOptions & { specRevision: string | null }): Promise<OperationEngine> {
    const state = await new StateFile(ctx.network.state).read();
    const records = await loadRecords(ctx);
    const journal = await JournalWriter.open(ctx.network.journal);
    const engine = new OperationEngine(ctx, events, journal, state, records, options);
    await engine.#resume(options.specRevision);
    return engine;
  }

  get state(): NetworkState | null {
    return this.#state;
  }

  get dockerMiB(): number | null {
    return this.#dockerMiB;
  }

  // Newest first.
  plans(): Plan[] {
    return this.#records.map((record) => structuredClone(record.plan)).reverse();
  }

  plan(id: string): Plan | null {
    const record = this.#records.find((item) => item.plan.id === id);
    return record === undefined ? null : structuredClone(record.plan);
  }

  // The plan that last brought the network to the spec revision state says it runs.
  appliedRecord(): PlanRecord | null {
    const revision = this.#state?.appliedSpecRevision;
    if (revision === undefined || revision === null) return null;
    return [...this.#records].reverse().find((record) => record.plan.state === "done" && record.plan.specRevision === revision) ?? null;
  }

  record(id: string): PlanRecord | null {
    return this.#records.find((item) => item.plan.id === id) ?? null;
  }

  // The plan that is not finished yet, if any.
  open(): PlanRecord | null {
    const op = this.#current;
    return op !== null && !isFinal(op.record.plan) ? op.record : null;
  }

  activity(): Activity {
    const op = this.#current;
    if (op === null) return { planId: null, running: false, adds: [], removes: [], restarting: [], failed: {}, applyFailed: false };
    const plan = op.record.plan;
    const final = isFinal(plan);
    const failedSteps = plan.state === "failed" ? plan.steps.filter((step) => step.state === "failed") : [];
    // A unit is being added or removed while the plan runs and some step of it is not done yet.
    const unfinished = (unit: string): boolean => plan.steps.some((step) => step.unit === unit && step.state !== "done");
    return {
      planId: plan.id,
      running: op.running && plan.state === "running",
      adds: final ? [] : plan.adds.filter(unfinished),
      removes: final ? [] : plan.removes.filter(unfinished),
      restarting: final ? [] : [...op.restarting],
      failed: Object.fromEntries(failedSteps.filter((step) => step.unit !== null).map((step) => [step.unit, step.detail ?? "a step failed"])),
      applyFailed: failedSteps.some((step) => op.program.find((item) => item.id === step.id)?.phase === "apply"),
    };
  }

  // Starts running a new plan. Any open plan must have been replaced or finished first.
  async submit(record: PlanRecord): Promise<Plan> {
    if (this.open() !== null) throw new ServiceError("busy", `plan ${this.open()?.plan.id} is not finished`);
    const plan = record.plan;
    this.#records.push(record);
    if (plan.steps.length === 0) {
      plan.state = "done";
      if (this.#state !== null) {
        this.#state.appliedSpecRevision = plan.specRevision;
        await this.#saveState();
      }
      await this.#savePlans();
      this.#events.plan(structuredClone(plan));
      return structuredClone(plan);
    }
    if (this.#state === null) {
      const network = record.decisions.network;
      if (network === null) throw new ServiceError("internal", "a plan for a network that does not exist yet must create it");
      this.#state = {
        stateVersion: 1,
        instanceId: network.instanceId,
        createdAt: network.createdAt,
        appliedSpecRevision: null,
        units: {},
        departed: [],
        ready: null,
      };
      await this.#saveState();
    }
    record.operationId = this.#ctx.newId("op");
    const op = this.#operation(
      record,
      buildProgram(
        this.#ctx,
        record.spec,
        record.decisions,
        this.#hooks(() => op),
      ),
    );
    // The record is on disk before the journal names it, so a resume always finds it.
    await this.#savePlans();
    await this.#append({ event: "operation-started", planId: plan.id, specRevision: plan.specRevision }, op);
    this.#current = op;
    this.#start(op);
    return structuredClone(plan);
  }

  async approve(planId: string, approval: Approval): Promise<Plan> {
    const op = this.#openOperation(planId);
    const plan = op.record.plan;
    if (approval.specRevision !== plan.specRevision) {
      throw new ServiceError("stale-revision", `plan ${planId} was made for spec revision ${plan.specRevision}, not ${approval.specRevision}`);
    }
    const problems: string[] = [];
    for (const stepId of approval.steps) {
      const index = op.program.findIndex((step) => step.id === stepId);
      const step = plan.steps[index];
      if (index === -1 || step === undefined) problems.push(`plan ${planId} has no step "${stepId}"`);
      else if (step.state === "done" || step.state === "cancelled") problems.push(`step "${stepId}" is ${step.state}`);
      else if (step.class === "safe" && step.state !== "uncertain") problems.push(`step "${stepId}" is safe and needs no approval`);
    }
    if (problems.length > 0) throw new ServiceError("invalid-request", problems.join("; "), { problems });
    // A plan that deletes data is approved as a whole: an approval names every step that waits for
    // one, up to and including the last step that deletes. Otherwise a removal could start and then
    // stop, half done, at a step nobody approved, where it can be neither cancelled nor finished.
    const named = new Set([...approval.steps, ...op.approved]);
    const waiting = plan.steps.filter((step) => step.state === "awaiting-approval" || step.state === "uncertain");
    const lastDestructive = waiting.map((step) => step.class).lastIndexOf("destructive");
    const missing = waiting.slice(0, lastDestructive + 1).filter((step) => !named.has(step.id));
    if (missing.length > 0) {
      throw new ServiceError(
        "invalid-request",
        `plan ${planId} deletes data, so an approval must name every step that waits, up to the last one that deletes. Missing: ${missing.map((step) => step.id).join(", ")}`,
        { missing: missing.map((step) => step.id) },
      );
    }
    await this.#append({ event: "approved", planId, steps: [...approval.steps], specRevision: approval.specRevision }, op);
    for (const stepId of approval.steps) {
      op.approved.add(stepId);
      if (!op.record.approved.includes(stepId)) op.record.approved.push(stepId);
      const step = plan.steps[op.program.findIndex((item) => item.id === stepId)];
      if (step === undefined) continue;
      // Approving an uncertain step runs it again.
      if (step.state === "uncertain") op.inFlight.delete(stepId);
      if (step.state === "awaiting-approval" || step.state === "uncertain") step.state = "pending";
    }
    await this.#savePlans();
    this.#events.plan(structuredClone(plan));
    this.#start(op);
    return structuredClone(plan);
  }

  // A decision on a step that ended uncertain (model plan.ts STEP_DECISIONS): run it again, record
  // it as done, or reset its unit's seed records and cancel the plan.
  async decide(planId: string, stepId: string, decision: Decision): Promise<Plan> {
    const op = this.#openOperation(planId);
    const plan = op.record.plan;
    if (decision.specRevision !== plan.specRevision) {
      throw new ServiceError("stale-revision", `plan ${planId} was made for spec revision ${plan.specRevision}, not ${decision.specRevision}`);
    }
    const index = op.program.findIndex((step) => step.id === stepId);
    const planStep = plan.steps[index];
    const step = op.program[index];
    if (planStep === undefined || step === undefined) throw new ServiceError("not-found", `plan ${planId} has no step "${stepId}"`);
    if (planStep.state !== "uncertain")
      throw new ServiceError("invalid-request", `step "${stepId}" is ${planStep.state}. Only an uncertain step takes a decision`);
    switch (decision.decision) {
      case "rerun":
        return this.approve(planId, { specRevision: decision.specRevision, steps: [stepId] });
      case "mark-done": {
        await this.#append({ event: "step-finished", stepId }, op);
        op.inFlight.delete(stepId);
        planStep.state = "done";
        planStep.detail = "marked done by the user";
        await this.#saveState();
        await this.#savePlans();
        this.#events.plan(structuredClone(plan));
        this.#start(op);
        return structuredClone(plan);
      }
      case "reset": {
        if (step.unit === null) throw new ServiceError("invalid-request", `step "${stepId}" belongs to no unit, so there is nothing to reset`);
        this.#refuseIfCarrying(op);
        const unit = this.#state?.units[step.unit];
        if (unit !== undefined) unit.seed = {};
        planStep.detail = `reset by the user: ${step.unit}'s seed is applied from the start by the next plan`;
        await this.#finish(op, "cancelled");
        return structuredClone(plan);
      }
    }
  }

  // Stops the plan after the step that is running, which is aborted. A removal that has condemned
  // its unit is carried to completion, so such a plan cannot be cancelled.
  // A restart of the hosts that is running is not aborted, because Compose stopped halfway leaves
  // them half recreated: the plan stops once it finishes. Without `wait`, cancel then returns at
  // once, with the restart step saying so.
  async cancel(planId: string, options: { wait?: boolean } = {}): Promise<Plan> {
    const op = this.#openOperation(planId);
    this.#refuseIfCarrying(op);
    op.cancelRequested = true;
    const current = op.current === null ? undefined : op.program[op.current];
    if (op.running && current?.def.restartsHosts === true) {
      const step = op.record.plan.steps[op.current ?? -1];
      if (step !== undefined) step.detail = "cancel requested: the restart of the hosts is finished first, then the plan stops";
      this.#events.plan(structuredClone(op.record.plan));
      if (options.wait !== true) return structuredClone(op.record.plan);
    } else {
      op.abort?.abort(new CancelledError());
    }
    if (op.running) await op.loop;
    if (!isFinal(op.record.plan)) await this.#finish(op, "cancelled");
    return structuredClone(op.record.plan);
  }

  // A removal that has condemned its unit is carried to completion: it is neither cancelled nor reset.
  #refuseIfCarrying(op: Operation): void {
    const condemned = op.program.filter((step, index) => step.phase === "condemn" && op.record.plan.steps[index]?.state === "done").map((step) => step.unit);
    if (condemned.length > 0) {
      throw new ServiceError("busy", `the removal of ${condemned.join(", ")} has started and is carried to completion`);
    }
  }

  // Whether a new plan may replace the open one: it has not committed to a disruptive or destructive
  // step. A start or restart of the hosts that is running is never aborted (see cancel), so unless
  // the new plan waits for it to finish, as a stop does, the open plan is not replaceable meanwhile
  // either, even a first start, whose start of the hosts is safe.
  replaceable(options: { wait?: boolean } = {}): boolean {
    const op = this.#current;
    if (op === null || isFinal(op.record.plan)) return true;
    if (op.committed) return false;
    return options.wait === true || !startingHosts(op);
  }

  // Cancels the open plan so a new one can take its place, when it is replaceable. With `wait`, a
  // start or restart of the hosts it is running finishes first, and the open plan stops then.
  // Otherwise the new plan is refused as busy, and the open plan goes on untouched. Returns the
  // replaced plan's record.
  async replaceOpen(options: { wait?: boolean } = {}): Promise<PlanRecord | null> {
    const op = this.#current;
    if (op === null || isFinal(op.record.plan)) return null;
    if (op.committed) throw new ServiceError("busy", `plan ${op.record.plan.id} is in progress. Wait for it to finish, or cancel it`);
    if (!this.replaceable(options)) {
      throw new ServiceError("busy", `plan ${op.record.plan.id} is starting the shared processes. Wait for it to finish, or cancel it`);
    }
    await this.cancel(op.record.plan.id, { wait: options.wait === true });
    return op.record;
  }

  // Resolves when the open plan stops running: finished, or waiting for approval.
  async idle(): Promise<void> {
    while (this.#current?.running === true) await this.#current.loop;
  }

  async close(): Promise<void> {
    this.#closing = true;
    const op = this.#current;
    if (op?.running === true) {
      // The daemon is stopping, not the user cancelling: the operation resumes on the next start.
      op.abort?.abort(new CancelledError());
      await op.loop.catch(() => undefined);
    }
    await this.#journal.close();
  }

  // -------------------------------------------------------------------------------------------
  // Running

  #operation(record: PlanRecord, program: ProgramStep[]): Operation {
    const ids = program.map((step) => step.id);
    const recorded = record.plan.steps.map((step) => step.id);
    if (canonicalJson(ids) !== canonicalJson(recorded)) {
      throw new ServiceError("internal", `the steps of plan ${record.plan.id} cannot be rebuilt: the unit kinds or the layout changed`);
    }
    return {
      record,
      program,
      approved: new Set(record.approved),
      inFlight: new Set(),
      running: false,
      rerun: false,
      loop: Promise.resolve(),
      abort: null,
      cancelRequested: false,
      rendering: null,
      current: null,
      restartedRounds: new Set(),
      restarting: [],
      committed: false,
    };
  }

  #hooks(op: () => Operation): RunHooks {
    return {
      rendering: () => op().rendering?.value ?? null,
      preflighted: (result) => {
        this.#dockerMiB = result.dockerMiB;
      },
    };
  }

  #start(op: Operation): void {
    if (op.running) {
      op.rerun = true;
      return;
    }
    op.running = true;
    op.loop = (async () => {
      do {
        op.rerun = false;
        await this.#run(op);
      } while (op.rerun && !isFinal(op.record.plan) && !this.#closing);
    })().finally(() => {
      op.running = false;
      this.#events.changed();
    });
  }

  async #run(op: Operation): Promise<void> {
    const plan = op.record.plan;
    try {
      for (let index = 0; index < op.program.length; index++) {
        const step = op.program[index];
        const planStep = plan.steps[index];
        if (step === undefined || planStep === undefined || planStep.state === "done") continue;
        if (this.#closing) return;
        if (op.cancelRequested) break;
        const needsApproval = step.class !== "safe" || planStep.state === "uncertain";
        if (needsApproval && !op.approved.has(step.id)) {
          if (planStep.state !== "uncertain") planStep.state = "awaiting-approval";
          plan.state = "awaiting-approval";
          await this.#savePlans();
          this.#events.plan(structuredClone(plan));
          return;
        }
        if (plan.state !== "running") plan.state = "running";
        const outcome = await this.#runStep(op, index);
        if (outcome === "done") continue;
        if (outcome === "stopped") return;
        if (outcome === "cancelled") break;
        if (outcome === "uncertain") {
          plan.state = "awaiting-approval";
          await this.#savePlans();
          this.#events.plan(structuredClone(plan));
          return;
        }
        await this.#fail(op, index);
        return;
      }
      await this.#finish(op, op.cancelRequested ? "cancelled" : "done");
    } catch (error) {
      if (this.#closing) return;
      // Something outside any step broke, such as the journal. The operation cannot go on safely.
      this.#ctx.log(`plan ${plan.id} stopped: ${messageOf(error)}`);
      if (!isFinal(plan))
        await this.#finish(op, "failed").catch((finishError: unknown) =>
          this.#ctx.log(`could not record the end of plan ${plan.id}: ${messageOf(finishError)}`),
        );
    }
  }

  async #runStep(op: Operation, index: number): Promise<Outcome> {
    const step = op.program[index] as ProgramStep;
    const planStep = op.record.plan.steps[index] as PlanStep;
    const resumed = op.inFlight.delete(step.id);
    if (step.class !== "safe") op.committed = true;

    await this.#append({ event: "step-started", stepId: step.id }, op);
    planStep.state = "running";
    planStep.detail = null;
    planStep.startedAt = this.#ctx.now().toISOString();
    planStep.progress = null;
    if (step.restart) op.restarting = [...(op.record.decisions.rounds[step.round ?? 0]?.cost.restarts ?? [])];
    this.#events.plan(structuredClone(op.record.plan));
    this.#events.changed();

    const controller = new AbortController();
    op.abort = controller;
    op.current = index;
    try {
      if ((step.phase === "apply" || step.phase === "settle" || step.phase === "release") && step.round !== null) this.#renderRound(op, step.round);
      const contextFor = this.#contexts(op, step.phase === "apply" || step.phase === "settle" || step.phase === "release", planStep);
      const before = await this.#probe(step.def, contextFor, controller.signal);
      if (before === "unknown" && resumed && !step.repeatable) {
        planStep.state = "uncertain";
        planStep.detail = "the daemon stopped while this step ran, and its probe cannot tell whether it finished. Approve it to run it again";
        return "uncertain";
      }
      if (before !== "done") {
        if (step.hostsStep && step.round !== null) op.restartedRounds.add(step.round);
        await withDeadline(step.def.act(contextFor(controller.signal, Date.now() + step.def.deadlineMs)), step.def.deadlineMs, controller);
        const after = await this.#probe(step.def, contextFor, controller.signal);
        if (after === "not-done") throw new Error("the step ran, but its effect is not there");
      }
    } catch (error) {
      if (this.#closing) return "stopped";
      if (op.cancelRequested) {
        planStep.state = "cancelled";
        return "cancelled";
      }
      planStep.state = "failed";
      planStep.detail = messageOf(error);
      await this.#append({ event: "step-failed", stepId: step.id, error: planStep.detail }, op);
      return "failed";
    } finally {
      op.abort = null;
      op.current = null;
      planStep.progress = null;
    }

    planStep.state = "done";
    this.#afterStep(op, index);
    await this.#saveState();
    if (step.phase === "create" || step.phase === "forget") await this.#syncLock(op.record.spec);
    await this.#append({ event: "step-finished", stepId: step.id }, op);
    await this.#savePlans();
    this.#events.plan(structuredClone(op.record.plan));
    this.#events.changed();
    return "done";
  }

  // After the last apply step of a round, the hosts are ready with that configuration. This is the
  // only place state.ready is written for a round: a layout's steps leave it to the engine.
  #afterStep(op: Operation, index: number): void {
    const step = op.program[index] as ProgramStep;
    if (step.phase !== "apply") return;
    let lastApply = -1;
    op.program.forEach((item, position) => {
      if (item.phase === "apply" && item.round === step.round) lastApply = position;
    });
    if (index !== lastApply || op.rendering === null || this.#state === null) return;
    this.#state.ready = { configHash: op.rendering.value.layout.configHash, units: [...op.rendering.value.units], at: this.#ctx.now().toISOString() };
    op.restarting = [];
  }

  async #probe(def: StepDef, contextFor: ContextFor, parent: AbortSignal): Promise<"done" | "not-done" | "unknown"> {
    const timeoutMs = Math.min(this.#probeTimeoutMs, def.deadlineMs);
    const signal = AbortSignal.any([parent, AbortSignal.timeout(timeoutMs)]);
    try {
      return await raceAbort(def.probe(contextFor(signal, Date.now() + timeoutMs)), signal);
    } catch (error) {
      if (parent.aborted) throw error;
      // A probe that cannot answer reports unknown, never not-done.
      return "unknown";
    }
  }

  // Contexts for one step: each probe and the act get their own signal and deadline, which the
  // driver passes on to every Docker call.
  // Rollback steps are not steps of the plan, so they have no plan step to report progress on.
  #contexts(op: Operation, withRendering: boolean, planStep: PlanStep | null = null): ContextFor {
    return (signal, deadlineAt) => this.#stepContext(op, signal, deadlineAt, withRendering, planStep);
  }

  #stepContext(op: Operation, signal: AbortSignal, deadlineAt: number, withRendering: boolean, planStep: PlanStep | null): StepContext {
    const state = this.#state;
    if (state === null) throw new ServiceError("internal", "no state to run a step against");
    return {
      spec: op.record.spec,
      specDir: dirname(this.#ctx.project.spec),
      stack: this.#ctx.stack.manifest,
      state,
      rendered: withRendering ? (op.rendering?.value.layout ?? null) : null,
      driver: boundDriver(this.#ctx.driver, signal, deadlineAt),
      nodes: this.#ctx.nodes,
      journal: { append: (entry: JournalEntry) => this.#journal.append(entry) },
      operationId: op.record.operationId ?? "",
      signal,
      log: (message) => this.#ctx.log(`[${op.record.plan.id}] ${message}`),
      // Published only when it changes, and only while the step runs: a probe that says it after
      // the step ended is dropped.
      progress: (message) => {
        if (planStep === null || planStep.state !== "running" || planStep.progress === message || signal.aborted) return;
        planStep.progress = message;
        this.#events.plan(structuredClone(op.record.plan));
      },
    };
  }

  // Renders what a round brings the hosts to, from the working state: every unit that should run or
  // be offline (an offline unit stays in the configuration, disconnected), is not condemned, has its
  // onboarding secret when it needs one, and does not join in a later round.
  #renderRound(op: Operation, round: number): void {
    if (op.rendering?.round === round) return;
    const state = this.#state;
    if (state === null) throw new ServiceError("internal", "no state to render");
    const spec = op.record.spec;
    const later = new Set(op.record.decisions.rounds.slice(round + 1).flatMap((item) => item.joins));
    const inSpec = new Set(spec.units.map((unit) => unit.id));
    const ids = [...spec.units.map((unit) => unit.id), ...Object.keys(state.units).filter((id) => !inSpec.has(id))];
    const refs = ids
      .filter((id) => {
        const unit = state.units[id];
        return (
          unit !== undefined &&
          unit.condemned === undefined &&
          unit.intent !== "stopped" &&
          !later.has(id) &&
          (!needsOnboardingSecret(unit.kind) || unit.onboardingSecret !== undefined)
        );
      })
      .map((id) => refOf(state, id))
      .filter((ref): ref is UnitRef => ref !== null);
    const rendering = render(this.#ctx, spec, refs, state.instanceId);
    if (rendering.layout.problems.length > 0) throw new Error(`the configuration is not valid: ${rendering.layout.problems.join("; ")}`);
    op.rendering = { round, value: rendering };
  }

  // A step failed. An apply step's failure condemns the units that were joining and applies the
  // configuration that last became ready again (PLAN.md section 6.2, spike F15).
  // An apply step failed. What follows depends on what happened to the hosts:
  // - The round had not restarted them yet (pre-flight, writing or checking the configuration,
  //   databases): they still run what they ran. Nothing is rolled back or condemned.
  // - Docker cannot say: nothing is rolled back or condemned; status shows unknown.
  // - A host crashed, exiting with a code other than 0 or 143: the joining validators are condemned
  //   and the configuration that last became ready is applied again (spike F15).
  // - The hosts were stopped from outside, every one exiting with 0 or 143, as when Docker restarts:
  //   nothing is rolled back or condemned; the next plan starts them.
  // - Otherwise, such as hosts that run but are not ready in time: the configuration that last
  //   became ready is applied again, and nothing is condemned.
  async #fail(op: Operation, index: number): Promise<void> {
    const step = op.program[index] as ProgramStep;
    const planStep = op.record.plan.steps[index] as PlanStep;
    if (step.phase === "apply" && step.round !== null) {
      const reason = planStep.detail ?? "an apply step failed";
      let outcome: string;
      if (!op.restartedRounds.has(step.round)) {
        outcome = "The hosts had not been restarted, so they run what they ran before: nothing was rolled back, and no unit was condemned.";
      } else {
        const hosts = await this.#hostsAfterFailure(op);
        if (hosts === "unknown") outcome = "Docker cannot be asked what the hosts do now: nothing was rolled back, and no unit was condemned.";
        else if (hosts === "stopped")
          outcome =
            "The hosts were stopped from outside, not crashed, as when Docker restarts: nothing was rolled back, and no unit was condemned. A new plan starts them.";
        else outcome = await this.#rollback(op, step.round, reason, hosts === "crashed");
      }
      planStep.detail = `${reason}. ${outcome}`;
    }
    await this.#finish(op, "failed");
  }

  // How the hosts of the configuration that failed ended up. A container that exited with 0 or 143
  // was stopped; any other exit code is a crash.
  async #hostsAfterFailure(op: Operation): Promise<"crashed" | "stopped" | "other" | "unknown"> {
    const projects = op.rendering?.value.layout.projects ?? [];
    try {
      const containers = (await Promise.all(projects.map((project) => this.#ctx.driver.snapshot(project.project, STATUS_CALL)))).flat();
      const down = containers.filter((container) => container.state !== "running");
      if (down.some((container) => container.exitCode !== 0 && container.exitCode !== 143)) return "crashed";
      if (containers.length > 0 && down.length === containers.length) return "stopped";
      return "other";
    } catch {
      return "unknown";
    }
  }

  async #rollback(op: Operation, round: number, reason: string, condemn: boolean): Promise<string> {
    const state = this.#state;
    if (state === null) return "Nothing to roll back.";
    const failedHash = op.rendering?.value.layout.configHash ?? null;
    const joining = (op.record.decisions.rounds[round]?.joins ?? []).filter((id) => {
      const unit = state.units[id];
      return condemn && unit !== undefined && needsOnboardingSecret(unit.kind) && unit.condemned === undefined && !(state.ready?.units ?? []).includes(id);
    });
    const at = this.#ctx.now().toISOString();
    for (const id of joining) {
      const unit = state.units[id];
      if (unit === undefined) continue;
      await this.#append({ event: "condemned", unit: id, instanceId: unit.instanceId, reason: "rollback" }, op);
      unit.condemned = { at, operationId: op.record.operationId ?? "" };
    }
    await this.#saveState();
    const condemnedText =
      joining.length > 0 ? ` ${joining.join(", ")} ${joining.length === 1 ? "was" : "were"} condemned and will be removed when approved.` : "";

    const ready = state.ready;
    if (ready === null) return `Nothing became ready before, so there is nothing to roll back to.${condemnedText}`;
    if (ready.configHash === failedHash) return `The configuration that failed is the one that last became ready.${condemnedText}`;
    let target: Rendering | null;
    try {
      target = renderReady(this.#ctx, op.record.spec, state);
    } catch (error) {
      return `Could not render the configuration that last became ready: ${messageOf(error)}.${condemnedText}`;
    }
    if (target === null) return `Nothing to roll back to.${condemnedText}`;
    const failed = op.rendering?.value.layout ?? null;
    op.rendering = { round: -1, value: target };
    op.restarting = [...this.#ctx.layout.classify(failed, target.layout).restarts];
    this.#events.changed();
    for (const def of this.#ctx.layout.apply()) {
      const stepId = `rollback/${def.id}`;
      const controller = new AbortController();
      op.abort = controller;
      try {
        await this.#append({ event: "step-started", stepId }, op);
        const contextFor = this.#contexts(op, true);
        if ((await this.#probe(def, contextFor, controller.signal)) !== "done") {
          await withDeadline(def.act(contextFor(controller.signal, Date.now() + def.deadlineMs)), def.deadlineMs, controller);
          if ((await this.#probe(def, contextFor, controller.signal)) === "not-done") throw new Error("the step ran, but its effect is not there");
        }
        await this.#append({ event: "step-finished", stepId }, op);
      } catch (error) {
        // The daemon is stopping: the failure is handled again when the operation resumes.
        if (this.#closing) throw error;
        await this.#append({ event: "step-failed", stepId, error: messageOf(error) }, op).catch(() => undefined);
        op.restarting = [];
        return `Rolling back to configuration ${ready.configHash} failed at ${def.title}: ${messageOf(error)}.${condemnedText}`;
      } finally {
        op.abort = null;
      }
    }
    op.restarting = [];
    // The engine alone records what became ready. Rendered again from the same units, the
    // configuration is usually the one recorded; when it is not, the new one is what runs now.
    if (target.layout.configHash !== ready.configHash) {
      state.ready = { configHash: target.layout.configHash, units: [...target.units], at: this.#ctx.now().toISOString() };
      await this.#saveState();
    }
    await this.#append({ event: "rolled-back", toConfigHash: ready.configHash, reason }, op);
    const offlineText = await this.#offlineAgain(op, target.units);
    return `Rolled back to configuration ${ready.configHash}, the last that became ready.${condemnedText}${offlineText}`;
  }

  // The restart of a rollback connected every participant again: units whose intent is offline are
  // disconnected again with their kind's offline steps, journaled like the rollback's own. Returns
  // what the plan's failure should say about it.
  async #offlineAgain(op: Operation, included: string[]): Promise<string> {
    const state = this.#state;
    if (state === null) return "";
    const failed: string[] = [];
    for (const id of included) {
      const unit = state.units[id];
      if (unit === undefined || unit.intent !== "offline" || unit.condemned !== undefined) continue;
      let defs: StepDef[];
      try {
        defs = kindOf(this.#ctx.kinds, unit.kind).connectivity?.("offline", unitSpecOf(op.record.spec, id, unit.kind)) ?? [];
      } catch {
        continue;
      }
      for (const def of defs) {
        const stepId = `rollback/${unitStepId(id, def.id)}`;
        const controller = new AbortController();
        op.abort = controller;
        try {
          await this.#append({ event: "step-started", stepId }, op);
          const contextFor = this.#contexts(op, false);
          if ((await this.#probe(def, contextFor, controller.signal)) !== "done") {
            await withDeadline(def.act(contextFor(controller.signal, Date.now() + def.deadlineMs)), def.deadlineMs, controller);
            if ((await this.#probe(def, contextFor, controller.signal)) === "not-done") throw new Error("the step ran, but its effect is not there");
          }
          await this.#append({ event: "step-finished", stepId }, op);
        } catch (error) {
          if (this.#closing) throw error;
          await this.#append({ event: "step-failed", stepId, error: messageOf(error) }, op).catch(() => undefined);
          failed.push(`${id} (${messageOf(error)})`);
          break;
        } finally {
          op.abort = null;
        }
      }
    }
    return failed.length > 0
      ? ` The restart connected ${failed.join(", ")} again, and taking ${failed.length === 1 ? "it" : "them"} offline again failed.`
      : "";
  }

  async #finish(op: Operation, outcome: "done" | "failed" | "cancelled"): Promise<void> {
    const plan = op.record.plan;
    plan.state = outcome;
    for (const step of plan.steps) {
      if (step.state !== "done" && step.state !== "failed") step.state = "cancelled";
    }
    op.restarting = [];
    if (outcome === "done" && this.#state !== null) this.#state.appliedSpecRevision = plan.specRevision;
    // A destroyed network is forgotten, as if it had never been created: the next plan creates a new
    // one, with a new instance id and new keys. Only once Docker holds nothing of it.
    if (outcome === "done" && op.record.decisions.destroy === true) {
      this.#state = null;
      await this.#stateFile.remove();
    }
    await this.#saveState();
    await this.#append({ event: "operation-finished", state: outcome }, op);
    await this.#savePlans();
    this.#events.plan(structuredClone(plan));
    this.#events.changed();
  }

  #openOperation(planId: string): Operation {
    const record = this.#records.find((item) => item.plan.id === planId);
    if (record === undefined) throw new ServiceError("not-found", `no plan ${planId}`);
    if (isFinal(record.plan)) throw new ServiceError("invalid-request", `plan ${planId} is ${record.plan.state}`);
    const op = this.#current;
    if (op === null || op.record !== record) throw new ServiceError("invalid-request", `plan ${planId} is not the open plan`);
    return op;
  }

  // -------------------------------------------------------------------------------------------
  // Files

  async #append(entry: DistributiveOmit<JournalEntry, "at" | "operationId">, op: Operation): Promise<void> {
    await this.#journal.append({ ...entry, at: this.#ctx.now().toISOString(), operationId: op.record.operationId ?? "" } as JournalEntry);
  }

  async #saveState(): Promise<void> {
    if (this.#state !== null) await this.#stateFile.write(this.#state);
  }

  async #savePlans(): Promise<void> {
    const open = this.#records.filter((record) => !isFinal(record.plan));
    const finished = this.#records.filter((record) => isFinal(record.plan)).slice(-this.#keepPlans);
    const kept = this.#records.filter((record) => open.includes(record) || finished.includes(record));
    this.#records = kept;
    await this.#plansFile.write({ plansVersion: 1, plans: kept });
  }

  // Port blocks go into the lock, so endpoints are the same on every machine (PLAN.md section 6.5).
  // A block stays while state knows its unit, or while the spec still names it.
  async #syncLock(spec: NetworkSpec): Promise<void> {
    const state = this.#state;
    if (state === null) return;
    const inSpec = new Set(spec.units.map((unit) => unit.id));
    await updateLock(this.#ctx, (lock) => {
      const blocks: Record<string, number> = {};
      for (const [id, block] of Object.entries(lock.portBlocks)) if (inSpec.has(id)) blocks[id] = block;
      for (const [id, unit] of Object.entries(state.units)) blocks[id] = unit.block;
      return { ...lock, portBlocks: blocks };
    });
  }

  // -------------------------------------------------------------------------------------------
  // Resuming

  async #resume(specRevision: string | null): Promise<void> {
    const read = await readJournal(this.#ctx.network.journal);
    for (const problem of read.problems) this.#ctx.log(`journal line ${problem.line} skipped: ${problem.message}`);
    const operations = journaledOperations(read.entries);

    // Plans the journal finished, but whose record was not saved before the daemon stopped.
    for (const record of this.#records) {
      if (isFinal(record.plan)) continue;
      const journaled = record.operationId === null ? undefined : operations.get(record.operationId);
      if (journaled === undefined || journaled.outcome !== null) {
        record.plan.state = journaled?.outcome ?? "cancelled";
        for (const step of record.plan.steps) if (step.state !== "done" && step.state !== "failed") step.state = "cancelled";
      }
    }

    const unfinished = [...operations.values()].filter((operation) => operation.outcome === null);
    const latest = unfinished.pop();
    for (const stale of unfinished) {
      await this.#journal.append({ at: this.#ctx.now().toISOString(), operationId: stale.operationId, event: "operation-finished", state: "failed" });
    }
    if (latest === undefined) {
      await this.#savePlans();
      return;
    }
    const record = this.#records.find((item) => item.operationId === latest.operationId);
    const finishOrphan = async (why: string): Promise<void> => {
      this.#ctx.log(`operation ${latest.operationId} cannot resume: ${why}`);
      await this.#journal.append({ at: this.#ctx.now().toISOString(), operationId: latest.operationId, event: "operation-finished", state: "failed" });
      await this.#savePlans();
    };
    if (record === undefined || this.#state === null) {
      await finishOrphan(record === undefined ? "its plan is not in plans.json" : "state.json is missing");
      return;
    }
    if (isFinal(record.plan)) {
      await this.#journal.append({
        at: this.#ctx.now().toISOString(),
        operationId: latest.operationId,
        event: "operation-finished",
        state: record.plan.state as "done" | "failed" | "cancelled",
      });
      return;
    }
    let op: Operation;
    try {
      op = this.#operation(
        record,
        buildProgram(
          this.#ctx,
          record.spec,
          record.decisions,
          this.#hooks(() => op),
        ),
      );
    } catch (error) {
      record.plan.state = "failed";
      await finishOrphan(messageOf(error));
      return;
    }
    let failedIndex = -1;
    op.program.forEach((step, index) => {
      const planStep = record.plan.steps[index] as PlanStep;
      if (latest.approved.has(step.id)) op.approved.add(step.id);
      if (latest.finished.has(step.id)) planStep.state = "done";
      else if (latest.failed.has(step.id)) {
        planStep.state = "failed";
        planStep.detail = latest.failed.get(step.id) ?? null;
        if (failedIndex === -1) failedIndex = index;
      } else if (latest.started.has(step.id)) op.inFlight.add(step.id);
      if (latest.started.has(step.id) && step.class !== "safe") op.committed = true;
      if (latest.started.has(step.id) && step.hostsStep && step.round !== null) op.restartedRounds.add(step.round);
    });
    // The hosts may have changed while the daemon was down, Docker restarting with it: the round in
    // progress probes its finished apply steps again instead of trusting the journal.
    const firstOpen = op.program.findIndex((_step, index) => record.plan.steps[index]?.state !== "done");
    const openRound = firstOpen === -1 ? null : (op.program[firstOpen]?.round ?? null);
    if (openRound !== null) {
      op.program.forEach((step, index) => {
        const planStep = record.plan.steps[index];
        if (step.phase === "apply" && step.round === openRound && planStep?.state === "done") planStep.state = "pending";
      });
    }
    record.approved = [...op.approved];
    this.#current = op;

    if (failedIndex !== -1) {
      // The daemon stopped while it handled a failure: handle it again. Rollback steps probe first.
      await this.#fail(op, failedIndex);
      return;
    }
    if (!op.committed && specRevision !== null && specRevision !== record.plan.specRevision) {
      this.#ctx.log(`plan ${record.plan.id} was made for another spec revision and had not started a disruptive step: cancelled`);
      await this.#finish(op, "cancelled");
      return;
    }
    this.#ctx.log(`resuming plan ${record.plan.id}, operation ${latest.operationId}`);
    this.#start(op);
  }
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

// The operation is running the step that starts or restarts the hosts.
function startingHosts(op: Operation): boolean {
  return op.running && op.current !== null && op.program[op.current]?.def.restartsHosts === true;
}

function journaledOperations(entries: JournalEntry[]): Map<string, JournaledOperation> {
  const operations = new Map<string, JournaledOperation>();
  for (const entry of entries) {
    let operation = operations.get(entry.operationId);
    if (entry.event === "operation-started") {
      operation = {
        operationId: entry.operationId,
        planId: entry.planId,
        started: new Set(),
        finished: new Set(),
        failed: new Map(),
        approved: new Set(),
        outcome: null,
      };
      operations.set(entry.operationId, operation);
      continue;
    }
    if (operation === undefined) continue;
    switch (entry.event) {
      case "approved":
        for (const step of entry.steps) operation.approved.add(step);
        break;
      case "step-started":
        operation.started.add(entry.stepId);
        operation.failed.delete(entry.stepId);
        break;
      case "step-finished":
        operation.finished.add(entry.stepId);
        break;
      case "step-failed":
        operation.failed.set(entry.stepId, entry.error);
        break;
      case "operation-finished":
        operation.outcome = entry.state;
        break;
      default:
        break;
    }
  }
  return operations;
}

async function loadRecords(ctx: NetworkContext): Promise<PlanRecord[]> {
  const file = new JsonFile(ctx.network.plans, PlansFileSchema, PRIVATE_FILE_MODE);
  let parsed;
  try {
    parsed = await file.read();
  } catch (error) {
    ctx.log(`plans.json cannot be read and is started again: ${messageOf(error)}`);
    return [];
  }
  const records: PlanRecord[] = [];
  for (const record of parsed?.plans ?? []) {
    const spec = parseSpec(record.spec);
    if (!spec.ok) {
      ctx.log(`plan ${record.plan.id} is dropped: its spec no longer parses`);
      continue;
    }
    records.push({ ...record, spec: spec.value });
  }
  return records;
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  // A step that ignores its signal keeps running in the background. Its result is dropped.
  promise.catch(() => undefined);
  if (signal.aborted) return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error("aborted"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason instanceof Error ? signal.reason : new Error("aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

async function withDeadline<T>(promise: Promise<T>, ms: number, controller: AbortController): Promise<T> {
  const timer = setTimeout(() => controller.abort(new DeadlineError(ms)), ms);
  try {
    return await raceAbort(promise, controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

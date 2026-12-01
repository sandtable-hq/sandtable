import { useEffect, useState, type ReactNode } from "react";
import type { MemoryEstimate, PlanStepState, StepClass } from "@sandtable/model";
import { Badge, StatusGlyph } from "./Badge.tsx";
import { Callout } from "./Callout.tsx";
import { cx } from "./cx.ts";
import { formatElapsed } from "./format.ts";
import { Icon } from "./Icon.tsx";
import { formatMiB } from "./memory.ts";
import { Meter } from "./Meter.tsx";
import {
  describeDoneRun,
  describeMemory,
  describeRestart,
  foldDoneSteps,
  presentClass,
  presentStepState,
  summarizeSteps,
  worstClass,
  type NumberedStep,
  type SharedRestart,
} from "./plan.ts";
import styles from "./PlanView.module.css";
import tones from "./tones.module.css";

/** A step as the view draws it. A model `PlanStep` is one. */
export interface PlanViewStep {
  id: string;
  class: StepClass;
  title: string;
  /** The unit the step acts on, if any. */
  unit?: string | null | undefined;
  interrupts?: string | null | undefined;
  loses?: string | null | undefined;
  state?: PlanStepState | undefined;
  /** Why the step failed, or why it is uncertain. */
  detail?: string | null | undefined;
  /** When it last started running. */
  startedAt?: string | null | undefined;
  /** While it runs: what it waits for or does now. */
  progress?: string | null | undefined;
}

/** The time now, ticking every second while `active`. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

export interface PlanViewProps {
  title: ReactNode;
  steps: readonly PlanViewStep[];
  /** Set when the plan restarts the shared processes. */
  restart?: SharedRestart | null | undefined;
  memory?: MemoryEstimate | null | undefined;
  /** Small print under the title, such as the spec revision. */
  meta?: ReactNode;
  /** Approve and cancel buttons. */
  actions?: ReactNode;
  /**
   * Folds each run of done steps into one line, such as "6 steps done", that opens to show them.
   * Steps that run, wait, failed, or are uncertain stay in view, with what they interrupt or lose.
   * For long plans while and after they run.
   */
  foldDone?: boolean | undefined;
}

/** The marker in the step's rail: its number, or a mark for a state that has one. The state badge carries the word. */
function StepMarker({ index, state }: { index: number; state: PlanStepState | undefined }) {
  const tone = state ? presentStepState(state).tone : "neutral";
  const mark =
    state === "done" ? (
      <Icon name="check" size={12} />
    ) : state === "running" ? (
      <StatusGlyph shape="spinner" />
    ) : state === "failed" ? (
      <Icon name="x" size={12} />
    ) : state === "uncertain" ? (
      <StatusGlyph shape="question" />
    ) : (
      <span>{index}</span>
    );
  return (
    <span className={cx(styles.marker, tones[tone], state && state !== "pending" && styles.markerToned)} aria-hidden="true">
      {mark}
    </span>
  );
}

/**
 * A plan before or while it runs: every step with its class (safe,
 * disruptive, destructive), what each one interrupts or loses, and whether
 * the shared processes restart (PLAN.md sections 6.7, 6.8, and 7.4).
 */
export function PlanView({ title, steps, restart, memory, meta, actions, foldDone = false }: PlanViewProps) {
  const [showDone, setShowDone] = useState(false);
  const worst = worstClass(steps);
  const worstPresentation = presentClass(worst);
  return (
    <div className={styles.plan}>
      <div className={styles.head}>
        <h3 className={styles.title}>{title}</h3>
        <Badge tone={worstPresentation.tone} title={worstPresentation.meaning}>
          {worstPresentation.label}
        </Badge>
      </div>
      {meta ? <div className={styles.meta}>{meta}</div> : null}

      {restart ? (
        <Callout tone="warn" title="Restarts the shared processes">
          {describeRestart(restart)}
        </Callout>
      ) : null}

      {memory ? (
        <div className={styles.memory}>
          <span>{describeMemory(memory)}</span>
          <Meter
            label="Estimated memory after the plan"
            value={memory.beforeMiB}
            projected={memory.afterMiB}
            max={memory.limitMiB}
            valueText={`${formatMiB(memory.afterMiB)} of ${formatMiB(memory.limitMiB)}`}
          />
        </div>
      ) : null}

      <ol className={styles.steps} aria-label="Steps">
        {(foldDone ? foldDoneSteps(steps) : steps.map((step, i) => ({ kind: "step" as const, step, number: i + 1 }))).map((row) =>
          row.kind === "step" ? (
            <Step key={row.step.id} step={row.step} number={row.number} />
          ) : (
            <DoneRun key={`done-${row.steps[0]?.step.id ?? ""}`} run={row.steps} open={showDone} onToggle={() => setShowDone((open) => !open)} />
          ),
        )}
      </ol>

      <p className={styles.summary}>
        {summarizeSteps(steps)} {worst === "safe" ? "Runs without approval." : "Disruptive and destructive steps wait for approval."}
      </p>

      {actions ? <div className={styles.actions}>{actions}</div> : null}
    </div>
  );
}

/** One step on the rail: its title and unit, class and state, and what it interrupts, loses, or why it failed. */
function Step({ step, number }: { step: PlanViewStep; number: number }) {
  const cls = presentClass(step.class);
  const state = step.state ? presentStepState(step.state) : null;
  const running = step.state === "running";
  const now = useNow(running);
  const started = step.startedAt ? Date.parse(step.startedAt) : Number.NaN;
  return (
    <li className={cx(styles.step, step.state === "running" && styles.current)}>
      <StepMarker index={number} state={step.state} />
      <div className={styles.stepMain}>
        <div className={styles.stepTitle}>
          <span>{step.title}</span>
          {step.unit ? <span className={styles.unit}>{step.unit}</span> : null}
        </div>
        <div className={styles.stepBadges}>
          <Badge tone={cls.tone} size="sm" title={cls.meaning}>
            {cls.label}
          </Badge>
          {state ? (
            <Badge tone={state.tone} size="sm" glyph={step.state === "running" ? "spinner" : undefined}>
              {state.label}
            </Badge>
          ) : null}
        </div>
        {step.interrupts ? (
          <p className={cx(styles.effect, tones.warn)}>
            <strong>Interrupts</strong> {step.interrupts}
          </p>
        ) : null}
        {step.loses ? (
          <p className={cx(styles.effect, tones.danger)}>
            <strong>Loses</strong> {step.loses}
          </p>
        ) : null}
        {running && (Number.isFinite(started) || step.progress) ? (
          <p className={styles.effect} aria-live="polite">
            <strong>{Number.isFinite(started) ? `Running for ${formatElapsed(now - started)}` : "Running"}</strong>
            {step.progress ? `: ${step.progress}` : null}
          </p>
        ) : null}
        {step.detail ? (
          <p className={cx(styles.effect, tones[state?.tone ?? "neutral"])}>
            <strong>{step.state === "uncertain" ? "Uncertain" : step.state === "failed" ? "Failed" : "Note"}</strong> {step.detail}
          </p>
        ) : null}
      </div>
    </li>
  );
}

/** A run of done steps folded into one line on the rail, which opens to show them in place. */
function DoneRun({ run, open, onToggle }: { run: readonly NumberedStep<PlanViewStep>[]; open: boolean; onToggle: () => void }) {
  return (
    <>
      <li className={styles.step}>
        <span className={cx(styles.marker, styles.markerToned, tones.ok)} aria-hidden="true">
          <Icon name="check" size={12} />
        </span>
        <div className={styles.stepMain}>
          <button type="button" className={styles.doneToggle} aria-expanded={open} onClick={onToggle}>
            <span>{describeDoneRun(run.map((entry) => entry.number))}</span>
            <Icon name={open ? "chevron-up" : "chevron-down"} size={14} />
          </button>
        </div>
      </li>
      {open ? run.map((entry) => <Step key={entry.step.id} step={entry.step} number={entry.number} />) : null}
    </>
  );
}

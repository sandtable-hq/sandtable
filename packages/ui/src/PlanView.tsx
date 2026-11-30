import type { ReactNode } from "react";
import { Badge } from "./Badge.tsx";
import { cx } from "./cx.ts";
import { Callout } from "./Panel.tsx";
import {
  describeMemory,
  describeRestart,
  formatMiB,
  memoryShare,
  presentClass,
  presentStepState,
  summarizeSteps,
  worstClass,
  type MemoryEstimate,
  type PlanStepState,
  type SharedRestart,
  type StepClass,
} from "./plan.ts";
import styles from "./PlanView.module.css";
import tones from "./tones.module.css";

export interface PlanViewStep {
  id: string;
  class: StepClass;
  title: string;
  /** The unit the step acts on, if any. */
  unit?: string | null | undefined;
  interrupts?: string | null | undefined;
  loses?: string | null | undefined;
  state?: PlanStepState | undefined;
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
}

/**
 * A plan before or while it runs: every step with its class (safe,
 * disruptive, destructive), what each one interrupts or loses, and whether
 * the shared processes restart (PLAN.md sections 6.7, 6.8, and 7.4).
 */
export function PlanView({ title, steps, restart, memory, meta, actions }: PlanViewProps) {
  const worst = worstClass(steps);
  const worstPresentation = presentClass(worst);
  const share = memory ? memoryShare(memory) : 0;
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
          <div
            className={cx(styles.meter, share > 0.85 && styles.meterHigh)}
            role="meter"
            aria-label="Estimated memory after the plan"
            aria-valuemin={0}
            aria-valuemax={memory.limitMiB}
            aria-valuenow={memory.afterMiB}
            aria-valuetext={`${formatMiB(memory.afterMiB)} of ${formatMiB(memory.limitMiB)}`}
          >
            <div className={styles.meterAfter} style={{ width: `${share * 100}%` }} />
            <div className={styles.meterBefore} style={{ width: `${Math.min(1, memory.beforeMiB / Math.max(1, memory.limitMiB)) * 100}%` }} />
          </div>
        </div>
      ) : null}

      <ol className={styles.steps} aria-label="Steps">
        {steps.map((step) => {
          const cls = presentClass(step.class);
          const state = step.state ? presentStepState(step.state) : null;
          return (
            <li key={step.id} className={cx(styles.step, step.state === "running" && styles.current)}>
              <div className={styles.stepTitle}>
                <span>{step.title}</span>
                {step.unit ? <span className={styles.unit}>{step.unit}</span> : null}
                <Badge tone={cls.tone} size="sm" title={cls.meaning}>
                  {cls.label}
                </Badge>
              </div>
              {state ? (
                <span className={styles.stepState}>
                  <Badge tone={state.tone} size="sm" glyph={step.state === "running" ? "spinner" : undefined}>
                    {state.label}
                  </Badge>
                </span>
              ) : null}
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
            </li>
          );
        })}
      </ol>

      <p className={styles.summary}>
        {summarizeSteps(steps)} {worst === "safe" ? "Runs without approval." : "Disruptive and destructive steps wait for approval."}
      </p>

      {actions ? <div className={styles.actions}>{actions}</div> : null}
    </div>
  );
}

// The plan in view: its steps, classes, and the restart it costs; the approval that names exactly the
// steps it approves for the plan's spec revision; progress as plan events arrive; and cancel.

import { useEffect, useRef, useState } from "react";
import type { Plan } from "@sandtable/model";
import {
  Badge,
  Button,
  Callout,
  Card,
  CheckboxField,
  consequences,
  Dialog,
  Icon,
  Id,
  Meter,
  PlanView,
  presentClass,
  Statement,
  presentStepState,
} from "@sandtable/ui";
import { CloseButton, dateTime, type NetworkCalls } from "./common.tsx";
import {
  approvalBlocked,
  approvalSteps,
  cancelLines,
  describeApproval,
  describeRestartClock,
  hasDestructive,
  isFinished,
  planPanelTitle,
  planProgress,
} from "./plans.ts";
import styles from "./NetworkScreen.module.css";

export interface PlanPanelProps {
  plan: Plan;
  plans: readonly Plan[];
  specRevision: string;
  calls: NetworkCalls;
  onClose: (() => void) | null;
}

export function PlanPanel({ plan, plans, specRevision, calls, onClose }: PlanPanelProps) {
  const [dialog, setDialog] = useState<"approve" | "cancel" | null>(null);
  const [busy, setBusy] = useState<"approve" | "cancel" | "remake" | null>(null);
  const waiting = plan.state === "awaiting-approval";
  const blocked = approvalBlocked(plan, specRevision, plans);
  const destructive = hasDestructive(plan);
  const progress = planProgress(plan);
  const clock = useRestartClock(plan);

  async function run(kind: "approve" | "cancel" | "remake", action: () => Promise<unknown>) {
    setBusy(kind);
    try {
      await action();
    } finally {
      setBusy(null);
      setDialog(null);
    }
  }

  return (
    <Card title={planPanelTitle(plan)} actions={onClose && isFinished(plan) ? <CloseButton onClose={onClose} label="Close the plan" /> : null}>
      <div className={styles.stack}>
        {waiting && blocked ? (
          <Callout
            tone="attention"
            title="This plan cannot be approved now"
            role="status"
            actions={
              plan.specRevision !== specRevision ? (
                <Button size="sm" busy={busy === "remake"} onClick={() => void run("remake", () => calls.planFromSpec())}>
                  Make a plan from the spec
                </Button>
              ) : null
            }
          >
            <p>{blocked}</p>
          </Callout>
        ) : null}

        {!waiting ? (
          <div className={styles.meterBlock} role="status">
            <div className={styles.memoryRow}>
              <span>{progress.summary}</span>
              <span className={styles.figure}>
                {progress.ended} of {progress.total}
              </span>
            </div>
            {/* Progress, not a reading against a limit: it never turns to the warning tone. */}
            <Meter label="Steps that ended" value={progress.ended} max={Math.max(1, progress.total)} valueText={progress.summary} high={1} />
            {clock ? <span className={styles.muted}>{clock}</span> : null}
          </div>
        ) : null}

        {progress.failed.length > 0 ? (
          <Callout tone="danger" title={progress.failed.length === 1 ? "A step failed" : "Steps failed"}>
            {progress.failed.map((s) => `${s.title}: ${s.detail ?? "no reason given"}`).join(" ")}
          </Callout>
        ) : null}
        {progress.uncertain.length > 0 ? (
          <Callout tone="attention" title="A step is uncertain">
            {progress.uncertain.map((s) => s.title).join(", ")} was interrupted where it cannot be checked. It is never run again by itself: run it again, mark
            it done, or reset the unit.
          </Callout>
        ) : null}

        <PlanView
          title={plan.title}
          steps={plan.steps}
          foldDone
          restart={plan.restart}
          memory={waiting ? plan.memory : null}
          meta={
            <span className={styles.planMeta}>
              <Id value={plan.id} copy={false} head={24} tail={0} /> for spec revision <Id value={plan.specRevision} copy={false} head={12} tail={0} />, made{" "}
              {dateTime(plan.createdAt)}
            </span>
          }
          actions={
            waiting || plan.state === "running" ? (
              <>
                <Button onClick={() => setDialog("cancel")} disabled={busy !== null}>
                  Cancel plan
                </Button>
                {waiting ? (
                  <Button variant={destructive ? "danger" : "warn"} onClick={() => setDialog("approve")} disabled={busy !== null || blocked !== null}>
                    Review and approve
                  </Button>
                ) : null}
              </>
            ) : null
          }
        />
      </div>

      <ApproveDialog
        open={dialog === "approve"}
        plan={plan}
        busy={busy === "approve"}
        onCancel={() => setDialog(null)}
        onConfirm={() => void run("approve", () => calls.approve(plan))}
      />
      <CancelDialog
        open={dialog === "cancel"}
        plan={plan}
        busy={busy === "cancel"}
        onKeep={() => setDialog(null)}
        onConfirm={() => void run("cancel", () => calls.cancel(plan))}
      />
    </Card>
  );
}

/** Says what cancelling stops, what finishes anyway, and that the spec keeps the change. */
function CancelDialog({ open, plan, busy, onKeep, onConfirm }: { open: boolean; plan: Plan; busy: boolean; onKeep: () => void; onConfirm: () => void }) {
  return (
    <Dialog
      open={open}
      onClose={busy ? () => {} : onKeep}
      title={`Cancel “${plan.title}”?`}
      description="What cancelling stops, and what it leaves as it is."
      tone="warn"
      footer={
        <>
          <Button onClick={onKeep} disabled={busy}>
            Keep the plan
          </Button>
          <Button variant="warn" onClick={onConfirm} busy={busy}>
            Cancel the plan
          </Button>
        </>
      }
    >
      <Statement>
        <ul>
          {cancelLines(plan).map((line, index) => (
            <li key={index}>{line}</li>
          ))}
        </ul>
      </Statement>
    </Dialog>
  );
}

function ApproveDialog({ open, plan, busy, onCancel, onConfirm }: { open: boolean; plan: Plan; busy: boolean; onCancel: () => void; onConfirm: () => void }) {
  const destructive = hasDestructive(plan);
  const [understood, setUnderstood] = useState(false);
  const steps = approvalSteps(plan);
  const lines = consequences(plan.steps, plan.restart);
  useEffect(() => {
    if (!open) setUnderstood(false);
  }, [open]);

  return (
    <Dialog
      open={open}
      onClose={busy ? () => {} : onCancel}
      title={`Approve “${plan.title}”?`}
      tone={destructive ? "danger" : "warn"}
      size="lg"
      footer={
        <>
          <Button onClick={onCancel} disabled={busy}>
            Do not approve
          </Button>
          <Button variant={destructive ? "danger" : "warn"} onClick={onConfirm} busy={busy} disabled={destructive && !understood}>
            {steps.length === 1 ? "Approve 1 step and run" : `Approve ${steps.length} steps and run`}
          </Button>
        </>
      }
    >
      <div className={styles.stack}>
        <Callout tone={destructive ? "danger" : "warn"} title={destructive ? "Data will be lost" : "This interrupts running nodes"}>
          <ul className={styles.lines}>
            {lines.map((line, index) => (
              <li key={index}>{line}</li>
            ))}
          </ul>
        </Callout>
        <div className={styles.stackTight}>
          <p className={styles.text}>{describeApproval(plan)}</p>
          <ol className={styles.approvalSteps} aria-label="Steps this approval names">
            {steps.map((step) => {
              const cls = presentClass(step.class);
              return (
                <li key={step.id}>
                  <span className={styles.stepTitle}>
                    {step.title}
                    {step.unit ? <span className={styles.stepUnit}>{step.unit}</span> : null}
                  </span>
                  <Badge tone={cls.tone} size="sm" title={cls.meaning}>
                    {cls.label}
                  </Badge>
                  <code className={styles.stepId}>{step.id}</code>
                </li>
              );
            })}
          </ol>
        </div>
        <Statement>
          Safe steps run without approval. If the spec changes before the plan starts, this approval no longer applies and the daemon makes a new plan.
        </Statement>
        {destructive ? (
          <CheckboxField
            label="I understand that what the destructive steps list is deleted, and cannot be brought back."
            checked={understood}
            onChange={(event) => setUnderstood(event.currentTarget.checked)}
          />
        ) : null}
      </div>
    </Dialog>
  );
}

/**
 * Time since the screen saw the plan's restart step start. The plan has no start times, so a screen
 * that opened during the restart says "at least".
 */
function useRestartClock(plan: Plan): string | null {
  const restart = plan.restart;
  const step = restart ? plan.steps.find((s) => s.id === restart.stepId) : undefined;
  const key = step ? `${plan.id}/${step.id}` : null;
  const running = plan.state === "running" && step?.state === "running";
  const waited = useRef(new Set<string>());
  const [clock, setClock] = useState<{ key: string; startedAt: number; joinedLate: boolean } | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (key !== null && (step?.state === "pending" || step?.state === "awaiting-approval")) waited.current.add(key);
  });
  useEffect(() => {
    if (!running || key === null) return;
    setClock((current) => (current?.key === key ? current : { key, startedAt: Date.now(), joinedLate: !waited.current.has(key) }));
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running, key]);

  if (!running || !restart || clock === null || clock.key !== key) return null;
  return describeRestartClock(now - clock.startedAt, restart.expectedSeconds, clock.joinedLate);
}

export function RecentPlans({ plans, inView, onSelect }: { plans: readonly Plan[]; inView: string | null; onSelect: (plan: Plan) => void }) {
  if (plans.length === 0) return null;
  return (
    <Card title="Recent plans" flush>
      <ul className={styles.planList}>
        {plans.map((plan) => {
          // Every plan state is also a step state, with the same words.
          const state = presentStepState(plan.state);
          const current = plan.id === inView;
          return (
            <li key={plan.id}>
              <button type="button" className={styles.planItem} aria-current={current ? "true" : undefined} onClick={() => onSelect(plan)}>
                <span className={styles.planText}>
                  <span className={styles.planTitle}>{plan.title}</span>
                  <span className={styles.planDate}>{dateTime(plan.createdAt)}</span>
                </span>
                <Badge tone={state.tone} size="sm">
                  {state.label}
                </Badge>
                <Icon name="chevron-right" size={14} className={styles.planChevron} />
              </button>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

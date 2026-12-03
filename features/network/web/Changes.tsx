// Asking for a change: adding validators, and parking, bringing back, taking offline, bringing
// online, or removing one. Each states what the plan will do, interrupt, and lose before it is asked
// for. Asking returns a plan; nothing that interrupts the shared processes or deletes runs until that
// plan is approved. Taking a validator offline and bringing it online restart nothing, so their plans
// run at once, once the dialog has said what they interrupt.

import { useId, useState } from "react";
import { UNIT_ID_RULE, type NetworkChange, type NetworkSnapshot, type Plan, type UnitSnapshot } from "@sandtable/model";
import { Badge, Button, Callout, Card, Dialog, formatMiB, Meter, Statement, TextField, type GlyphShape, type Tone } from "@sandtable/ui";
import { actionEffect, actionLines } from "../shared/actions.ts";
import {
  estimateReport,
  PER_VALIDATOR_MIB,
  runningValidators,
  SV_AND_SHARED_MIB,
  type MemoryEstimateReport,
  type PreflightMemoryVerdict,
} from "../shared/estimate.ts";
import { acceptedIds, checkNewValidatorIds, splitIds } from "../shared/ids.ts";
import type { CallFailure } from "./api.ts";
import { CloseButton, type NetworkCalls } from "./common.tsx";
import { activePlan, pendingPlan } from "./plans.ts";
import { unitActionRequest, type UnitActionName } from "./view-model.ts";
import styles from "./NetworkScreen.module.css";

const VERDICT: Record<PreflightMemoryVerdict, { label: string; tone: Tone; glyph: GlyphShape }> = {
  fits: { label: "fits", tone: "ok", glyph: "dot" },
  tight: { label: "tight", tone: "warn", glyph: "triangle" },
  exceeds: { label: "exceeds Docker's memory", tone: "danger", glyph: "cross" },
  unknown: { label: "unknown", tone: "unknown", glyph: "question" },
};

/** The memory estimate before a change, against what Docker has (PLAN.md section 3). */
export function MemoryEstimate({ report }: { report: MemoryEstimateReport }) {
  const verdict = VERDICT[report.verdict];
  return (
    <div className={styles.meterBlock}>
      <div className={styles.verdict}>
        <Badge tone={verdict.tone} size="sm" glyph={verdict.glyph}>
          {verdict.label}
        </Badge>
        <span>{report.message}</span>
      </div>
      {report.dockerMiB !== null ? (
        <Meter
          label="Estimated memory after the change"
          value={report.usedMiB ?? 0}
          projected={report.estimateMiB}
          max={report.dockerMiB}
          valueText={`${formatMiB(report.estimateMiB)} estimated of ${formatMiB(report.dockerMiB)}`}
        />
      ) : null}
      <p className={styles.footnote}>
        The estimate is {SV_AND_SHARED_MIB} MiB for the SV and the shared processes, plus {PER_VALIDATOR_MIB} MiB per running validator.
        {report.usedMiB !== null ? ` The network uses ${formatMiB(report.usedMiB)} now.` : ""} The daemon checks memory again before it starts anything.
      </p>
    </div>
  );
}

/** What another change does to a plan that waits, or why a change cannot be asked for while one runs. */
function OtherPlans({ plans }: { plans: readonly Plan[] }) {
  const running = activePlan(plans);
  const waiting = pendingPlan(plans);
  if (running) {
    return (
      <Callout tone="busy" glyph="spinner" title={`Plan “${running.title}” is running`}>
        The daemon accepts changes again once it is done.
      </Callout>
    );
  }
  if (waiting) {
    return (
      <Callout tone="attention" title={`Plan “${waiting.title}” waits for approval`}>
        This change creates a new spec revision, which cancels that plan. The daemon then makes one plan for every change that has not run, with a single
        restart.
      </Callout>
    );
  }
  return null;
}

function Problems({ failure }: { failure: CallFailure | null }) {
  if (!failure) return null;
  return (
    <Callout tone="danger" title={failure.message} role="alert">
      {failure.problems.length > 0 ? (
        <ul className={styles.problems}>
          {failure.problems.map((problem, index) => (
            <li key={index}>{problem}</li>
          ))}
        </ul>
      ) : null}
    </Callout>
  );
}

export interface AddValidatorsPanelProps {
  network: NetworkSnapshot;
  plans: readonly Plan[];
  calls: NetworkCalls;
  onClose: () => void;
  onPlanned: (plan: Plan) => void;
}

/** Adds one or more validators in one change, so the plan restarts the shared processes once. */
export function AddValidatorsPanel({ network, plans, calls, onClose, onPlanned }: AddValidatorsPanelProps) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<CallFailure | null>(null);
  const ids = splitIds(text);
  // A plan that waits adds validators the daemon does not list yet. The new plan carries them too.
  const pendingAdds = (pendingPlan(plans)?.adds ?? []).filter((id) => !network.units.some((u) => u.id === id));
  const check = checkNewValidatorIds(ids, network, pendingAdds);
  const report = estimateReport(network, runningValidators(network) + pendingAdds.length + acceptedIds(check).length);
  const running = activePlan(plans) !== null;
  const ready = ids.length > 0 && check.problems.length === 0 && !running;
  const formId = useId();

  async function submit() {
    if (!ready) return;
    setBusy(true);
    setFailure(null);
    const changes: NetworkChange[] = check.ids.map((id) => ({ op: "add-validator", id }));
    const outcome = await calls.change(network, changes, ids.length === 1 ? "adding the validator" : "adding the validators");
    setBusy(false);
    if (outcome.ok) onPlanned(outcome.plan);
    else setFailure(outcome.failure);
  }

  return (
    <Card
      title="Add validators"
      description="Adding several in one change restarts the shared processes only once."
      actions={<CloseButton onClose={onClose} label="Close adding validators" />}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="primary" busy={busy} disabled={!ready}>
            {check.ids.length > 1 && check.problems.length === 0 ? `Make the plan for ${check.ids.length} validators` : "Make the plan"}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className={styles.stack}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <TextField
          label="Validator ids"
          hint={`One or more, separated by spaces or commas. Each is ${UNIT_ID_RULE}.`}
          value={text}
          onChange={(event) => setText(event.currentTarget.value)}
          placeholder="bank-c bank-d bank-e"
          autoFocus
          spellCheck={false}
          autoComplete="off"
          error={
            ids.length > 0 && check.problems.length > 0
              ? `${check.problems.length === 1 ? "1 problem" : `${check.problems.length} problems`} below.`
              : undefined
          }
        />
        {ids.length > 0 && check.problems.length > 0 ? (
          <ul className={styles.problems} aria-label="Problems">
            {check.problems.map((problem, index) => (
              <li key={index}>{problem.message}</li>
            ))}
          </ul>
        ) : null}
        {check.notes.length > 0 ? (
          <ul className={styles.notes} aria-label="Notes">
            {check.notes.map((note, index) => (
              <li key={index}>{note.message}</li>
            ))}
          </ul>
        ) : null}

        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>Memory after the change</h3>
          <MemoryEstimate report={report} />
        </section>

        <Statement title="What the plan does">
          <ul aria-label="What the plan does">
            {actionLines("add").map((line, index) => (
              <li key={index}>{line}</li>
            ))}
            <li>This writes the change into sandtable.json and makes a plan. Nothing runs until you approve the plan.</li>
          </ul>
        </Statement>
        <OtherPlans plans={plans} />
        <Problems failure={failure} />
      </form>
    </Card>
  );
}

export interface UnitActionDialogProps {
  action: UnitActionName | null;
  unit: UnitSnapshot;
  network: NetworkSnapshot;
  plans: readonly Plan[];
  calls: NetworkCalls;
  onClose: () => void;
  onPlanned: (plan: Plan) => void;
}

/**
 * Asks for a plan that parks, brings back, takes offline, brings online, or removes one validator,
 * after saying what it costs. Taking offline and bringing online restart nothing: their plans are
 * safe and run at once, so this dialog is where what they interrupt is said.
 */
export function UnitActionDialog({ action, unit, network, plans, calls, onClose, onPlanned }: UnitActionDialogProps) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<CallFailure | null>(null);
  if (action === null) return null;
  const effect = actionEffect(action, unit);
  const request = unitActionRequest(action, unit);
  const destructive = effect.stepClass === "destructive";
  const running = runningValidators(network);
  const counted = unit.intent !== "stopped" ? 1 : 0;
  const after = action === "resume" ? running + 1 - counted : running - counted;

  const close = () => {
    setFailure(null);
    onClose();
  };
  async function submit() {
    setBusy(true);
    setFailure(null);
    const outcome = await calls.change(network, [request.change], request.what);
    setBusy(false);
    if (outcome.ok) {
      onPlanned(outcome.plan);
      close();
    } else setFailure(outcome.failure);
  }

  return (
    <Dialog
      open
      onClose={busy ? () => {} : close}
      title={request.title}
      description={effect.does}
      tone={destructive ? "danger" : action === "online" ? undefined : "warn"}
      footer={
        <>
          <Button onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant={destructive ? "danger" : action === "online" ? "primary" : "warn"}
            onClick={() => void submit()}
            busy={busy}
            disabled={activePlan(plans) !== null}
          >
            {request.confirmLabel}
          </Button>
        </>
      }
    >
      <div className={styles.stack}>
        {effect.loses ? (
          <Callout tone="danger" title="Data will be lost once the plan is approved and runs">
            Loses {effect.loses}.
          </Callout>
        ) : null}
        <Callout tone={action === "online" ? "neutral" : "warn"} title={request.interruptsTitle}>
          {effect.interrupts}
        </Callout>
        {effect.keeps ? <p className={styles.text}>{effect.keeps}</p> : null}
        {effect.restarts ? (
          <section className={styles.section}>
            <h3 className={styles.sectionTitle}>Memory after the change</h3>
            <MemoryEstimate report={estimateReport(network, after)} />
          </section>
        ) : null}
        <Statement>{request.next}</Statement>
        <OtherPlans plans={plans} />
        <Problems failure={failure} />
      </div>
    </Dialog>
  );
}

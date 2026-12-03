// "Try as user": asks whether a user can act, read, or execute as a party, or administer the
// participant, and shows why. With "prove", the node is asked with the user's own token, and a
// refusal is shown as denied with the node's error code, never as an empty answer.

import { useEffect, useId, useState, type FormEvent } from "react";
import type { QueryResult, ScreenRoute, WebContext } from "@sandtable/model";
import { Badge, Button, Callout, Card, CheckboxField, EmptyState, SelectField, Skeleton, Statement, TextField, VisuallyHidden } from "@sandtable/ui";
import { describeRight, isPartyRightKind, type RightKind } from "../shared/rights.ts";
import { permissionsRoutes } from "../shared/routes.ts";
import type { CheckResponse, UsersResponse } from "../shared/types.ts";
import { errorMessage } from "./common.tsx";
import {
  RIGHT_KIND_OPTIONS,
  checkTryForm,
  describeGrant,
  describeQuestion,
  partyNamer,
  presentStep,
  presentVerdict,
  tryFormFromSearch,
  type TryForm,
} from "./view.ts";
import styles from "./Permissions.module.css";

type Answer = { status: "idle" } | { status: "asking" } | { status: "ready"; response: CheckResponse } | { status: "error"; message: string };

export function TryTab({ ctx, route, users }: { ctx: WebContext; route: ScreenRoute; users: QueryResult<UsersResponse> }) {
  const units = users.data?.units ?? [];
  const [form, setForm] = useState<TryForm>(() => tryFormFromSearch(route.search, ""));
  const [touched, setTouched] = useState(false);
  const [answer, setAnswer] = useState<Answer>({ status: "idle" });
  const ids = useId();
  // A link from another tab fills the form again.
  useEffect(() => {
    if (route.search !== "") setForm(tryFormFromSearch(route.search, ""));
  }, [route.search]);

  const current: TryForm = { ...form, unit: form.unit !== "" ? form.unit : (units[0]?.unit ?? "") };
  const selected = units.find((unit) => unit.unit === current.unit);
  const parties = selected?.status === "ok" ? selected.parties : [];
  const name = partyNamer(parties);
  const checked = checkTryForm(current);
  const problems = touched ? checked.problems : {};
  const set = <Field extends keyof TryForm>(field: Field, value: TryForm[Field]) => setForm({ ...current, [field]: value });

  async function ask(event?: FormEvent): Promise<void> {
    event?.preventDefault();
    setTouched(true);
    if (checked.request === null) return;
    setAnswer({ status: "asking" });
    try {
      setAnswer({ status: "ready", response: await ctx.api.call(permissionsRoutes.check, { body: checked.request }) });
    } catch (error) {
      setAnswer({ status: "error", message: errorMessage(error) });
    }
  }

  return (
    <div className={styles.tryColumns}>
      <div className={styles.column}>
        <Card title="Try as user" description="Every request is signed for one user, and the node allows only what that user's rights allow.">
          <form className={styles.form} onSubmit={(event) => void ask(event)}>
            <SelectField
              label="Validator"
              value={current.unit}
              onChange={(event) => set("unit", event.target.value)}
              error={problems.unit}
              options={units.map((unit) => ({ value: unit.unit, label: unit.status === "ok" ? unit.unit : `${unit.unit} (unknown)` }))}
            />
            <TextField
              label="User"
              value={current.user}
              onChange={(event) => set("user", event.target.value)}
              error={problems.user}
              list={`${ids}-users`}
              placeholder="alice-app"
              hint="Any user id. The node refuses one the validator does not have"
            />
            <datalist id={`${ids}-users`}>
              {(selected?.status === "ok" ? selected.users : []).map((user) => (
                <option key={user.id} value={user.id} />
              ))}
            </datalist>
            <SelectField
              label="Can it"
              value={current.ability}
              onChange={(event) => set("ability", event.target.value as RightKind)}
              options={RIGHT_KIND_OPTIONS.map((option) => ({ value: option.value, label: option.label.toLowerCase() }))}
            />
            {isPartyRightKind(current.ability) ? (
              <>
                <TextField
                  label="Party"
                  value={current.party}
                  onChange={(event) => set("party", event.target.value)}
                  error={problems.party}
                  list={`${ids}-parties`}
                  placeholder="alice"
                  hint="An alias on this validator, or a party id"
                />
                <datalist id={`${ids}-parties`}>
                  {parties.map((party) => (
                    <option key={party.id} value={party.alias ?? party.id}>
                      {party.id}
                    </option>
                  ))}
                </datalist>
              </>
            ) : null}
            <CheckboxField
              label="Prove it with the user's own token"
              hint="Makes one read-only request to the ledger as this user"
              checked={current.prove}
              onChange={(event) => set("prove", event.target.checked)}
            />
            <Statement>{describeQuestion(current, name)}</Statement>
            <div className={styles.actions}>
              <Button type="submit" variant="primary" icon="play" busy={answer.status === "asking"}>
                Ask
              </Button>
            </div>
          </form>
        </Card>
      </div>
      <div className={styles.column}>
        {answer.status === "idle" ? (
          <Card title="Answer">
            <EmptyState
              compact
              icon="key"
              title="Nothing asked yet"
              description="Choose a validator, a user, and what to ask. The answer says which right allows it, or that none does."
            />
          </Card>
        ) : null}
        {answer.status === "asking" ? (
          <Card title="Answer">
            <div className={styles.stack} aria-busy="true">
              <VisuallyHidden>
                <span role="status">Asking {current.unit}…</span>
              </VisuallyHidden>
              <Skeleton width="60%" height={20} />
              <Skeleton lines={3} />
            </div>
          </Card>
        ) : null}
        {answer.status === "error" ? (
          // The daemon could not ask: the answer is unknown, never allowed or denied.
          <Callout
            tone="unknown"
            title="The question could not be asked"
            role="alert"
            actions={
              <Button size="sm" icon="refresh" onClick={() => void ask()}>
                Try again
              </Button>
            }
          >
            <p className={styles.reason}>{answer.message}</p>
          </Callout>
        ) : null}
        {answer.status === "ready" ? <AnswerPanel response={answer.response} /> : null}
      </div>
    </div>
  );
}

function AnswerPanel({ response }: { response: CheckResponse }) {
  const verdict = presentVerdict(response.verdict);
  const name = (id: string) => (response.party !== null && id === response.party.id ? (response.party.alias ?? id) : id);
  return (
    <Card title="Answer">
      <div className={styles.verdict}>
        <h3 className={styles.question}>{response.question}</h3>
        <p className={styles.verdictLine}>
          <Badge tone={verdict.tone} glyph={verdict.glyph}>
            {verdict.label}
          </Badge>
          <span>{response.reason}</span>
        </p>
        {response.grantedBy.length > 0 ? (
          <ul className={styles.list}>
            {response.grantedBy.map((grant) => {
              const shown = describeGrant(grant, name);
              return (
                <li key={`${grant.right.kind}:${"party" in grant.right ? grant.right.party : ""}`} title={shown.title}>
                  “{shown.label}”: {shown.basis}
                </li>
              );
            })}
          </ul>
        ) : null}
        {response.rights !== null ? (
          <p className={styles.small}>
            Rights of {response.user} on {response.unit}:{" "}
            {response.rights.length === 0 ? <span className={styles.muted}>none</span> : response.rights.map((right) => describeRight(right, name)).join(", ")}
          </p>
        ) : null}
        {response.failure !== null ? (
          <p className={styles.small}>
            {response.failure.code ?? response.failure.reason}: {response.failure.message}
          </p>
        ) : null}
      </div>
      {response.proof !== null ? <ProofSection response={response} /> : null}
    </Card>
  );
}

function ProofSection({ response }: { response: CheckResponse }) {
  const proof = response.proof;
  if (proof === null) return null;
  const outcome = presentVerdict(proof.outcome);
  return (
    <section className={styles.proof} aria-label="Proof">
      <h3 className={styles.sectionTitle}>What the node answered</h3>
      <p className={`${styles.reason} ${styles.muted}`}>{proof.covers}</p>
      <ol className={styles.steps}>
        {proof.steps.map((step) => {
          const shown = presentStep(step);
          return (
            <li key={step.what} className={styles.step}>
              <span className={styles.stepDot} aria-hidden="true" />
              <span className={styles.stepHead}>
                <Badge tone={shown.tone} glyph={shown.glyph} size="sm">
                  {shown.label}
                </Badge>
                <span>
                  Read {step.what} as {response.user}.{step.expected !== null ? ` Expected from its rights: ${step.expected}.` : ""}
                </span>
              </span>
              {shown.detail !== null ? <code className={styles.code}>{shown.detail}</code> : null}
              {shown.mismatch ? (
                <Callout tone="warn" title="The node answered differently from what the rights say">
                  The rights may have changed a moment ago, and the node may still be using the ones it read before. Ask again in a few seconds. If the
                  difference stays, Sandtable has misread what the rights include for this case.
                </Callout>
              ) : null}
            </li>
          );
        })}
      </ol>
      <p className={styles.stepHead}>
        <Badge tone={outcome.tone} glyph={outcome.glyph}>
          {outcome.label}
        </Badge>
        <span>
          {proof.outcome === "denied"
            ? `The node refused ${response.user}.`
            : proof.outcome === "allowed"
              ? `The node let ${response.user} through.`
              : "The node could not be asked, so the outcome is unknown."}
          {proof.agrees === true ? " That matches its rights." : ""}
        </span>
      </p>
    </section>
  );
}

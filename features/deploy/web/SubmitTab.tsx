// The command form: create a contract or exercise a choice with JSON arguments, as a chosen user
// and party, through a chosen validator. Shows the transaction, or the node's rejection as it gave
// it. The template, and the choice, are picked from the package's DAR, which also gives a form for
// the arguments (GeneratedForm.tsx), or typed when there is no readable DAR or the person chooses to.

import { useId, useState, type FormEvent } from "react";
import type { QueryResult, WebContext } from "@sandtable/model";
import {
  Badge,
  Button,
  Callout,
  Card,
  EmptyState,
  FieldRow,
  Icon,
  Id,
  KeyValue,
  SegmentedControl,
  SelectField,
  Skeleton,
  TextareaField,
  TextField,
  cx,
  useToast,
} from "@sandtable/ui";
import { deployRoutes } from "../shared/routes.ts";
import type { DarListResponse, PartyListResponse, SubmitResponse } from "../shared/types.ts";
import {
  checkSubmitForm,
  defaultPackage,
  packagesWithDar,
  describeOutcome,
  describeSubmission,
  emptySubmitForm,
  formatJson,
  groupPackages,
  listSuggestions,
  newCommandId,
  packageLabel,
  partySuggestions,
  presentEventKind,
  summarizeUpdate,
  templatePrefix,
  withPackage,
  type SubmitForm,
  type SubmitMode,
  type UnitChoice,
} from "../shared/view.ts";
import { PartyId, QUERY_KEYS, errorMessage, glyphFor } from "./common.tsx";
import { ArgumentsEditor, Suggestions, TargetFields, useDarTypes } from "./GeneratedForm.tsx";
import styles from "./Deploy.module.css";

export function SubmitTab({
  ctx,
  validators,
  parties,
  dars,
}: {
  ctx: WebContext;
  validators: UnitChoice[];
  parties: QueryResult<PartyListResponse>;
  dars: QueryResult<DarListResponse>;
}) {
  const toast = useToast();
  const ids = useId();
  const [form, setForm] = useState<SubmitForm>(() => emptySubmitForm());
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [response, setResponse] = useState<SubmitResponse | null>(null);
  const [recent, setRecent] = useState<string[]>([]);
  const [picked, setPicked] = useState("");
  // Set while the generated argument form holds values that cannot be sent.
  const [formBlock, setFormBlock] = useState<string | null>(null);

  const current: SubmitForm = { ...form, unit: form.unit !== "" ? form.unit : (validators[0]?.id ?? "") };
  const checked = checkSubmitForm(current);
  const problems = touched ? checked.problems : {};
  const packages = ctx.useQuery(
    QUERY_KEYS.packages(current.unit),
    (signal) => ctx.api.call(deployRoutes.packages, { params: { unit: current.unit }, signal }),
    {
      enabled: current.unit !== "",
    },
  );
  const groups = groupPackages(packages.data?.packages ?? []);
  const listed = groups.flatMap((group) => group.packages);
  // Until one is picked, and when the one picked is not on this validator, the first package that
  // is not a system package, preferring one Sandtable holds a DAR for, so its form fills in.
  const pickedRef = listed.find((ref) => ref.packageId === picked) ?? defaultPackage(groups, packagesWithDar(dars.data?.dars ?? []));
  const darTypes = useDarTypes(ctx, pickedRef?.packageId);
  // The parties the chosen validator knows, suggested while any text can still be typed.
  const submitters = partySuggestions(parties.data, current.unit, "submitters");
  const argumentParties = partySuggestions(parties.data, current.unit, "arguments");

  const set = (field: keyof SubmitForm) => (event: { target: { value: string } }) => setForm({ ...form, [field]: event.target.value });

  async function send(event: FormEvent): Promise<void> {
    event.preventDefault();
    setTouched(true);
    if (checked.request === null || formBlock !== null) return;
    setBusy(true);
    try {
      const answer = await ctx.api.call(deployRoutes.submit, { body: checked.request });
      setResponse(answer);
      if (answer.outcome === "committed")
        setRecent((list) => [current.templateId.trim(), ...list.filter((id) => id !== current.templateId.trim())].slice(0, 10));
      // An uncertain outcome keeps the command id, so sending again cannot run the command twice.
      if (answer.outcome !== "uncertain") setForm((previous) => ({ ...previous, commandId: newCommandId() }));
    } catch (error) {
      toast.show({ title: "Not submitted", body: errorMessage(error), tone: "danger" });
    } finally {
      setBusy(false);
    }
  }

  function exerciseOn(templateId: string, contractId: string): void {
    setForm({ ...form, mode: "exercise", templateId, contractId, choice: "", argumentsText: "{}" });
    setTouched(false);
  }

  const formId = `${ids}-form`;
  return (
    <div className={styles.columns}>
      <div className={styles.column}>
        <Card
          title="Submit a command"
          description="Create a contract or exercise a choice through one validator, as the user and parties you name."
          actions={
            <SegmentedControl<SubmitMode>
              label="Command"
              size="sm"
              value={current.mode}
              onChange={(mode) => setForm({ ...form, mode })}
              options={[
                { value: "create", label: "Create" },
                { value: "exercise", label: "Exercise" },
              ]}
            />
          }
          footer={
            <>
              <p className={styles.footerStatement}>{describeSubmission(current)}</p>
              <div className={styles.footerActions}>
                <Button size="sm" variant="ghost" icon="refresh" onClick={() => setForm({ ...form, commandId: newCommandId() })}>
                  New command id
                </Button>
                <Button type="submit" form={formId} variant="primary" icon="play" busy={busy}>
                  {response?.outcome === "uncertain" && response.commandId === form.commandId ? "Submit again with the same command id" : "Submit"}
                </Button>
              </div>
            </>
          }
        >
          <form id={formId} className={cx(styles.form, styles.sectioned)} onSubmit={(event) => void send(event)}>
            <section className={styles.section} aria-labelledby={`${ids}-target`}>
              <h3 id={`${ids}-target`} className={styles.sectionTitle}>
                {current.mode === "create" ? "Template" : "Contract and choice"}
              </h3>
              <div className={styles.targetRow}>
                <SelectField
                  label="Validator"
                  value={current.unit}
                  onChange={set("unit")}
                  error={problems.unit}
                  options={validators.map((choice) => ({ value: choice.id, label: choice.label }))}
                />
                {listed.length > 0 ? (
                  <SelectField
                    label="Package"
                    hint={`Listed by ${current.unit}`}
                    value={pickedRef?.packageId ?? ""}
                    onChange={(event) => setPicked(event.target.value)}
                    options={[
                      ...(pickedRef === undefined ? [{ value: "", label: "Choose a package" }] : []),
                      ...groups.map((group) => ({
                        group: group.label,
                        options: group.packages.map((ref) => ({ value: ref.packageId, label: packageLabel(ref) })),
                      })),
                    ]}
                  />
                ) : packages.status === "error" ? (
                  <p className={styles.fieldNote}>
                    <Icon name="alert" size={14} />
                    <span>Packages unknown: {errorMessage(packages.error)}</span>
                  </p>
                ) : packages.fetching || packages.status === "loading" ? (
                  <div className={styles.fieldSkeleton} aria-busy="true">
                    <Skeleton width="40%" />
                    <Skeleton height={32} />
                  </div>
                ) : (
                  <p className={styles.fieldNote}>{current.unit === "" ? "Choose a validator to list its packages." : "No packages listed."}</p>
                )}
              </div>
              <TargetFields
                types={darTypes}
                mode={current.mode}
                form={form}
                problems={problems}
                onPick={(changes) => setForm((previous) => ({ ...previous, ...changes }))}
                typed={(focus) => (
                  <>
                    <FieldRow>
                      <TextField
                        label={current.mode === "create" ? "Template id" : "Template or interface id"}
                        hint='"#<package name>:<Module>:<Template>"'
                        value={form.templateId}
                        onChange={set("templateId")}
                        error={problems.templateId}
                        list="deploy-recent-templates"
                        autoFocus={focus}
                        mono
                        spellCheck={false}
                      />
                      {pickedRef === undefined ? null : (
                        <Button
                          title={`Puts ${templatePrefix(pickedRef)} in front of the template id`}
                          onClick={() => setForm({ ...form, templateId: withPackage(form.templateId, pickedRef) })}
                        >
                          Use the package
                        </Button>
                      )}
                    </FieldRow>
                    <datalist id="deploy-recent-templates">
                      {recent.map((id) => (
                        <option key={id} value={id} />
                      ))}
                    </datalist>
                    {current.mode === "exercise" ? (
                      <TextField label="Choice" value={form.choice} onChange={set("choice")} error={problems.choice} placeholder="Archive" />
                    ) : null}
                  </>
                )}
              />
              {current.mode === "exercise" ? (
                <TextField label="Contract id" value={form.contractId} onChange={set("contractId")} error={problems.contractId} mono spellCheck={false} />
              ) : null}
            </section>
            <ArgumentsEditor
              types={darTypes.data}
              mode={current.mode}
              form={form}
              parties={argumentParties}
              showProblems={touched}
              onArguments={(text) => setForm((previous) => ({ ...previous, argumentsText: text }))}
              onBlock={setFormBlock}
            >
              <TextareaField
                label={current.mode === "create" ? "Create arguments" : "Choice argument"}
                hint="A JSON object in the JSON Ledger API's encoding of Daml values"
                value={form.argumentsText}
                onChange={set("argumentsText")}
                // Checked as it is typed: the text must be a JSON object before anything is sent.
                error={checked.problems.argumentsText}
                rows={8}
                mono
                spellCheck={false}
              />
              <div className={styles.actions}>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    const formatted = formatJson(form.argumentsText);
                    if (formatted !== null) setForm({ ...form, argumentsText: formatted });
                  }}
                >
                  Format JSON
                </Button>
              </div>
            </ArgumentsEditor>
            <section className={styles.section} aria-labelledby={`${ids}-as`}>
              <h3 id={`${ids}-as`} className={styles.sectionTitle}>
                Submitted as
              </h3>
              <div className={styles.pair}>
                <TextField
                  label="Act as"
                  hint="Aliases or party ids, comma-separated"
                  value={form.actAs}
                  onChange={set("actAs")}
                  error={problems.actAs}
                  list={`${ids}-act-as`}
                  autoComplete="off"
                />
                <TextField
                  label="Read as"
                  hint="Optional"
                  value={form.readAs}
                  onChange={set("readAs")}
                  error={problems.readAs}
                  list={`${ids}-read-as`}
                  autoComplete="off"
                />
              </div>
              <Suggestions id={`${ids}-act-as`} options={listSuggestions(form.actAs, submitters)} />
              <Suggestions id={`${ids}-read-as`} options={listSuggestions(form.readAs, submitters)} />
              <div className={styles.pair}>
                <TextField
                  label="User"
                  hint="Whose token signs it"
                  value={form.userId}
                  onChange={set("userId")}
                  error={problems.userId}
                  placeholder="ledger-api-user"
                />
                <TextField
                  label="Command id"
                  hint="Sending the same id again returns the earlier outcome"
                  value={form.commandId}
                  onChange={set("commandId")}
                  error={problems.commandId}
                  mono
                  spellCheck={false}
                />
              </div>
            </section>
            {touched && formBlock !== null ? (
              <p className={styles.fieldError} role="alert">
                <Icon name="alert" size={14} />
                <span>{formBlock}.</span>
              </p>
            ) : null}
          </form>
        </Card>
      </div>
      <div className={cx(styles.column, styles.sticky)}>
        {response ? (
          <Outcome response={response} onExercise={exerciseOn} />
        ) : (
          <Card title="Outcome">
            <EmptyState
              compact
              icon="play"
              title="Nothing submitted yet"
              description="Once a command is committed, its transaction appears here. A rejection appears as the node gave it."
            />
          </Card>
        )}
      </div>
    </div>
  );
}

function Outcome({ response, onExercise }: { response: SubmitResponse; onExercise: (templateId: string, contractId: string) => void }) {
  const view = describeOutcome(response);
  return (
    <Card title="Outcome">
      <div className={styles.form}>
        <Callout tone={view.tone} glyph={glyphFor(view.tone)} title={view.title} role={response.outcome === "committed" ? "status" : "alert"}>
          <p className={styles.reason}>{view.detail}</p>
        </Callout>
        <KeyValue
          items={[
            { label: "User", value: response.userId, mono: true },
            {
              label: "Act as",
              value: (
                <span className={styles.stackTight}>
                  {response.actAs.map((party) => (
                    <PartyId key={party} id={party} />
                  ))}
                </span>
              ),
            },
            { label: "Command id", value: <Id value={response.commandId} head={14} tail={6} what="the command id" /> },
          ]}
        />
        {response.outcome === "committed" ? (
          <>
            <ul className={styles.outcomes} aria-label="Events">
              {summarizeUpdate(response.update).map((event, index) => {
                const kind = presentEventKind(event.kind);
                return (
                  <li key={`${event.contractId}-${index}`} className={styles.outcome}>
                    <span className={styles.outcomeHead}>
                      <Badge tone={kind.tone} glyph={kind.glyph} size="sm">
                        {kind.label}
                      </Badge>
                      <Id value={event.contractId} head={10} tail={6} what="the contract id" />
                    </span>
                    <span className={styles.eventText}>{event.what}</span>
                    {event.kind === "created" ? (
                      <span>
                        <Button size="sm" icon="play" onClick={() => onExercise(event.templateId, event.contractId)}>
                          Exercise on it
                        </Button>
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            <details className={styles.disclosure}>
              <summary>The update as the node returned it</summary>
              <pre className={styles.code}>{JSON.stringify(response.update, null, 2)}</pre>
            </details>
          </>
        ) : null}
      </div>
    </Card>
  );
}

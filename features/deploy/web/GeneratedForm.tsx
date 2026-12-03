// Forms generated from DAR types, for the Submit tab: pickers for the templates, interfaces, and
// choices of the chosen package, read from a DAR Sandtable has, and an argument form built from
// the template's record or the choice's argument type. The form writes the JSON Ledger API's
// encoding into the tab's JSON arguments, which stay editable as a fallback. The logic is in
// shared/daml-forms.ts, shared/daml-json.ts, and shared/dar-types.ts.

import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import type { WebContext } from "@sandtable/model";
import { Button, Callout, CheckboxField, Id, IconButton, KeyValue, SegmentedControl, SelectField, Skeleton, TextareaField, TextField, cx } from "@sandtable/ui";
import { countFields, type FormField, type FormNode } from "../shared/daml-forms.ts";
import { encodeValue, initialValue, valueFromText, type FormValue, type ValueProblem } from "../shared/daml-json.ts";
import { argumentsForm, choiceLabel, commandTargets, findTarget, signatoriesText, type CommandTarget, type DamlTypesResponse } from "../shared/dar-types.ts";
import { deployRoutes } from "../shared/routes.ts";
import type { PartySuggestion, SubmitForm, SubmitMode } from "../shared/view.ts";
import { errorMessage } from "./common.tsx";
import styles from "./GeneratedForm.module.css";

// Under deploy/packages/, so an uploaded DAR refreshes it like the package lists.
const typesKey = (packageId: string): string => `deploy/packages/#types/${packageId}`;

export function useDarTypes(ctx: WebContext, packageId: string | undefined) {
  return ctx.useQuery(typesKey(packageId ?? ""), (signal) => ctx.api.call(deployRoutes.packageTypes, { params: { packageId: packageId ?? "" }, signal }), {
    enabled: packageId !== undefined,
  });
}

type TypesQuery = ReturnType<typeof useDarTypes>;

// Why the package offers nothing to pick, or null when it does.
function noPickers(types: TypesQuery, targets: readonly CommandTarget[], mode: SubmitMode): string | null {
  if (types.status === "idle") return "Choose a package to pick a template from its DAR";
  if (types.data === undefined) return types.status === "error" ? `No form from the DAR: ${errorMessage(types.error)}` : null;
  if (types.data.status === "unknown") return `The DAR's types are unknown: ${types.data.reason}`;
  if (targets.length > 0) return null;
  return mode === "create" ? "This package has no templates to create" : "This package has no templates or interfaces";
}

// What the command acts on: the template, or the template or interface and the choice. Picked from
// the package's DAR, with the picked template's id shown read-only, or typed, behind a small switch.
// Typing is all there is when the package has no readable DAR. `typed` draws the typed fields, which
// the tab owns; `focus` is set when the person has just switched to them.
export function TargetFields({
  types,
  mode,
  form,
  problems,
  onPick,
  typed,
}: {
  types: TypesQuery;
  mode: SubmitMode;
  form: SubmitForm;
  // The form's problems, shown once it has been sent.
  problems: Partial<Record<"templateId" | "choice", string>>;
  onPick: (changes: Partial<SubmitForm>) => void;
  typed: (focus: boolean) => ReactNode;
}) {
  const [typing, setTyping] = useState(false);
  // Set by a switch, so the fields it shows take the focus the switch button had. Cleared once they
  // have it, so fields that mount later, as after a package change, leave the focus alone.
  const [switched, setSwitched] = useState(false);
  useEffect(() => {
    if (switched) setSwitched(false);
  }, [switched]);
  const answer = types.data?.status === "read" ? types.data : undefined;
  const targets = answer === undefined ? [] : commandTargets(answer, mode);
  const target = findTarget(targets, form.templateId);
  const why = noPickers(types, targets, mode);
  if (types.data === undefined && types.status === "loading") {
    return (
      <div className={styles.pickers} aria-busy="true">
        <span role="status" className={styles.note}>
          Reading the package's DAR…
        </span>
        <Skeleton height={32} />
      </div>
    );
  }
  // A typed id the DAR does not have, such as one from "Exercise on it", stays in view to be edited.
  if (answer === undefined || targets.length === 0 || typing || (target === undefined && form.templateId.trim() !== "")) {
    return (
      <div className={styles.typedBlock}>
        {why === null ? null : <p className={styles.note}>{why}.</p>}
        {typed(switched)}
        {targets.length > 0 ? (
          <ModeSwitch
            onSwitch={() => {
              setTyping(false);
              setSwitched(true);
              if (target === undefined) onPick({ templateId: "", choice: "", argumentsText: "{}" });
            }}
          >
            Pick from the DAR instead
          </ModeSwitch>
        ) : null}
      </div>
    );
  }
  const signatories = target === undefined ? null : signatoriesText(target);
  const partial =
    answer.outcome.status === "full"
      ? null
      : `The DAR was read ${answer.outcome.status === "partial" ? "in part" : "only in part"}: ${answer.outcome.reasons.join("; ")}`;
  const choice = target?.choices.find((candidate) => candidate.name === form.choice.trim());
  return (
    <div className={styles.pickersBlock}>
      <div className={styles.pickers}>
        <SelectField
          label={mode === "create" ? "Template" : "Template or interface"}
          autoFocus={switched}
          error={problems.templateId}
          value={target?.id ?? ""}
          onChange={(event) => onPick({ templateId: event.target.value, choice: "", argumentsText: "{}" })}
          options={[
            ...(target === undefined ? [{ value: "", label: "Choose…" }] : []),
            ...targets.map((candidate) => ({ value: candidate.id, label: `${candidate.label}${candidate.kind === "interface" ? " (interface)" : ""}` })),
          ]}
        />
        {mode === "exercise" ? (
          <SelectField
            label="Choice"
            disabled={target === undefined}
            error={target === undefined ? undefined : problems.choice}
            value={choice?.name ?? ""}
            onChange={(event) => onPick({ choice: event.target.value, argumentsText: "{}" })}
            options={[
              ...(choice === undefined ? [{ value: "", label: target === undefined ? "Choose a template first" : "Choose…" }] : []),
              ...(target?.choices ?? []).map((candidate) => ({ value: candidate.name, label: choiceLabel(candidate) })),
            ]}
          />
        ) : null}
      </div>
      <KeyValue
        layout="inline"
        items={[
          ...(target === undefined ? [] : [{ label: "Id", value: <Id value={target.id} head={24} tail={28} what="the template id" /> }]),
          { label: "From", value: answer.source.fileName },
        ]}
      />
      {signatories === null || mode !== "create" ? null : <p className={styles.note}>{signatories}.</p>}
      {partial === null ? null : <p className={styles.note}>{partial}</p>}
      <ModeSwitch
        onSwitch={() => {
          setTyping(true);
          setSwitched(true);
        }}
      >
        {mode === "create" ? "Type a template id instead" : "Type a template id and choice instead"}
      </ModeSwitch>
    </div>
  );
}

// A small quiet button that swaps the picked fields for typed ones, and back.
function ModeSwitch({ onSwitch, children }: { onSwitch: () => void; children: ReactNode }) {
  return (
    <span className={styles.modeSwitch}>
      <Button size="sm" variant="ghost" onClick={onSwitch}>
        {children}
      </Button>
    </span>
  );
}

// The argument form for the picked template or choice. `children` is the JSON editor, shown when
// there is no form, or when JSON is chosen.
export function ArgumentsEditor({
  types,
  mode,
  form,
  parties,
  showProblems,
  onArguments,
  onBlock,
  children,
}: {
  types: DamlTypesResponse | undefined;
  mode: SubmitMode;
  form: SubmitForm;
  // Suggested in Party fields: the chosen validator's parties first, then the others.
  parties: readonly PartySuggestion[];
  showProblems: boolean;
  onArguments: (text: string) => void;
  // A reason the form cannot be submitted yet, or null.
  onBlock: (reason: string | null) => void;
  children: ReactNode;
}) {
  const [inputMode, setInputMode] = useState<"form" | "json">("form");
  const [edited, setEdited] = useState<{ key: string; value: FormValue } | null>(null);
  const [misfit, setMisfit] = useState<ValueProblem[]>([]);

  const generated = useMemo(() => {
    if (types?.status !== "read") return null;
    const target = findTarget(commandTargets(types, mode), form.templateId);
    if (target === undefined) return { reason: "Choose a template from the DAR above to fill in its arguments as a form" };
    return argumentsForm(types, target, mode, form.choice);
  }, [types, mode, form.templateId, form.choice]);
  const node = generated !== null && "node" in generated ? generated.node : null;
  const key = `${mode}|${form.templateId.trim()}|${form.choice.trim()}`;
  // Until it is edited, the form shows what the JSON arguments hold, when that fits.
  const value = node === null ? null : edited !== null && edited.key === key ? edited.value : valueFromText(node, form.argumentsText).value;
  const encoded = node === null || value === null ? null : encodeValue(node, value);
  const encodedText = encoded === null || !encoded.ok ? null : JSON.stringify(encoded.json, null, 2);
  const problems = encoded === null || encoded.ok ? [] : encoded.problems;
  const formActive = node !== null && inputMode === "form";

  useEffect(() => {
    if (!formActive) {
      onBlock(null);
      return;
    }
    if (encodedText !== null) {
      if (encodedText !== form.argumentsText) onArguments(encodedText);
      onBlock(null);
    } else onBlock(`${problems.length} ${problems.length === 1 ? "value needs" : "values need"} attention in the arguments`);
    // onArguments and onBlock are new on every render; what they report is in the other dependencies.
  }, [formActive, encodedText, problems.length, form.argumentsText]);

  function switchTo(next: "form" | "json"): void {
    if (next === "form" && node !== null) {
      const fromText = valueFromText(node, form.argumentsText);
      setMisfit(fromText.problems);
      setEdited({ key, value: fromText.value });
    }
    setInputMode(next);
  }

  if (node === null) {
    return (
      <ArgumentsSection>
        {generated !== null && "reason" in generated ? <p className={styles.note}>{generated.reason}.</p> : null}
        {children}
      </ArgumentsSection>
    );
  }
  const byPath = new Map(problems.map((problem) => [problem.path, problem.message]));
  return (
    <ArgumentsSection
      switcher={
        <SegmentedControl<"form" | "json">
          label="Arguments as"
          size="sm"
          value={inputMode}
          onChange={switchTo}
          options={[
            { value: "form", label: "Form" },
            { value: "json", label: "JSON" },
          ]}
        />
      }
    >
      {inputMode === "json" ? (
        children
      ) : (
        <>
          {misfit.length > 0 ? (
            <Callout tone="warn" title="The JSON arguments did not fit the form" role="status">
              <p className={styles.note}>The form starts empty instead.</p>
              <p className={styles.note}>{misfit.map((problem) => `${problem.path === "" ? "" : `${problem.path}: `}${problem.message}`).join("; ")}</p>
            </Callout>
          ) : null}
          {countFields(node) === 0 ? <p className={styles.note}>No arguments to fill in.</p> : null}
          <ValueEditor
            field={{ name: "", required: true, node }}
            value={value ?? initialValue(node)}
            onChange={(next) => setEdited({ key, value: next })}
            path=""
            problems={byPath}
            showProblems={showProblems}
          />
          <Suggestions id="deploy-party-ids" options={parties} />
          <div className={styles.formActions}>
            <Button size="sm" variant="ghost" onClick={() => setEdited({ key, value: initialValue(node) })}>
              Clear the form
            </Button>
          </div>
        </>
      )}
    </ArgumentsSection>
  );
}

// Suggestions for a text field, on a native datalist: the field still takes any text. Each shows its
// label, such as a party's id beside its alias, where it has one.
export function Suggestions({ id, options }: { id: string; options: readonly PartySuggestion[] }) {
  return (
    <datalist id={id}>
      {options.map((option) => (
        <option key={option.value} value={option.value} label={option.label === "" ? undefined : option.label} />
      ))}
    </datalist>
  );
}

// The arguments part of the command form: a small heading, the switch between the form and JSON
// when there is a form, and the editor.
function ArgumentsSection({ switcher, children }: { switcher?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section className={styles.arguments} aria-labelledby={id}>
      <div className={styles.argumentsHead}>
        <h3 id={id} className={styles.argumentsTitle}>
          Arguments
        </h3>
        {switcher}
      </div>
      {children}
    </section>
  );
}

const PLACEHOLDERS: Partial<Record<FormNode["kind"], string>> = {
  party: "alice::1220…",
  int64: "0",
  numeric: "0.0",
  timestamp: "2030-01-01T00:00:00Z",
  date: "2030-01-01",
  contractId: "00…",
};

function join(path: string, part: string): string {
  return path === "" ? part : `${path}.${part}`;
}

interface EditorProps {
  field: FormField;
  value: FormValue;
  onChange: (value: FormValue) => void;
  path: string;
  problems: ReadonlyMap<string, string>;
  showProblems: boolean;
}

function ValueEditor({ field, value, onChange, path, problems, showProblems }: EditorProps) {
  const { node } = field;
  const label = field.name === "" ? node.type : field.name;
  const problem = problems.get(path);
  switch (node.kind) {
    case "unit":
      return null;
    case "bool":
      return (
        <CheckboxField
          label={label}
          hint={node.type}
          checked={value.kind === "bool" && value.value}
          onChange={(event) => onChange({ kind: "bool", value: event.target.checked })}
        />
      );
    case "enum":
      return (
        <SelectField
          label={label}
          hint={node.type}
          value={value.kind === "text" ? value.text : ""}
          onChange={(event) => onChange({ kind: "text", text: event.target.value })}
          error={problem}
          options={node.constructors.map((constructor) => ({ value: constructor, label: constructor }))}
        />
      );
    case "text":
    case "party":
    case "int64":
    case "numeric":
    case "timestamp":
    case "date":
    case "contractId": {
      const text = value.kind === "text" ? value.text : "";
      return (
        <TextField
          label={label}
          hint={node.kind === "contractId" ? `ContractId ${node.type}` : node.type}
          value={text}
          placeholder={PLACEHOLDERS[node.kind]}
          list={node.kind === "party" ? "deploy-party-ids" : undefined}
          onChange={(event) => onChange({ kind: "text", text: event.target.value })}
          error={showProblems || text.trim() !== "" ? problem : undefined}
        />
      );
    }
    case "json":
      return (
        <TextareaField
          className={styles.wide}
          label={label}
          hint={`${node.type}. As JSON: ${node.reason}.`}
          mono
          rows={3}
          spellCheck={false}
          value={value.kind === "json" ? value.text : ""}
          onChange={(event) => onChange({ kind: "json", text: event.target.value })}
          error={problem !== undefined && showProblems ? problem : undefined}
        />
      );
    case "record": {
      if (value.kind !== "record") return null;
      const fields = node.fields.map((child) => (
        <ValueEditor
          key={child.name}
          field={child}
          value={value.fields[child.name] ?? initialValue(child.node)}
          onChange={(next) => onChange({ kind: "record", fields: { ...value.fields, [child.name]: next } })}
          path={join(path, child.name)}
          problems={problems}
          showProblems={showProblems}
        />
      ));
      // The top-level record is the form itself.
      if (path === "") return <div className={styles.fields}>{fields}</div>;
      return (
        <Group label={label} type={node.type}>
          {fields}
        </Group>
      );
    }
    case "variant": {
      if (value.kind !== "variant") return null;
      const chosen = node.constructors.find((constructor) => constructor.name === value.tag);
      return (
        <Group label={label} type={node.type}>
          <SelectField
            label="Constructor"
            value={value.tag}
            error={problem}
            onChange={(event) => {
              const next = node.constructors.find((constructor) => constructor.name === event.target.value);
              if (next !== undefined) onChange({ kind: "variant", tag: next.name, value: initialValue(next.node) });
            }}
            options={node.constructors.map((constructor) => ({ value: constructor.name, label: constructor.name }))}
          />
          {chosen === undefined ? null : (
            <ValueEditor
              field={chosen}
              value={value.value}
              onChange={(next) => onChange({ kind: "variant", tag: value.tag, value: next })}
              path={join(path, chosen.name)}
              problems={problems}
              showProblems={showProblems}
            />
          )}
        </Group>
      );
    }
    case "optional": {
      if (value.kind !== "optional") return null;
      return (
        <Group label={label} type={node.type}>
          <CheckboxField
            label="Set a value"
            hint="Left unset, it is None"
            checked={value.value !== null}
            onChange={(event) => onChange({ kind: "optional", value: event.target.checked ? initialValue(node.of) : null })}
          />
          {value.value === null ? null : (
            <ValueEditor
              field={{ name: field.name === "" ? node.of.type : field.name, required: true, node: node.of }}
              value={value.value}
              onChange={(next) => onChange({ kind: "optional", value: next })}
              path={path}
              problems={problems}
              showProblems={showProblems}
            />
          )}
        </Group>
      );
    }
    case "list": {
      if (value.kind !== "list") return null;
      return (
        <Group label={label} type={node.type}>
          {value.items.length === 0 ? <p className={styles.note}>Empty list.</p> : null}
          {value.items.map((item, index) => (
            <div className={styles.item} key={index}>
              <ValueEditor
                field={{ name: `${field.name}[${index}]`, required: true, node: node.of }}
                value={item}
                onChange={(next) => onChange({ kind: "list", items: value.items.map((old, at) => (at === index ? next : old)) })}
                path={`${path}[${index}]`}
                problems={problems}
                showProblems={showProblems}
              />
              <IconButton
                icon="trash"
                size="sm"
                label={`Remove ${field.name === "" ? "item" : field.name}[${index}]`}
                className={styles.remove}
                onClick={() => onChange({ kind: "list", items: value.items.filter((_, at) => at !== index) })}
              />
            </div>
          ))}
          <div className={styles.formActions}>
            <Button size="sm" icon="plus" onClick={() => onChange({ kind: "list", items: [...value.items, initialValue(node.of)] })}>
              Add an item
            </Button>
          </div>
        </Group>
      );
    }
    case "textMap":
    case "genMap": {
      if (value.kind !== "map") return null;
      const keyNode: FormNode = node.kind === "textMap" ? { kind: "text", type: "Text" } : node.key;
      const valueNode = node.kind === "textMap" ? node.of : node.value;
      const update = (index: number, entry: { key: FormValue; value: FormValue }) =>
        onChange({ kind: "map", entries: value.entries.map((old, at) => (at === index ? entry : old)) });
      return (
        <Group label={label} type={node.type}>
          {value.entries.map((entry, index) => (
            <div className={styles.item} key={index}>
              <ValueEditor
                field={{ name: "key", required: true, node: keyNode }}
                value={entry.key}
                onChange={(next) => update(index, { ...entry, key: next })}
                path={`${path}{${index}}.key`}
                problems={problems}
                showProblems={showProblems}
              />
              <ValueEditor
                field={{ name: "value", required: true, node: valueNode }}
                value={entry.value}
                onChange={(next) => update(index, { ...entry, value: next })}
                path={`${path}{${index}}.value`}
                problems={problems}
                showProblems={showProblems}
              />
              <IconButton
                icon="trash"
                size="sm"
                label={`Remove entry ${index + 1} of ${label}`}
                className={styles.remove}
                onClick={() => onChange({ kind: "map", entries: value.entries.filter((_, at) => at !== index) })}
              />
            </div>
          ))}
          {value.entries.length === 0 ? <p className={styles.note}>No entries.</p> : null}
          <div className={styles.formActions}>
            <Button
              size="sm"
              icon="plus"
              onClick={() => onChange({ kind: "map", entries: [...value.entries, { key: initialValue(keyNode), value: initialValue(valueNode) }] })}
            >
              Add an entry
            </Button>
          </div>
        </Group>
      );
    }
  }
}

// A record, variant, optional, list, or map inside the form: its fields under a quiet rule at the
// left, so nesting reads without a box in a box.
function Group({ label, type, children }: { label: string; type: string; children: ReactNode }) {
  return (
    <fieldset className={cx(styles.group, styles.wide)}>
      <legend className={styles.legend}>
        {label}
        {label === type ? null : <span className={styles.type}>{type}</span>}
      </legend>
      <div className={styles.groupBody}>{children}</div>
    </fieldset>
  );
}

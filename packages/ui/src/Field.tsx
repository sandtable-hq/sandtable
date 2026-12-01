import { useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { cx } from "./cx.ts";
import { Icon } from "./Icon.tsx";
import type { IconName } from "./icons.ts";
import { VisuallyHidden } from "./VisuallyHidden.tsx";
import styles from "./Field.module.css";

interface FieldText {
  label: ReactNode;
  hint?: ReactNode;
  /** Shown under the control and sets aria-invalid. */
  error?: ReactNode;
}

function describedBy(hintId: string, errorId: string, hint: ReactNode, error: ReactNode): string | undefined {
  const ids = [hint ? hintId : null, error ? errorId : null].filter((id): id is string => id !== null);
  return ids.length > 0 ? ids.join(" ") : undefined;
}

/** The label above, and the hint and error under, any control. */
function FieldShell({
  controlId,
  label,
  hint,
  error,
  className,
  children,
}: FieldText & { controlId: string; className?: string | undefined; children: ReactNode }) {
  return (
    <div className={cx(styles.field, className)}>
      <label className={styles.label} htmlFor={controlId}>
        {label}
      </label>
      {children}
      <FieldMessages id={controlId} hint={hint} error={error} />
    </div>
  );
}

function FieldMessages({ id, hint, error }: { id: string; hint: ReactNode; error: ReactNode }) {
  return (
    <>
      {hint ? (
        <p id={`${id}-hint`} className={styles.hint}>
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className={styles.error}>
          <Icon name="alert" size={14} className={styles.errorIcon} />
          <span>{error}</span>
        </p>
      ) : null}
    </>
  );
}

export interface FieldRowProps {
  children: ReactNode;
  className?: string | undefined;
}

/**
 * Fields side by side, wrapping when narrow, with every other child (a button, a group of buttons)
 * level with the fields' controls: under the labels, whatever hints or errors the fields show.
 * Fields share the row; give one a `className` to fix its width.
 */
export function FieldRow({ children, className }: FieldRowProps) {
  return <div className={cx(styles.row, className)}>{children}</div>;
}

export type TextFieldProps = FieldText &
  Omit<InputHTMLAttributes<HTMLInputElement>, "children"> & {
    /** Sets the value in the monospace face, for ids, addresses, and tokens. */
    mono?: boolean | undefined;
  };

/** A labeled native input, with an optional hint and error. */
export function TextField({ label, hint, error, className, id, mono = false, ...input }: TextFieldProps) {
  const generated = useId();
  const inputId = id ?? generated;
  return (
    <FieldShell controlId={inputId} label={label} hint={hint} error={error} className={className}>
      <input
        id={inputId}
        className={cx(styles.control, mono && styles.mono)}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(`${inputId}-hint`, `${inputId}-error`, hint, error)}
        {...input}
      />
    </FieldShell>
  );
}

export type TextareaFieldProps = FieldText &
  Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "children"> & {
    mono?: boolean | undefined;
  };

/** A labeled native textarea that grows only when the person drags it. */
export function TextareaField({ label, hint, error, className, id, mono = false, rows = 4, ...textarea }: TextareaFieldProps) {
  const generated = useId();
  const textareaId = id ?? generated;
  return (
    <FieldShell controlId={textareaId} label={label} hint={hint} error={error} className={className}>
      <textarea
        id={textareaId}
        rows={rows}
        className={cx(styles.control, styles.textarea, mono && styles.mono)}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(`${textareaId}-hint`, `${textareaId}-error`, hint, error)}
        {...textarea}
      />
    </FieldShell>
  );
}

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean | undefined;
}

/** Options under a heading, on a native optgroup. */
export interface SelectOptionGroup {
  group: string;
  options: readonly SelectOption[];
}

export type SelectFieldProps = FieldText &
  Omit<SelectHTMLAttributes<HTMLSelectElement>, "children"> & {
    /** Options, and groups of options under a heading, in the order shown. */
    options: readonly (SelectOption | SelectOptionGroup)[];
  };

function renderOption(option: SelectOption) {
  return (
    <option key={option.value} value={option.value} disabled={option.disabled}>
      {option.label}
    </option>
  );
}

/** A labeled native select. */
export function SelectField({ label, hint, error, options, className, id, ...select }: SelectFieldProps) {
  const generated = useId();
  const selectId = id ?? generated;
  return (
    <FieldShell controlId={selectId} label={label} hint={hint} error={error} className={className}>
      <span className={styles.selectWrap}>
        <select
          id={selectId}
          className={cx(styles.control, styles.select)}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(`${selectId}-hint`, `${selectId}-error`, hint, error)}
          {...select}
        >
          {options.map((entry) =>
            "group" in entry ? (
              <optgroup key={`group:${entry.group}`} label={entry.group}>
                {entry.options.map(renderOption)}
              </optgroup>
            ) : (
              renderOption(entry)
            ),
          )}
        </select>
        <Icon name="chevron-down" size={14} className={styles.selectIcon} />
      </span>
    </FieldShell>
  );
}

export type CheckboxFieldProps = FieldText & Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "children">;

/** A native checkbox with its label to the right. */
export function CheckboxField({ label, hint, error, className, id, ...input }: CheckboxFieldProps) {
  const generated = useId();
  const inputId = id ?? generated;
  return (
    <div className={cx(styles.field, className)}>
      <div className={styles.choiceRow}>
        <input
          id={inputId}
          type="checkbox"
          className={styles.checkbox}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(`${inputId}-hint`, `${inputId}-error`, hint, error)}
          {...input}
        />
        <div className={styles.choiceText}>
          <label className={styles.choiceLabel} htmlFor={inputId}>
            {label}
          </label>
          <FieldMessages id={inputId} hint={hint} error={error} />
        </div>
      </div>
    </div>
  );
}

export type SwitchFieldProps = FieldText & Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "children" | "role">;

/** An on and off setting that takes effect at once, on a native checkbox with the switch role. */
export function SwitchField({ label, hint, error, className, id, ...input }: SwitchFieldProps) {
  const generated = useId();
  const inputId = id ?? generated;
  return (
    <div className={cx(styles.field, className)}>
      <div className={styles.choiceRow}>
        <input
          id={inputId}
          type="checkbox"
          role="switch"
          className={styles.switch}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(`${inputId}-hint`, `${inputId}-error`, hint, error)}
          {...input}
        />
        <div className={styles.choiceText}>
          <label className={styles.choiceLabel} htmlFor={inputId}>
            {label}
          </label>
          <FieldMessages id={inputId} hint={hint} error={error} />
        </div>
      </div>
    </div>
  );
}

export interface RadioOption<Value extends string> {
  value: Value;
  label: ReactNode;
  hint?: ReactNode;
  disabled?: boolean | undefined;
}

export interface RadioGroupProps<Value extends string> {
  label: ReactNode;
  value: Value | null;
  options: readonly RadioOption<Value>[];
  onChange: (value: Value) => void;
  hint?: ReactNode;
  error?: ReactNode;
  /** Lays the options out in a row instead of a column. */
  inline?: boolean | undefined;
  disabled?: boolean | undefined;
  className?: string | undefined;
}

/** One choice out of a few, each with room for a hint, on native radio buttons. */
export function RadioGroup<Value extends string>({
  label,
  value,
  options,
  onChange,
  hint,
  error,
  inline = false,
  disabled,
  className,
}: RadioGroupProps<Value>) {
  const name = useId();
  return (
    <fieldset
      className={cx(styles.fieldset, className)}
      aria-describedby={describedBy(`${name}-hint`, `${name}-error`, hint, error)}
      aria-invalid={error ? true : undefined}
      disabled={disabled}
    >
      <legend className={styles.label}>{label}</legend>
      <div className={cx(styles.options, inline && styles.inlineOptions)}>
        {options.map((option) => {
          const optionId = `${name}-${option.value}`;
          return (
            <div key={option.value} className={styles.choiceRow}>
              <input
                id={optionId}
                type="radio"
                name={name}
                className={styles.radio}
                value={option.value}
                checked={option.value === value}
                disabled={option.disabled}
                aria-describedby={option.hint ? `${optionId}-hint` : undefined}
                onChange={() => onChange(option.value)}
              />
              <div className={styles.choiceText}>
                <label className={styles.choiceLabel} htmlFor={optionId}>
                  {option.label}
                </label>
                {option.hint ? (
                  <p id={`${optionId}-hint`} className={styles.hint}>
                    {option.hint}
                  </p>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
      <FieldMessages id={name} hint={hint} error={error} />
    </fieldset>
  );
}

export interface SegmentedOption<Value extends string> {
  value: Value;
  label: string;
  icon?: IconName | undefined;
}

export interface SegmentedControlProps<Value extends string> {
  /** Names the group for assistive technology. */
  label: string;
  value: Value;
  options: readonly SegmentedOption<Value>[];
  onChange: (value: Value) => void;
  size?: "sm" | "md" | undefined;
  /** Shows only the icons. Each label stays as the accessible name and the tooltip. */
  iconOnly?: boolean | undefined;
  /** Stretches across its container, the options sharing the width. */
  block?: boolean | undefined;
  className?: string | undefined;
}

/** A small set of exclusive choices, on native radio buttons. */
export function SegmentedControl<Value extends string>({
  label,
  value,
  options,
  onChange,
  size = "md",
  iconOnly = false,
  block = false,
  className,
}: SegmentedControlProps<Value>) {
  const name = useId();
  return (
    <fieldset className={cx(styles.segmented, styles[`seg-${size}`], block && styles.block, iconOnly && styles.iconOnly, className)}>
      <legend className={styles.legend}>{label}</legend>
      {options.map((option) => (
        <label key={option.value} className={styles.segment} title={iconOnly ? option.label : undefined}>
          <input type="radio" name={name} value={option.value} checked={option.value === value} onChange={() => onChange(option.value)} />
          <span className={styles.segmentFace}>
            {option.icon ? <Icon name={option.icon} size={size === "sm" ? 14 : 16} /> : null}
            {iconOnly && option.icon ? <VisuallyHidden>{option.label}</VisuallyHidden> : <span>{option.label}</span>}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

import { useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from "react";
import { cx } from "./cx.ts";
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

export type TextFieldProps = FieldText & Omit<InputHTMLAttributes<HTMLInputElement>, "children">;

/** A labeled native input, with an optional hint and error. */
export function TextField({ label, hint, error, className, id, ...input }: TextFieldProps) {
  const generated = useId();
  const inputId = id ?? generated;
  const hintId = `${inputId}-hint`;
  const errorId = `${inputId}-error`;
  return (
    <div className={cx(styles.field, className)}>
      <label className={styles.label} htmlFor={inputId}>
        {label}
      </label>
      <input
        id={inputId}
        className={styles.control}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(hintId, errorId, hint, error)}
        {...input}
      />
      {hint ? (
        <p id={hintId} className={styles.hint}>
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className={styles.error}>
          {error}
        </p>
      ) : null}
    </div>
  );
}

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean | undefined;
}

export type SelectFieldProps = FieldText & Omit<SelectHTMLAttributes<HTMLSelectElement>, "children"> & { options: readonly SelectOption[] };

/** A labeled native select. */
export function SelectField({ label, hint, error, options, className, id, ...select }: SelectFieldProps) {
  const generated = useId();
  const selectId = id ?? generated;
  const hintId = `${selectId}-hint`;
  const errorId = `${selectId}-error`;
  return (
    <div className={cx(styles.field, className)}>
      <label className={styles.label} htmlFor={selectId}>
        {label}
      </label>
      <select
        id={selectId}
        className={styles.control}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(hintId, errorId, hint, error)}
        {...select}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </option>
        ))}
      </select>
      {hint ? (
        <p id={hintId} className={styles.hint}>
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className={styles.error}>
          {error}
        </p>
      ) : null}
    </div>
  );
}

export type CheckboxFieldProps = Omit<FieldText, "error"> & Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "children">;

/** A native checkbox with its label to the right. */
export function CheckboxField({ label, hint, className, id, ...input }: CheckboxFieldProps) {
  const generated = useId();
  const inputId = id ?? generated;
  const hintId = `${inputId}-hint`;
  return (
    <div className={cx(styles.field, className)}>
      <div className={styles.checkboxRow}>
        <input id={inputId} type="checkbox" aria-describedby={hint ? hintId : undefined} {...input} />
        <div>
          <label className={styles.label} htmlFor={inputId}>
            {label}
          </label>
          {hint ? (
            <p id={hintId} className={styles.hint}>
              {hint}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export interface SegmentedControlProps<Value extends string> {
  /** Names the group for assistive technology. */
  label: string;
  value: Value;
  options: readonly { value: Value; label: string }[];
  onChange: (value: Value) => void;
  className?: string | undefined;
}

/** A small set of exclusive choices, on native radio buttons. */
export function SegmentedControl<Value extends string>({ label, value, options, onChange, className }: SegmentedControlProps<Value>) {
  const name = useId();
  return (
    <fieldset className={cx(styles.segmented, className)}>
      <legend className={styles.legend}>{label}</legend>
      {options.map((option) => (
        <label key={option.value} className={styles.segment}>
          <input type="radio" name={name} value={option.value} checked={option.value === value} onChange={() => onChange(option.value)} />
          <span>{option.label}</span>
        </label>
      ))}
    </fieldset>
  );
}

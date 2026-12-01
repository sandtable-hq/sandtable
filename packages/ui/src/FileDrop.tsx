import { useId, useState, type DragEvent, type ReactNode } from "react";
import { cx } from "./cx.ts";
import { Icon } from "./Icon.tsx";
import type { IconName } from "./icons.ts";
import styles from "./FileDrop.module.css";

export interface FileDropProps {
  /** Names the file input for assistive technology, such as "DAR file". */
  label: string;
  /** The file chosen, or null. Its name becomes the title. */
  file: File | null;
  onFile: (file: File | null) => void;
  /** File types, as the native input takes them, such as ".dar". */
  accept?: string | undefined;
  /** The title while no file is chosen. */
  prompt?: ReactNode;
  /** The line under the title, such as the largest size taken, or the chosen file's size. */
  hint?: ReactNode;
  /** What is wrong with the chosen file. Shown under the target and sets aria-invalid. */
  error?: ReactNode;
  icon?: IconName | undefined;
  disabled?: boolean | undefined;
  className?: string | undefined;
}

/**
 * A native file input stretched over a calm target: a click or Enter opens the browser's picker, and
 * a file dropped on it lands in the input as if picked. The input keeps its keyboard and screen
 * reader behavior; the target only draws it.
 */
export function FileDrop({
  label,
  file,
  onFile,
  accept,
  prompt = "Choose a file, or drop it here",
  hint,
  error,
  icon = "plus",
  disabled,
  className,
}: FileDropProps) {
  const ids = useId();
  const [over, setOver] = useState(false);
  const drag = (inside: boolean) => (event: DragEvent) => {
    if (event.dataTransfer.types.includes("Files")) setOver(inside);
  };
  const describedBy = [`${ids}-title`, hint ? `${ids}-hint` : null, error ? `${ids}-error` : null].filter((id) => id !== null).join(" ");
  return (
    <div className={cx(styles.field, className)}>
      <div
        className={cx(styles.drop, over && styles.over, error ? styles.invalid : null, disabled && styles.disabled)}
        onDragEnter={drag(true)}
        onDragLeave={drag(false)}
        onDrop={() => setOver(false)}
      >
        <input
          type="file"
          accept={accept}
          disabled={disabled}
          className={styles.input}
          aria-label={label}
          aria-describedby={describedBy}
          aria-invalid={error ? true : undefined}
          onChange={(event) => onFile(event.target.files?.[0] ?? null)}
        />
        <span className={styles.icon}>
          <Icon name={icon} size={20} />
        </span>
        <span id={`${ids}-title`} className={styles.title}>
          {file === null ? prompt : file.name}
        </span>
        {hint ? (
          <span id={`${ids}-hint`} className={styles.hint}>
            {hint}
          </span>
        ) : null}
      </div>
      {error ? (
        <p id={`${ids}-error`} className={styles.error}>
          <Icon name="alert" size={14} className={styles.errorIcon} />
          <span>{error}</span>
        </p>
      ) : null}
    </div>
  );
}

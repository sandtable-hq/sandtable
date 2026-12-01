import { useEffect, useId, useRef, type ReactNode } from "react";
import { Button, IconButton } from "./Button.tsx";
import { cx } from "./cx.ts";
import { Icon } from "./Icon.tsx";
import styles from "./Dialog.module.css";
import tones from "./tones.module.css";

export interface DialogProps {
  open: boolean;
  /** Called on Escape, on the close button, and on a click on the backdrop. */
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  /** Marks the dialog with the tone's icon: warn for disruptive, danger for destructive. */
  tone?: "warn" | "danger" | undefined;
  size?: "md" | "lg" | undefined;
}

/** A modal on the native dialog element, which handles focus, the top layer, and inertness. */
export function Dialog({ open, onClose, title, description, children, footer, tone, size = "md" }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className={cx(styles.dialog, size === "lg" && styles.lg, tone && tones[tone])}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onCancel={(event) => {
        // Escape: let the owner decide, so `open` stays the single source of truth.
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        // A click on the dialog element itself, not its content, is a click on the backdrop.
        if (event.target === event.currentTarget) onClose();
      }}
    >
      {open ? (
        <div className={styles.inner}>
          <header className={styles.header}>
            {tone ? (
              <span className={styles.toneMark}>
                <Icon name="alert" size={18} />
              </span>
            ) : null}
            <div className={styles.heading}>
              <h2 id={titleId} className={styles.title}>
                {title}
              </h2>
              {description ? (
                <p id={descriptionId} className={styles.description}>
                  {description}
                </p>
              ) : null}
            </div>
            <IconButton icon="x" size="sm" label="Close" className={styles.close} onClick={onClose} />
          </header>
          {children ? <div className={styles.body}>{children}</div> : null}
          {footer ? <footer className={styles.footer}>{footer}</footer> : null}
        </div>
      ) : null}
    </dialog>
  );
}

export interface ConfirmDialogProps {
  open: boolean;
  title: ReactNode;
  /** What will be interrupted or lost. Shown before anything runs. */
  consequences: readonly string[];
  confirmLabel: string;
  tone: "warn" | "danger";
  busy?: boolean | undefined;
  onConfirm: () => void;
  onCancel: () => void;
  children?: ReactNode;
}

/**
 * Asks before a disruptive or destructive action and states what it
 * interrupts or loses (AGENTS.md, Correctness).
 */
export function ConfirmDialog({ open, title, consequences, confirmLabel, tone, busy = false, onConfirm, onCancel, children }: ConfirmDialogProps) {
  return (
    <Dialog
      open={open}
      onClose={busy ? () => {} : onCancel}
      title={title}
      tone={tone}
      footer={
        <>
          <Button onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          <Button variant={tone === "danger" ? "danger" : "warn"} onClick={onConfirm} busy={busy} autoFocus>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <section className={cx(styles.consequences, tones[tone])} aria-label="What this interrupts or loses">
        <h3>
          <Icon name="alert" size={14} />
          {tone === "danger" ? "Data will be lost" : "This interrupts running nodes"}
        </h3>
        <ul>
          {consequences.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      </section>
      {children}
    </Dialog>
  );
}

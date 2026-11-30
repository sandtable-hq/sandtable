import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import { cx } from "./cx.ts";
import styles from "./Button.module.css";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "warn" | "danger";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant | undefined;
  size?: "sm" | "md" | undefined;
  /** Shows a spinner and blocks clicks while an action runs. */
  busy?: boolean | undefined;
  icon?: ReactNode;
  ref?: Ref<HTMLButtonElement> | undefined;
}

/** A native button. Use `warn` for a disruptive action and `danger` for a destructive one. */
export function Button({ variant = "secondary", size = "md", busy = false, icon, className, children, disabled, type = "button", ref, ...rest }: ButtonProps) {
  return (
    <button
      ref={ref}
      type={type}
      className={cx(styles.button, styles[variant], styles[size], className)}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      {...rest}
    >
      {busy ? <span className={styles.spinner} aria-hidden="true" /> : icon}
      {children}
    </button>
  );
}

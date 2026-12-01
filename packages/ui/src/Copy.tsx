import { useEffect, useRef, useState } from "react";
import { Button, IconButton } from "./Button.tsx";
import { cx } from "./cx.ts";
import { truncateMiddle } from "./format.ts";
import { useOptionalToast } from "./Toast.tsx";
import { VisuallyHidden } from "./VisuallyHidden.tsx";
import styles from "./Copy.module.css";

type CopyState = "idle" | "copied" | "failed";

const RESET_MS = 1600;

/** Copies text to the clipboard and says how it went, for the button and for assistive technology. */
function useCopy(): [CopyState, (text: string) => Promise<boolean>] {
  const [state, setState] = useState<CopyState>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const copy = async (text: string) => {
    let next: CopyState;
    try {
      await navigator.clipboard.writeText(text);
      next = "copied";
    } catch {
      next = "failed";
    }
    setState(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), RESET_MS);
    return next === "copied";
  };
  return [state, copy];
}

export interface CopyButtonProps {
  text: string;
  /** What is copied, such as "the participant id". Names the button: "Copy the participant id". */
  what?: string | undefined;
  /** A word next to the icon. Without it the button is an icon only. */
  label?: string | undefined;
  size?: "sm" | "md" | undefined;
  variant?: "ghost" | "secondary" | undefined;
  className?: string | undefined;
}

/**
 * A button that copies a value. It turns into a check for a moment and announces "Copied". If the
 * browser refuses the clipboard, it says so, and in a toast when the app has a ToastProvider.
 */
export function CopyButton({ text, what = "the value", label, size = "sm", variant = "ghost", className }: CopyButtonProps) {
  const [state, copy] = useCopy();
  const toast = useOptionalToast();
  const name = `Copy ${what}`;
  const onClick = async () => {
    if (!(await copy(text))) toast?.show({ tone: "warn", title: "Could not copy", body: "The browser did not allow clipboard access." });
  };
  const icon = state === "copied" ? "check" : state === "failed" ? "alert" : "copy";
  return (
    <>
      {label ? (
        <Button
          size={size}
          variant={variant}
          icon={icon}
          onClick={() => void onClick()}
          aria-label={name}
          className={cx(state === "copied" && styles.copied, className)}
        >
          {state === "copied" ? "Copied" : label}
        </Button>
      ) : (
        <IconButton
          size={size}
          variant={variant}
          icon={icon}
          label={name}
          onClick={() => void onClick()}
          className={cx(state === "copied" && styles.copied, className)}
        />
      )}
      <span role="status" className={styles.live}>
        {state === "copied" ? `Copied ${what}` : state === "failed" ? "Could not copy" : ""}
      </span>
    </>
  );
}

export interface IdProps {
  /** The whole id. It is what gets copied, and the tooltip. */
  value: string;
  /** Characters kept at the start and the end. The middle becomes an ellipsis. */
  head?: number | undefined;
  tail?: number | undefined;
  /** Shows a copy button on hover and focus. On by default. */
  copy?: boolean | undefined;
  /** What the id is, such as "the party id", for the copy button's name. */
  what?: string | undefined;
  className?: string | undefined;
}

/** An id, offset, or hash: monospace, cut in the middle when long, with the whole value one copy away. */
export function Id({ value, head = 10, tail = 6, copy = true, what = "the id", className }: IdProps) {
  const short = truncateMiddle(value, head, tail);
  const cut = short !== value;
  return (
    <span className={cx(styles.id, className)}>
      <code className={styles.text} title={cut ? value : undefined}>
        {cut ? (
          <>
            <span aria-hidden="true">{short}</span>
            <VisuallyHidden>{value}</VisuallyHidden>
          </>
        ) : (
          value
        )}
      </code>
      {copy ? (
        <span className={styles.copy}>
          <CopyButton text={value} what={what} size="sm" />
        </span>
      ) : null}
    </span>
  );
}

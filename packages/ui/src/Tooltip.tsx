import {
  cloneElement,
  isValidElement,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from "react";
import { tooltipShift } from "./tooltip-shift.ts";
import { cx } from "./cx.ts";
import styles from "./Tooltip.module.css";

export interface TooltipProps {
  /** Extra words about the control. Never the only place something important is said. */
  content: ReactNode;
  /** One focusable element, such as a button. It gets `aria-describedby`. */
  children: ReactElement<{ "aria-describedby"?: string | undefined }>;
  placement?: "top" | "bottom" | undefined;
  className?: string | undefined;
}

/**
 * A short description that shows on hover and on keyboard focus, and hides on Escape. For icon
 * buttons, their `label` already gives a native tooltip: use this one for longer text.
 */
export function Tooltip({ content, children, placement = "top", className }: TooltipProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [shift, setShift] = useState(0);
  const tip = useRef<HTMLSpanElement>(null);

  // Keeps the tooltip inside the window: near an edge, as on a phone, it slides along its anchor.
  useLayoutEffect(() => {
    if (!open || tip.current === null) return;
    const rect = tip.current.getBoundingClientRect();
    setShift((current) => tooltipShift({ left: rect.left - current, right: rect.right - current }, window.innerWidth));
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const trigger = isValidElement(children) ? cloneElement(children, { "aria-describedby": id }) : children;
  return (
    <span
      className={cx(styles.wrap, className)}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
    >
      {trigger}
      <span
        id={id}
        ref={tip}
        role="tooltip"
        className={cx(styles.tip, styles[placement], open && styles.open)}
        style={{ "--st-tip-shift": `${shift}px` } as CSSProperties}
      >
        {content as ReactNode}
      </span>
    </span>
  );
}

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { IconButton } from "./Button.tsx";
import { cx } from "./cx.ts";
import { Icon } from "./Icon.tsx";
import type { IconName } from "./icons.ts";
import styles from "./Toast.module.css";
import tones from "./tones.module.css";

export type ToastTone = "neutral" | "ok" | "warn" | "danger";

export interface ToastInput {
  title: string;
  body?: string | undefined;
  tone?: ToastTone | undefined;
  /** Milliseconds before it goes away. Null keeps it until dismissed. Danger toasts stay by default. */
  timeoutMs?: number | null | undefined;
}

interface ToastItem {
  id: number;
  title: string;
  body: string | undefined;
  tone: ToastTone;
  timeoutMs: number | null;
}

export interface Toaster {
  show(toast: ToastInput): number;
  dismiss(id: number): void;
}

const ToastContext = createContext<Toaster | null>(null);

/** Holds the toasts and renders them in one live region. Put it once near the root. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<readonly ToastItem[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => {
    setItems((current) => current.filter((t) => t.id !== id));
  }, []);

  const show = useCallback((input: ToastInput) => {
    const id = nextId.current++;
    const tone = input.tone ?? "neutral";
    const timeoutMs = input.timeoutMs === undefined ? (tone === "danger" ? null : 5000) : input.timeoutMs;
    setItems((current) => [...current.slice(-4), { id, title: input.title, body: input.body, tone, timeoutMs }]);
    return id;
  }, []);

  const toaster = useMemo<Toaster>(() => ({ show, dismiss }), [show, dismiss]);

  return (
    <ToastContext value={toaster}>
      {children}
      <section className={styles.region} aria-label="Notifications" aria-live="polite">
        {items.map((item) => (
          <Toast key={item.id} item={item} onDismiss={dismiss} />
        ))}
      </section>
    </ToastContext>
  );
}

const TONE_ICON: Record<ToastTone, IconName> = { neutral: "info", ok: "check-circle", warn: "alert", danger: "alert" };

function Toast({ item, onDismiss }: { item: ToastItem; onDismiss: (id: number) => void }) {
  useEffect(() => {
    if (item.timeoutMs === null) return;
    const timer = setTimeout(() => onDismiss(item.id), item.timeoutMs);
    return () => clearTimeout(timer);
  }, [item.id, item.timeoutMs, onDismiss]);

  return (
    <div className={cx(styles.toast, tones[item.tone])} role={item.tone === "danger" ? "alert" : "status"}>
      <span className={styles.icon}>
        <Icon name={TONE_ICON[item.tone]} />
      </span>
      <div className={styles.text}>
        <p className={styles.title}>{item.title}</p>
        {item.body ? <p className={styles.body}>{item.body}</p> : null}
      </div>
      <IconButton icon="x" size="sm" label="Dismiss notification" className={styles.close} onClick={() => onDismiss(item.id)} />
    </div>
  );
}

/** The toaster from the nearest ToastProvider, or null without one. For kit components that work either way. */
export function useOptionalToast(): Toaster | null {
  return useContext(ToastContext);
}

/** The toaster from the nearest ToastProvider. */
export function useToast(): Toaster {
  const toaster = useContext(ToastContext);
  if (!toaster) throw new Error("useToast needs a ToastProvider above it");
  return toaster;
}

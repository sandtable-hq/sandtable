import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { cx } from "./cx.ts";
import styles from "./Tabs.module.css";

export interface TabItem<Id extends string = string> {
  id: Id;
  label: ReactNode;
  /** Makes the tab a link, so it can be opened in a new tab and its address copied. */
  href?: string | undefined;
  /** A number after the label, such as how many rows the view has. */
  count?: number | null | undefined;
  disabled?: boolean | undefined;
}

export interface TabsProps<Id extends string> {
  /** Names the set of views for assistive technology, such as "Deploy sections". */
  label: string;
  items: readonly TabItem<Id>[];
  current: Id;
  /** Called on a plain click. A click with a modifier key on a link is left to the browser. */
  onSelect: (id: Id) => void;
  className?: string | undefined;
}

function plainClick(event: MouseEvent): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

/**
 * The views of one screen, as an underlined row. Each view is its own address, so the tabs are
 * navigation: links marked with `aria-current`, not an ARIA tablist.
 */
export function Tabs<Id extends string>({ label, items, current, onSelect, className }: TabsProps<Id>) {
  const list = useRef<HTMLUListElement>(null);
  // On a narrow screen the row scrolls sideways: keep the current view's tab in sight, without
  // moving the page.
  useEffect(() => {
    const row = list.current;
    const tab = row?.querySelector<HTMLElement>("[aria-current]");
    if (!row || !tab) return;
    const start = tab.getBoundingClientRect().left - row.getBoundingClientRect().left + row.scrollLeft;
    const end = start + tab.getBoundingClientRect().width;
    if (start < row.scrollLeft) row.scrollLeft = start;
    else if (end > row.scrollLeft + row.clientWidth) row.scrollLeft = end - row.clientWidth;
  }, [current]);
  return (
    <nav className={cx(styles.tabs, className)} aria-label={label}>
      <ul ref={list} className={styles.list}>
        {items.map((item) => {
          const selected = item.id === current;
          const content = (
            <>
              <span className={styles.label}>{item.label}</span>
              {item.count !== undefined && item.count !== null ? <span className={styles.count}>{item.count}</span> : null}
            </>
          );
          return (
            <li key={item.id}>
              {item.href !== undefined && !item.disabled ? (
                <a
                  href={item.href}
                  className={styles.tab}
                  aria-current={selected ? "page" : undefined}
                  onClick={(event) => {
                    if (!plainClick(event)) return;
                    event.preventDefault();
                    onSelect(item.id);
                  }}
                >
                  {content}
                </a>
              ) : (
                <button
                  type="button"
                  className={styles.tab}
                  aria-current={selected ? "true" : undefined}
                  disabled={item.disabled}
                  onClick={() => onSelect(item.id)}
                >
                  {content}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

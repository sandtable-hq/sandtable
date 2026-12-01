import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Icon } from "@sandtable/ui";
import { pageHref } from "../links.ts";
import { search, type SearchEntry } from "../search.ts";
import styles from "./Search.module.css";

interface SearchDialogProps {
  open: boolean;
  index: readonly SearchEntry[];
  onClose: () => void;
}

/**
 * Search over titles, headings, and text, in a modal dialog. The field is a combobox: arrow keys move
 * through the results, Enter opens one, and Escape closes the dialog and returns focus where it was.
 */
export function SearchDialog({ open, index, onClose }: SearchDialogProps) {
  const dialog = useRef<HTMLDialogElement | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId();
  const results = useMemo(() => search(index, query), [index, query]);

  useEffect(() => {
    const element = dialog.current;
    if (element === null) return;
    if (open && !element.open) {
      setQuery("");
      setActive(0);
      element.showModal();
      input.current?.focus();
    } else if (!open && element.open) element.close();
  }, [open]);

  useEffect(() => setActive(0), [query]);

  // Keeps the active result in view as the arrow keys move.
  useEffect(() => {
    document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active, listId]);

  const go = (entry: SearchEntry): void => {
    window.location.hash = pageHref(entry.page, entry.anchor);
    onClose();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (results.length > 0) setActive((active + 1) % results.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (results.length > 0) setActive((active - 1 + results.length) % results.length);
    } else if (event.key === "Escape") {
      // One press closes the dialog, even with text in the field.
      event.preventDefault();
      onClose();
    } else if (event.key === "Enter") {
      const chosen = results[active];
      if (chosen !== undefined) {
        event.preventDefault();
        go(chosen.entry);
      }
    }
  };

  const activeId = results.length > 0 ? `${listId}-${active}` : undefined;

  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      aria-label="Search the docs"
      onClose={onClose}
      onClick={(event) => {
        // A click on the backdrop lands on the dialog itself, outside its panel.
        if (event.target === dialog.current) onClose();
      }}
    >
      <div className={styles.panel}>
        <div className={styles.field}>
          <Icon name="search" size={18} className={styles.fieldIcon} />
          <input
            ref={input}
            className={styles.input}
            type="text"
            enterKeyHint="search"
            placeholder="Search the docs"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
            role="combobox"
            aria-label="Search the docs"
            aria-expanded={results.length > 0}
            aria-controls={listId}
            aria-activedescendant={activeId}
            aria-autocomplete="list"
            autoComplete="off"
            spellCheck={false}
          />
          <button type="button" className={styles.close} onClick={onClose}>
            Esc
          </button>
        </div>
        <div className={styles.body}>
          {query.trim() === "" ? (
            <p className={styles.hint}>Search the titles, headings, and text of every page.</p>
          ) : results.length === 0 ? (
            <p className={styles.hint} role="status">
              No page mentions “{query.trim()}”. Try fewer or shorter words.
            </p>
          ) : null}
          <ul id={listId} role="listbox" aria-label="Results" className={styles.results} hidden={results.length === 0}>
            {results.map((result, position) => (
              <li
                key={`${result.entry.page}#${result.entry.anchor ?? ""}`}
                id={`${listId}-${position}`}
                role="option"
                aria-selected={position === active}
                className={styles.result}
                onMouseMove={() => setActive(position)}
                onClick={() => go(result.entry)}
              >
                <span className={styles.resultHead}>
                  <span className={styles.resultTitle}>
                    {result.entry.pageTitle}
                    {result.entry.heading !== null ? (
                      <>
                        <Icon name="chevron-right" size={12} className={styles.resultSep} />
                        {result.entry.heading}
                      </>
                    ) : null}
                  </span>
                  <span className={styles.resultSection}>{result.entry.section}</span>
                </span>
                {result.snippet !== null ? (
                  <span className={styles.snippet}>
                    {result.snippet.before}
                    <mark className={styles.mark}>{result.snippet.match}</mark>
                    {result.snippet.after}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
        <p className={styles.footer} aria-hidden="true">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> to move
          </span>
          <span>
            <kbd>Enter</kbd> to open
          </span>
          <span>
            <kbd>Esc</kbd> to close
          </span>
        </p>
      </div>
    </dialog>
  );
}

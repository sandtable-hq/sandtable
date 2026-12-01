import { useEffect, useState } from "react";
import { pageHref } from "../links.ts";
import type { Heading } from "@sandtable/markdown";
import type { Page } from "../site.ts";
import styles from "./Layout.module.css";

// Where a heading counts as the one being read: just under the sticky top bar.
const READING_LINE = 96;

/** The heading being read: the last one whose top has passed the reading line. */
function useCurrentHeading(headings: readonly Heading[]): string | null {
  const [current, setCurrent] = useState<string | null>(headings[0]?.id ?? null);
  useEffect(() => {
    let frame = 0;
    const update = (): void => {
      frame = 0;
      let found = headings[0]?.id ?? null;
      for (const heading of headings) {
        const element = document.getElementById(heading.id);
        if (element !== null && element.getBoundingClientRect().top <= READING_LINE) found = heading.id;
      }
      // At the bottom of the page, the last heading is the one being read even if it never reaches the line.
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) found = headings.at(-1)?.id ?? found;
      setCurrent(found);
    };
    const schedule = (): void => {
      if (frame === 0) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [headings]);
  return current;
}

/** "On this page": the page's level-2 and level-3 headings, with the one being read marked. */
export function Toc({ page, headings }: { page: Page; headings: readonly Heading[] }) {
  const current = useCurrentHeading(headings);
  return (
    <nav className={styles.toc} aria-label="On this page">
      <p className={styles.tocTitle}>On this page</p>
      <ul className={styles.tocList}>
        {headings.map((heading) => (
          <li key={heading.id} className={heading.level === 3 ? styles.tocSub : undefined}>
            <a className={styles.tocLink} href={pageHref(page.id, heading.id)} aria-current={heading.id === current ? "location" : undefined}>
              {heading.text}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

import { Icon } from "@sandtable/ui";
import { Mark } from "./Mark.tsx";
import styles from "./NoToken.module.css";

/** Shown when the page was opened without a session token. */
export function NoToken() {
  return (
    <main className={styles.page}>
      <div className={styles.brand}>
        <Mark size={28} />
        <span>Sandtable</span>
      </div>
      <section className={styles.card} aria-labelledby="no-token-title">
        <span className={styles.icon}>
          <Icon name="key" size={20} />
        </span>
        <h1 id="no-token-title" className={styles.title}>
          This page has no session token
        </h1>
        <p className={styles.text}>Open the address the Sandtable daemon printed when it started. It ends in a token:</p>
        <pre className={styles.example}>
          <code>
            http://127.0.0.1:&lt;port&gt;/<strong>#token=…</strong>
          </code>
        </pre>
        <p className={styles.note}>The token stays in this tab only, and is never sent in a query string.</p>
      </section>
    </main>
  );
}

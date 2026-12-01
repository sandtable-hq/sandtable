// The Examples screen under /apps/examples: the examples the person opened, the current one marked,
// each with the command that opens it; and a field that prepares another one from a git URL, a spec
// URL, or a folder (POST /api/apps/examples/prepare, for the session only): cloned or downloaded into
// the Sandtable home and reviewed, without starting it. Switching is the person's, in their
// terminal: one network runs at a time.

import { useState, type FormEvent, type ReactNode } from "react";
import type { WebContext } from "@sandtable/model";
import { Badge, Button, Callout, Card, CheckboxField, CopyButton, EmptyState, PageHeader, Skeleton, TextField, VisuallyHidden } from "@sandtable/ui";
import { appRoutes } from "../shared/routes.ts";
import type { ExampleList, PreparedExample } from "../shared/types.ts";
import { ONE_NETWORK_AT_A_TIME, preparedApproval, preparedSummary, recentRows, sourceHint, type RecentRow } from "./examples-view.ts";
import { ReviewBody } from "./ReviewBody.tsx";
import styles from "./Examples.module.css";

const KEY = "apps/examples";

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// An error from the API with its code, as the shell's client throws it.
function codeOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

export function ExamplesScreen({ ctx, tabs }: { ctx: WebContext; tabs: ReactNode }) {
  const list = ctx.useQuery<ExampleList>(KEY, (signal) => ctx.api.call(appRoutes.examples, { signal }));
  const [prepared, setPrepared] = useState<PreparedExample | null>(null);
  return (
    <div className={styles.screen}>
      <PageHeader
        title="Examples"
        description="The examples you opened, and any other one to look at before you open it."
        actions={
          <Button variant="ghost" icon="refresh" busy={list.fetching} onClick={list.refetch}>
            Refresh
          </Button>
        }
        tabs={tabs}
      />
      <Callout tone="neutral" title="One network at a time">
        {ONE_NETWORK_AT_A_TIME}
      </Callout>
      <PrepareCard
        ctx={ctx}
        home={list.data?.home ?? null}
        onPrepared={(answer) => {
          setPrepared(answer);
          list.refetch();
        }}
      />
      {prepared === null ? null : <PreparedCard prepared={prepared} />}
      <RecentCard list={list.data} error={list.status === "error" ? list.error : null} onRetry={list.refetch} />
    </div>
  );
}

function PrepareCard({ ctx, home, onPrepared }: { ctx: WebContext; home: string | null; onPrepared: (answer: PreparedExample) => void }) {
  const [source, setSource] = useState("");
  const [update, setUpdate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [invalid, setInvalid] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const given = source.trim();
    if (given === "") {
      setInvalid("Give a git URL, a spec URL, or a folder.");
      return;
    }
    setBusy(true);
    setInvalid(null);
    setFailure(null);
    try {
      onPrepared(await ctx.api.call(appRoutes.prepare, { body: { source: given, ...(update ? { update: true } : {}) } }));
    } catch (error) {
      if (codeOf(error) === "invalid-request") setInvalid(messageOf(error));
      else setFailure(messageOf(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Look at another example" description="Fetches it and shows what it brings. Nothing of it runs until you open it.">
      <form className={styles.form} onSubmit={(event) => void submit(event)} aria-busy={busy || undefined}>
        <TextField
          label="Git URL, spec URL, or folder"
          hint={sourceHint(home)}
          error={invalid}
          mono
          value={source}
          placeholder="https://github.com/you/example#main"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setSource(event.target.value)}
        />
        <CheckboxField
          label="Fetch what is new"
          hint="If it is in your home already: pull the clone, fast-forward only, or download the spec again."
          checked={update}
          onChange={(event) => setUpdate(event.target.checked)}
        />
        <div className={styles.actions}>
          <Button type="submit" variant="primary" busy={busy}>
            {busy ? "Preparing" : "Prepare"}
          </Button>
          {busy ? <span className={styles.small}>Cloning or downloading can take a minute.</span> : null}
        </div>
        {failure !== null ? (
          <Callout tone="danger" title="Not prepared">
            {failure}
          </Callout>
        ) : null}
      </form>
    </Card>
  );
}

function CommandBox({ command, what }: { command: string; what: string }) {
  return (
    <div className={styles.command}>
      <pre tabIndex={0} aria-label={what}>
        <code>{command}</code>
      </pre>
      <CopyButton text={command} what={what} label="Copy" variant="secondary" className={styles.copy} />
    </div>
  );
}

function PreparedCard({ prepared }: { prepared: PreparedExample }) {
  const summary = preparedSummary(prepared);
  const name = prepared.review?.network ?? null;
  return (
    <Card
      title={name === null ? "Prepared example" : `Prepared: ${name}`}
      description={prepared.source}
      aria-label="The prepared example"
      className={styles.prepared}
    >
      <div className={styles.stack}>
        <Callout tone={summary.tone} title={summary.title} role="status">
          {summary.body}
        </Callout>
        {prepared.steps.length > 0 ? (
          <details className={styles.steps}>
            <summary>What it did</summary>
            <ol>
              {prepared.steps.map((step, index) => (
                <li key={`${index}:${step}`}>{step}</li>
              ))}
            </ol>
          </details>
        ) : null}
        {prepared.folder !== null && prepared.problems.length > 0 ? (
          <Callout tone="danger" title="Problems to fix before it opens">
            <ul className={styles.problems}>
              {prepared.problems.map((problem) => (
                <li key={`${problem.path}:${problem.message}`}>
                  {problem.path === "" ? null : <code>{problem.path}</code>} {problem.message}
                </li>
              ))}
            </ul>
          </Callout>
        ) : null}
        {prepared.command !== null && !prepared.current ? (
          <section className={styles.switch} aria-label="Switch to it">
            <h3 className={styles.heading}>Switch to it</h3>
            <p className={styles.small}>Stop this one with Ctrl-C in the terminal running sandtable open, then run there:</p>
            <CommandBox command={prepared.command} what="the command that opens it" />
          </section>
        ) : null}
        {prepared.review !== null ? (
          <section className={styles.reviewSection} aria-label="What it brings">
            <h3 className={styles.heading}>What it brings</h3>
            <p className={styles.small}>{preparedApproval(prepared.review)}</p>
            <ReviewBody review={prepared.review} />
          </section>
        ) : null}
      </div>
    </Card>
  );
}

function RecentCard({ list, error, onRetry }: { list: ExampleList | undefined; error: unknown; onRetry: () => void }) {
  if (list === undefined) {
    if (error !== null)
      return (
        <Callout
          tone="unknown"
          title="Your recent examples are unknown"
          actions={
            <Button size="sm" icon="refresh" onClick={onRetry}>
              Try again
            </Button>
          }
        >
          {messageOf(error)}
        </Callout>
      );
    return (
      <Card title="Recent examples">
        <div className={styles.loading} role="status" aria-busy="true">
          <VisuallyHidden>Reading your recent examples…</VisuallyHidden>
          <Skeleton height="1.25rem" width="50%" />
          <Skeleton height="1.25rem" />
        </div>
      </Card>
    );
  }
  if (list.problem !== null)
    return (
      <Callout tone="unknown" title="Your recent examples are unknown">
        {list.problem}
      </Callout>
    );
  const rows = recentRows(list, Date.now());
  return (
    <Card title="Recent examples" description={`Newest first. Fetched ones are kept in ${list.home}.`} flush>
      {rows.length === 0 ? (
        <EmptyState
          icon="apps"
          title="No example opened yet"
          description="Each example you open with sandtable open, or prepare above, is listed here with the command that opens it."
        />
      ) : (
        <ul className={styles.recent}>
          {rows.map((row) => (
            <RecentItem key={row.key} row={row} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function RecentItem({ row }: { row: RecentRow }) {
  return (
    <li className={styles.item} data-current={row.current || undefined}>
      <div className={styles.itemHead}>
        <h3 className={styles.itemName}>{row.name}</h3>
        {row.current ? (
          <Badge tone="ok" glyph="dot" size="sm">
            Open now
          </Badge>
        ) : null}
        {row.missing ? (
          <Badge tone="warn" glyph="triangle" size="sm">
            Folder gone
          </Badge>
        ) : null}
        <span className={styles.when}>{row.when}</span>
      </div>
      {row.source !== null ? (
        <p className={styles.small}>
          From <code className={styles.inline}>{row.source}</code>
        </p>
      ) : null}
      {row.missing ? (
        <p className={styles.small}>
          Its folder, <code className={styles.inline}>{row.folder}</code>, is gone. Prepare it again from its source to open it.
        </p>
      ) : row.current ? (
        <p className={styles.small}>
          In <code className={styles.inline}>{row.folder}</code>. This Sandtable serves it now.
        </p>
      ) : (
        <CommandBox command={row.command} what={`the command that opens ${row.name}`} />
      )}
    </li>
  );
}

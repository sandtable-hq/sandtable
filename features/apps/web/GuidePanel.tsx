// The guide panel (phase A3): the example's guide beside every Sandtable screen. Each `##` of the
// guide is a step; opening a step the first time starts it, which records where the ledger is, so
// its links can show what happened after it and the step can say what changed since. Links named
// `sandtable:` navigate the main area; `sandtable:app/<id>` opens the app in a new tab. The guide is
// rendered from its parsed tree: no HTML in it is ever interpreted.

import { Fragment, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { Block } from "@sandtable/markdown";
import type { PanelProps, WebContext } from "@sandtable/model";
import {
  Badge,
  Button,
  Callout,
  EmptyState,
  Icon,
  Markdown,
  Skeleton,
  useOptionalToast,
  VisuallyHidden,
  type MarkdownHeading,
  type MarkdownLink,
} from "@sandtable/ui";
import { appRoutes, APPS_TOPICS } from "../shared/routes.ts";
import type { GuideAnswer } from "../shared/types.ts";
import { changeText, guideView, initialOpenStep, linkOf, START_STATEMENT, stepStatus, updatesAfterPath, type StepView } from "./guide-view.ts";
import styles from "./GuidePanel.module.css";

export const GUIDE_KEY = "apps/guide";

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// A plain left click on a link, which the panel turns into navigation in place.
function isPlainClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return event.button === 0 && !event.defaultPrevented && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

export function GuidePanel({ ctx, overlay, close }: PanelProps) {
  const { events, cache } = ctx;
  const query = ctx.useQuery(GUIDE_KEY, (signal) => ctx.api.call(appRoutes.guide, { signal }));
  useEffect(() => events.subscribe(APPS_TOPICS.guide, (data) => cache.set(GUIDE_KEY, data as GuideAnswer)), [events, cache]);
  const answer = query.data;

  if (answer === undefined) {
    if (query.status === "error")
      return (
        <div className={styles.panel}>
          <Callout
            tone="unknown"
            title="Guide unknown"
            actions={
              <Button size="sm" icon="refresh" onClick={query.refetch}>
                Try again
              </Button>
            }
          >
            {messageOf(query.error)}
          </Callout>
        </div>
      );
    return (
      <div className={styles.panel} role="status" aria-busy="true">
        <VisuallyHidden>Reading the guide…</VisuallyHidden>
        <Skeleton width="60%" height="1.25rem" />
        <Skeleton lines={3} />
      </div>
    );
  }
  return <GuideBody ctx={ctx} answer={answer} stale={query.status === "error" ? query.error : null} overlay={overlay} close={close} />;
}

interface BodyProps {
  ctx: WebContext;
  answer: GuideAnswer;
  stale: unknown;
  overlay: boolean;
  close: () => void;
}

function GuideBody({ ctx, answer, stale, overlay, close }: BodyProps) {
  const toast = useOptionalToast();
  const now = useNow(30_000);
  const view = guideView(answer);
  const [open, setOpen] = useState<string | null>(() => (view === null ? null : initialOpenStep(view.steps)));
  const [starting, setStarting] = useState<string | null>(null);
  // The step started last: when it changes, from here, another tab, or the CLI, it opens.
  const lastCurrent = useRef(answer.current);
  useEffect(() => {
    if (answer.current !== null && answer.current !== lastCurrent.current) setOpen(answer.current);
    lastCurrent.current = answer.current;
  }, [answer.current]);

  const navigate = (path: string): void => {
    ctx.navigate(path);
    if (overlay) close();
  };

  async function start(step: string): Promise<void> {
    setStarting(step);
    try {
      const next = await ctx.api.call(appRoutes.startStep, { params: { step } });
      ctx.cache.set(GUIDE_KEY, next);
    } catch (error) {
      toast?.show({ title: "The step was not started", body: messageOf(error), tone: "danger" });
    } finally {
      setStarting(null);
    }
  }

  // Opening a step that has no mark starts it.
  const toggle = (step: StepView): void => {
    const opening = open !== step.id;
    setOpen(opening ? step.id : null);
    if (opening && step.mark === null && answer.marksProblem === null && starting === null) void start(step.id);
  };

  if (answer.path === null)
    return (
      <div className={styles.panel}>
        <EmptyState
          compact
          icon="book"
          title="No guide"
          description="This spec names no guide. An example's author names one with guide in sandtable.json: a Markdown file whose ## headings are its steps."
        />
      </div>
    );

  const renderLink = (step: StepView | null) =>
    function guideLink({ href, children, className }: MarkdownLink): ReactNode {
      const target = linkOf(href, step, answer.apps);
      switch (target.kind) {
        case "screen":
          return (
            <a
              className={className}
              href={target.path}
              onClick={(event) => {
                if (!isPlainClick(event)) return;
                event.preventDefault();
                navigate(target.path);
              }}
            >
              {children}
            </a>
          );
        case "app":
          return target.url === null ? (
            <span className={styles.unlinked} title={`The app ${target.id} has no address yet. The Apps screen says why.`}>
              {children}
            </span>
          ) : (
            <a className={className} href={target.url} target="_blank" rel="noreferrer noopener">
              {children}
              <Icon name="external" size={12} className={styles.externalIcon} label="opens in a new tab" />
            </a>
          );
        case "external":
          return (
            <a className={className} href={target.href} target="_blank" rel="noreferrer noopener">
              {children}
            </a>
          );
        case "text":
          return (
            <span className={styles.unlinked} title={target.reason}>
              {children}
            </span>
          );
      }
    };

  return (
    <div className={styles.panel}>
      {stale !== null ? (
        <Callout tone="warn" title="Showing what was read last">
          {messageOf(stale)}
        </Callout>
      ) : null}
      {answer.approval !== "approved" ? (
        <Callout tone="warn" title="The example is not approved">
          Its app answers once you approve it.{" "}
          <a
            className={styles.inlineLink}
            href="/apps"
            onClick={(event) => {
              if (!isPlainClick(event)) return;
              event.preventDefault();
              navigate("/apps");
            }}
          >
            Review it on the Apps screen
          </a>
          .
        </Callout>
      ) : null}
      {answer.marksProblem !== null ? (
        <Callout tone="unknown" title="Steps cannot be started">
          {answer.marksProblem}
        </Callout>
      ) : null}
      {view === null ? (
        <Callout tone="unknown" title="The guide cannot be read">
          {answer.problem ?? "Its text is not known."}
        </Callout>
      ) : (
        <>
          <header className={styles.head}>
            <h3 className={styles.title}>{view.guide.title || answer.path}</h3>
            <code className={styles.path}>{answer.path}</code>
          </header>
          <div className={styles.text}>
            <GuideText blocks={view.guide.intro} renderLink={renderLink(null)} idPrefix="guide-intro-" />
          </div>
          {view.steps.length === 0 ? (
            <p className={styles.muted}>This guide has no steps: each ## heading would be one.</p>
          ) : (
            <ol className={styles.steps} aria-label="Steps">
              {view.steps.map((step) => (
                <li key={step.id} className={styles.step} data-open={open === step.id || undefined} data-current={step.current || undefined}>
                  <StepItem
                    step={step}
                    blocks={view.guide.steps[step.index]?.blocks ?? []}
                    open={open === step.id}
                    now={now}
                    starting={starting === step.id}
                    canStart={answer.marksProblem === null && starting === null}
                    onToggle={() => toggle(step)}
                    onStart={() => void start(step.id)}
                    navigate={navigate}
                    renderLink={renderLink(step)}
                  />
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </div>
  );
}

// Headings inside the guide sit under the panel's own: a ### becomes an h5.
function GuideText({ blocks, renderLink, idPrefix }: { blocks: readonly Block[]; renderLink: (link: MarkdownLink) => ReactNode; idPrefix: string }) {
  return (
    <Markdown
      blocks={blocks}
      idPrefix={idPrefix}
      renderLink={renderLink}
      renderHeading={({ block, children, className }: MarkdownHeading) => {
        const Tag = (["h3", "h4", "h5", "h6"] as const)[Math.min(block.level + 1, 5) - 2] ?? "h6";
        return (
          <Tag id={`${idPrefix}${block.id}`} className={className}>
            {children}
          </Tag>
        );
      }}
    />
  );
}

interface StepItemProps {
  step: StepView;
  blocks: readonly Block[];
  open: boolean;
  now: number;
  starting: boolean;
  canStart: boolean;
  onToggle: () => void;
  onStart: () => void;
  navigate: (path: string) => void;
  renderLink: (link: MarkdownLink) => ReactNode;
}

function StepItem({ step, blocks, open, now, starting, canStart, onToggle, onStart, navigate, renderLink }: StepItemProps) {
  const bodyId = `guide-step-${step.id}`;
  const state = step.current ? "current" : step.mark !== null ? "started" : "not started";
  return (
    <>
      <h4 className={styles.stepHeading}>
        <button type="button" className={styles.stepToggle} aria-expanded={open} aria-controls={open ? bodyId : undefined} onClick={onToggle}>
          <span className={styles.stepMark} data-state={state} aria-hidden="true">
            {step.mark !== null && !step.current ? <Icon name="check" size={12} /> : null}
          </span>
          <span className={styles.stepTitle}>{step.title}</span>
          <VisuallyHidden>, {state}</VisuallyHidden>
          <Icon name={open ? "chevron-up" : "chevron-down"} size={14} className={styles.chevron} />
        </button>
      </h4>
      {open ? (
        <div id={bodyId} className={styles.stepBody}>
          <div className={styles.stepMeta}>
            <span className={styles.muted} title={START_STATEMENT}>
              {stepStatus(step, now)}
              {step.current ? (
                <Badge tone="busy" size="sm" glyph="dot" className={styles.currentBadge}>
                  current
                </Badge>
              ) : null}
            </span>
            <Button size="sm" variant={step.mark === null ? "secondary" : "ghost"} icon="play" busy={starting} disabled={!canStart} onClick={onStart}>
              {step.mark === null ? "Start" : "Start again"}
            </Button>
          </div>
          {step.mark !== null ? <Changes step={step} navigate={navigate} /> : <p className={styles.hint}>{START_STATEMENT}</p>}
          <div className={styles.text}>
            <GuideText blocks={blocks} renderLink={renderLink} idPrefix={`guide-${step.id}-`} />
          </div>
        </div>
      ) : null}
    </>
  );
}

function Changes({ step, navigate }: { step: StepView; navigate: (path: string) => void }) {
  if (step.changes.length === 0)
    return <p className={styles.hint}>No validator had a collector reading its updates when this step started, so nothing is counted since.</p>;
  return (
    <section className={styles.since} aria-label="Since this step started">
      <h5 className={styles.sinceTitle}>Since this step started</h5>
      <ul className={styles.sinceList}>
        {step.changes.map((change) => {
          const path = updatesAfterPath(change.unit, change.after);
          return (
            <li key={change.unit} className={styles.sinceRow}>
              <a
                className={styles.inlineLink}
                href={path}
                onClick={(event) => {
                  if (!isPlainClick(event)) return;
                  event.preventDefault();
                  navigate(path);
                }}
              >
                <code>{change.unit}</code>
              </a>
              <span className={change.lag === "unknown" ? styles.unknown : change.updates > 0 ? undefined : styles.muted}>
                {change.updates > 0 && change.lag !== "unknown" ? <strong>{changeText(change)}</strong> : <Fragment>{changeText(change)}</Fragment>}
              </span>
              <span className={styles.offset}>after {change.after}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

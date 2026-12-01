// The Apps screen under /apps: each app of the example with its address and its gateway's status,
// the calls each app made through its gateway, and the review of what the example brings, with the
// one action that approves it. Approving is the person's: the route is for the session only. Its
// second view, /apps/examples, is the Examples screen (ExamplesScreen.tsx).

import { useEffect, useState, type ReactNode } from "react";
import type { ScreenProps, WebContext } from "@sandtable/model";
import {
  Badge,
  Button,
  ButtonLink,
  Callout,
  Card,
  EmptyState,
  Id,
  KeyValue,
  PageHeader,
  Skeleton,
  Statement,
  Tabs,
  truncateMiddle,
  useToast,
  VisuallyHidden,
} from "@sandtable/ui";
import { appRoutes, APPS_TOPICS } from "../shared/routes.ts";
import type { AppCall, AppInfo, AppList, CallLogAnswer, Review } from "../shared/types.ts";
import { APPS_VIEWS, viewOf, type AppsView } from "./examples-view.ts";
import { ExamplesScreen } from "./ExamplesScreen.tsx";
import { ReviewBody } from "./ReviewBody.tsx";
import {
  approvalSummary,
  approveStatement,
  callStatus,
  callsOf,
  callTime,
  canOpen,
  commandsText,
  formatDuration,
  needsReview,
  statusText,
  updatePath,
  withCall,
} from "./view.ts";
import styles from "./Apps.module.css";

const KEYS = { list: "apps/list", review: "apps/review", calls: "apps/calls" } as const;

// How many calls an app shows before "Show all".
const CALLS_SHOWN = 25;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function AppsScreen({ ctx, route }: ScreenProps) {
  const view = viewOf(route.rest);
  const tabs = (
    <Tabs<AppsView>
      label="Apps views"
      current={view}
      onSelect={(id) => ctx.navigate(`${route.base}${APPS_VIEWS.find((item) => item.id === id)?.path ?? ""}`)}
      items={APPS_VIEWS.map((item) => ({ id: item.id, label: item.label, href: `${route.base}${item.path}` }))}
    />
  );
  if (view === "examples") return <ExamplesScreen ctx={ctx} tabs={tabs} />;
  return <ExampleView ctx={ctx} tabs={tabs} />;
}

function ExampleView({ ctx, tabs }: { ctx: WebContext; tabs: ReactNode }) {
  const { events, cache } = ctx;
  const list = ctx.useQuery(KEYS.list, (signal) => ctx.api.call(appRoutes.list, { signal }));
  const review = ctx.useQuery(KEYS.review, (signal) => ctx.api.call(appRoutes.review, { signal }));
  useEffect(
    () =>
      events.subscribe(APPS_TOPICS.apps, (data) => {
        cache.set(KEYS.list, data as AppList);
        cache.invalidate(KEYS.review);
      }),
    [events, cache],
  );
  const data = list.data;
  const refresh = (): void => {
    list.refetch();
    review.refetch();
  };

  return (
    <div className={styles.screen}>
      <PageHeader
        title="Apps"
        description="Each app of the example on its own address, with its ledger calls passed to its validators as the users it declares. The page never holds a token."
        meta={
          data === undefined ? undefined : (
            <KeyValue
              layout="inline"
              items={[
                { label: "Network", value: data.network, mono: true },
                { label: "Apps", value: String(data.apps.length) },
                ...(data.guide === null ? [] : [{ label: "Guide", value: data.guide, mono: true }]),
              ]}
            />
          )
        }
        actions={
          <Button variant="ghost" icon="refresh" busy={list.fetching || review.fetching} onClick={refresh}>
            Refresh
          </Button>
        }
        tabs={tabs}
      />
      {list.status === "error" ? (
        <Callout
          tone={data === undefined ? "unknown" : "warn"}
          title={data === undefined ? "Apps unknown" : "Showing what was read last"}
          actions={
            <Button size="sm" icon="refresh" onClick={refresh}>
              Try again
            </Button>
          }
        >
          {messageOf(list.error)}
        </Callout>
      ) : null}
      {data === undefined ? (
        list.status === "error" ? null : (
          <Card title="Apps">
            <div className={styles.loading} role="status" aria-busy="true">
              <VisuallyHidden>Reading the example's apps…</VisuallyHidden>
              <Skeleton height="1.25rem" width="40%" />
              <Skeleton height="1.25rem" />
            </div>
          </Card>
        )
      ) : (
        <>
          <ApprovalCallout list={data} />
          <AppsCard ctx={ctx} list={data} />
          {data.apps.length > 0 ? <CallsCard ctx={ctx} apps={data.apps} /> : null}
        </>
      )}
      <ReviewCard ctx={ctx} review={review.data} error={review.status === "error" ? review.error : null} onRetry={review.refetch} onApproved={refresh} />
    </div>
  );
}

function ApprovalCallout({ list }: { list: AppList }) {
  const summary = approvalSummary(list.approval, Date.now());
  if (list.approval.state === "approved" && list.apps.length === 0) return null;
  return (
    <Callout tone={summary.tone} title={summary.title} role="status">
      {summary.body}
      {needsReview(list) && list.approval.state !== "unknown" ? " The review is below." : null}
    </Callout>
  );
}

function AppsCard({ ctx, list }: { ctx: WebContext; list: AppList }) {
  if (list.apps.length === 0)
    return (
      <Card>
        <EmptyState
          icon="apps"
          title="No apps in this spec"
          description="An example declares its apps in sandtable.json, under apps: a folder of UI files, the validators it reaches, and the users it acts as. Sandtable then serves each one on its own address."
          actions={
            <ButtonLink href="/connect" size="sm" onNavigate={(to) => ctx.navigate(to)}>
              Connect an app of your own
            </ButtonLink>
          }
        />
      </Card>
    );
  return (
    <Card title="Apps" description="Each is served on 127.0.0.1, on a port the lock keeps, apart from Sandtable's own page." flush>
      <ul className={styles.apps}>
        {list.apps.map((app) => (
          <AppRow key={app.id} app={app} />
        ))}
      </ul>
    </Card>
  );
}

function AppRow({ app }: { app: AppInfo }) {
  const status = statusText(app.status);
  const open = canOpen(app);
  return (
    <li className={styles.app}>
      <div className={styles.appHead}>
        <div className={styles.appName}>
          <h3 className={styles.appTitle}>{app.title}</h3>
          {app.title !== app.id ? <code className={styles.appId}>{app.id}</code> : null}
          <Badge tone={status.tone} glyph={status.glyph} size="sm">
            {status.label}
          </Badge>
        </div>
        {app.url !== null ? (
          <span className={styles.address}>
            <code className={styles.url}>{app.url}</code>
            <ButtonLink
              href={app.url}
              target="_blank"
              rel="noreferrer"
              variant="secondary"
              size="sm"
              iconEnd="external"
              aria-disabled={open ? undefined : true}
              className={open ? undefined : styles.disabled}
              onClick={(event) => {
                if (!open) event.preventDefault();
              }}
            >
              Open
            </ButtonLink>
          </span>
        ) : null}
      </div>
      <p className={styles.detail}>{app.detail}</p>
      <KeyValue
        layout="stacked"
        className={styles.facts}
        items={[
          { label: "UI folder", value: app.uiDir, mono: true },
          { label: "Reaches", value: <Chips items={app.units} /> },
          { label: "Acts as", value: app.users.length === 0 ? "no user" : <Chips items={app.users} /> },
        ]}
      />
    </li>
  );
}

function Chips({ items }: { items: readonly string[] }) {
  return (
    <span className={styles.chips}>
      {items.map((item) => (
        <code key={item} className={styles.chip}>
          {item}
        </code>
      ))}
    </span>
  );
}

function ReviewCard({
  ctx,
  review,
  error,
  onRetry,
  onApproved,
}: {
  ctx: WebContext;
  review: Review | undefined;
  error: unknown;
  onRetry: () => void;
  onApproved: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (review === undefined) {
    if (error !== null)
      return (
        <Callout
          tone="unknown"
          title="Review unknown"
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
      <Card title="Review">
        <div className={styles.loading} role="status" aria-busy="true">
          <VisuallyHidden>Reading what the example brings…</VisuallyHidden>
          <Skeleton height="1.25rem" width="60%" />
          <Skeleton height="1.25rem" />
          <Skeleton height="1.25rem" width="80%" />
        </div>
      </Card>
    );
  }
  const approved = review.approval.state === "approved";
  const fingerprint = review.approval.fingerprint;
  const blocked = review.problems.length > 0 || fingerprint === null || review.approval.state === "unknown";

  async function approve(): Promise<void> {
    if (fingerprint === null) return;
    setBusy(true);
    try {
      await ctx.api.call(appRoutes.approve, { body: { fingerprint } });
      toast.show({ title: "Approved", body: "Its apps are served now.", tone: "ok" });
      onApproved();
    } catch (failure) {
      toast.show({ title: "Not approved", body: messageOf(failure), tone: "danger" });
      onRetry();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card
      title="Review"
      description={approved ? "What this example brings, as you approved it." : "What this example brings. Nothing of it is served before you approve it."}
      footer={approved ? <p className={styles.small}>Approved. A change to any file it names asks for your approval again.</p> : undefined}
    >
      <ReviewBody
        review={review}
        guideNote={
          <>
            Open it with <strong>Guide</strong> in the sidebar: it stays beside every screen.
          </>
        }
      >
        {approved ? null : (
          <section className={styles.approve} aria-label="Approve">
            <Statement title="Approving">
              <ul className={styles.statementList}>
                {approveStatement(review).map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </Statement>
            <div className={styles.approveRow}>
              <Button variant="primary" icon="check" busy={busy} disabled={blocked} onClick={() => void approve()}>
                Approve and serve
              </Button>
              {blocked && review.approval.state !== "unknown" ? <span className={styles.small}>Fix the problems above first.</span> : null}
            </div>
          </section>
        )}
      </ReviewBody>
    </Card>
  );
}

function CallsCard({ ctx, apps }: { ctx: WebContext; apps: readonly AppInfo[] }) {
  const { events, cache } = ctx;
  const calls = ctx.useQuery<CallLogAnswer>(KEYS.calls, (signal) => ctx.api.call(appRoutes.calls, { signal }));
  useEffect(
    () =>
      events.subscribe(APPS_TOPICS.calls, (data) => {
        cache.set<CallLogAnswer>(KEYS.calls, (previous) => ({ calls: withCall(previous?.calls, data as AppCall) }));
      }),
    [events, cache],
  );
  const known = calls.data?.calls;
  return (
    <Card
      title="Calls"
      description="Every ledger call the apps made through their gateways, newest first: who acted, where, what it submitted, and how it ended. Kept in memory, the last 500 per app."
      actions={
        <Button variant="ghost" size="sm" icon="refresh" busy={calls.fetching} onClick={calls.refetch}>
          Refresh
        </Button>
      }
      flush
    >
      {known === undefined ? (
        calls.status === "error" ? (
          <div className={styles.callsState}>
            <Callout tone="unknown" title="Calls unknown">
              {messageOf(calls.error)}
            </Callout>
          </div>
        ) : (
          <div className={`${styles.loading} ${styles.callsState}`} role="status" aria-busy="true">
            <VisuallyHidden>Reading the calls…</VisuallyHidden>
            <Skeleton height="1.25rem" />
            <Skeleton height="1.25rem" width="70%" />
          </div>
        )
      ) : (
        <>
          {calls.status === "error" ? (
            <div className={styles.callsState}>
              <Callout tone="warn" title="Showing what was read last">
                {messageOf(calls.error)}
              </Callout>
            </div>
          ) : null}
          {apps.map((app) => (
            <AppCalls key={app.id} ctx={ctx} app={app} calls={callsOf(known, app.id)} titled={apps.length > 1} />
          ))}
        </>
      )}
    </Card>
  );
}

function AppCalls({ ctx, app, calls, titled }: { ctx: WebContext; app: AppInfo; calls: AppCall[]; titled: boolean }) {
  const [all, setAll] = useState(false);
  const shown = all ? calls : calls.slice(0, CALLS_SHOWN);
  return (
    <section className={styles.callsApp} aria-label={`Calls of ${app.title}`}>
      {titled ? <h3 className={styles.callsTitle}>{app.title}</h3> : null}
      {calls.length === 0 ? (
        <EmptyState
          compact
          icon="transfer"
          title="No calls yet"
          description={`Calls ${app.title} makes to the ledger through its gateway show here as they happen.`}
        />
      ) : (
        <ol className={styles.calls}>
          {shown.map((call) => (
            <CallRow key={call.seq} ctx={ctx} call={call} />
          ))}
        </ol>
      )}
      {calls.length > CALLS_SHOWN ? (
        <div className={styles.callsMore}>
          <Button variant="ghost" size="sm" onClick={() => setAll(!all)}>
            {all ? `Show the newest ${CALLS_SHOWN}` : `Show all ${calls.length}`}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function CallRow({ ctx, call }: { ctx: WebContext; call: AppCall }) {
  const status = callStatus(call);
  const commands = commandsText(call.commands);
  const failed = call.error !== null && (call.status === null || call.status >= 400);
  return (
    <li className={styles.call} data-failed={failed || undefined}>
      <div className={styles.callLine}>
        <time className={styles.callTime} dateTime={call.at}>
          {callTime(call.at)}
        </time>
        <Badge tone={status.tone} glyph={status.glyph} size="sm">
          {status.label}
        </Badge>
        <code className={styles.callPath}>
          {call.websocket ? "WS" : call.method} {call.path}
        </code>
        <span className={styles.callDuration}>{formatDuration(call.durationMs)}</span>
      </div>
      <div className={styles.callFacts}>
        <span>
          <code className={styles.inline}>{call.user}</code> on <code className={styles.inline}>{call.unit}</code>
        </span>
        {commands !== null ? <span className={styles.callCommands}>{commands}</span> : null}
        {call.updateId !== null ? (
          <ButtonLink
            href={updatePath(call.unit, call.updateId)}
            variant="ghost"
            size="sm"
            iconEnd="chevron-right"
            className={styles.callUpdate}
            onNavigate={(to) => ctx.navigate(to)}
            title={`Update ${call.updateId}${call.offset === null ? "" : `, offset ${call.offset}`}`}
          >
            Transaction <code className={styles.inline}>{truncateMiddle(call.updateId, 8, 4)}</code>
          </ButtonLink>
        ) : null}
      </div>
      {call.error !== null ? (
        <p className={styles.callError}>
          <strong>{call.error.code}</strong>
          {call.error.source === "gateway" ? " (from the gateway)" : ""}: {call.error.message || "no message"}
        </p>
      ) : null}
    </li>
  );
}

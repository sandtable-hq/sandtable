// Watch mode: turn it on and off, see which Daml projects it watches for which seed DARs, and follow
// its last builds, with dpm's output when one failed, what each validator answered, and a link to the
// uploaded package. A refusal of a changed package whose version did not change offers the version
// bump, which runs only when the person confirms it.

import { useState } from "react";
import type { QueryResult, WebContext } from "@sandtable/model";
import { Badge, Button, ButtonLink, Callout, Card, Dialog, EmptyState, Id, Statement, useToast } from "@sandtable/ui";
import { deployRoutes } from "../shared/routes.ts";
import { WATCH_HISTORY_LIMIT, type WatchBuild, type WatchBumpOffer, type WatchedDar, type WatchStatus } from "../shared/watch.ts";
import {
  activityView,
  buildView,
  bumpApplies,
  describeBump,
  describeWatchStart,
  durationText,
  packageHref,
  refusalsOf,
  sourcesText,
  triggerText,
  unitResultView,
  watchHeadline,
} from "../shared/watch-view.ts";
import { LoadingCards, QUERY_KEYS, StaleCallout, UnknownCallout, errorMessage } from "./common.tsx";
import styles from "./Deploy.module.css";

interface WatchTabProps {
  ctx: WebContext;
  watch: QueryResult<WatchStatus>;
}

type Busy = "start" | "stop" | "build" | null;

export function WatchTab({ ctx, watch }: WatchTabProps) {
  const toast = useToast();
  const [busy, setBusy] = useState<Busy>(null);
  const [bumping, setBumping] = useState<{ dar: string; offer: WatchBumpOffer } | null>(null);
  const status = watch.data;

  async function act(kind: Exclude<Busy, null>): Promise<void> {
    setBusy(kind);
    try {
      const next =
        kind === "build"
          ? await ctx.api.call(deployRoutes.watchBuild, {})
          : await ctx.api.call(kind === "start" ? deployRoutes.watchStart : deployRoutes.watchStop, {});
      ctx.cache.set(QUERY_KEYS.watch, next);
      if (kind === "start") toast.show({ title: "Watch mode is on", body: "Save a Daml source to build and upload it.", tone: "ok" });
      if (kind === "stop") toast.show({ title: "Watch mode is off", tone: "neutral" });
      if (kind === "build") toast.show({ title: "Building now", body: "The build shows below as it runs.", tone: "ok" });
    } catch (error) {
      const title = kind === "start" ? "Watch mode did not start" : kind === "stop" ? "Watch mode did not stop" : "Not built";
      toast.show({ title, body: errorMessage(error), tone: "danger" });
    } finally {
      setBusy(null);
    }
  }

  if (status === undefined) {
    return watch.status === "error" ? (
      <UnknownCallout title="Watch mode unknown" reason={errorMessage(watch.error)} onRetry={watch.refetch} />
    ) : (
      <LoadingCards what="watch mode" count={2} />
    );
  }

  const headline = watchHeadline(status);
  const watchable = status.dars.some((dar) => dar.project !== null);
  const darOf = (path: string): WatchedDar | undefined => status.dars.find((dar) => dar.dar === path);

  return (
    <div className={styles.stack}>
      <StaleCallout query={watch} />
      <Card
        title="Watch mode"
        description="Edit Daml in your editor and see it on the network. When a seed DAR's sources change, Sandtable rebuilds it with your dpm and uploads it."
        actions={
          <Badge tone={headline.badge.tone} glyph={headline.badge.glyph}>
            {headline.badge.word}
          </Badge>
        }
        footer={
          <>
            <p className={styles.footerStatement}>
              {status.on
                ? `On since ${new Date(status.since ?? Date.now()).toLocaleTimeString()}. It turns off when Sandtable stops.`
                : "Only you can turn it on, because it runs a build tool on this machine. Agents can read what it does."}
            </p>
            <div className={styles.footerActions}>
              {status.on ? (
                <>
                  <Button icon="refresh" busy={busy === "build"} disabled={busy !== null} onClick={() => void act("build")}>
                    Build now
                  </Button>
                  <Button icon="pause" busy={busy === "stop"} disabled={busy !== null} onClick={() => void act("stop")}>
                    Turn off
                  </Button>
                </>
              ) : (
                <Button
                  variant="primary"
                  icon="play"
                  busy={busy === "start"}
                  disabled={busy !== null || !status.dpm.found || !watchable}
                  onClick={() => void act("start")}
                >
                  Turn on watch mode
                </Button>
              )}
            </div>
          </>
        }
      >
        <div className={styles.stack}>
          <p className={styles.watchLead}>{headline.text}</p>
          {status.dpm.found ? (
            <p className={styles.watchDpm}>
              dpm: <span className={styles.mono}>{status.dpm.path}</span> {status.dpm.from === "PATH" ? "(on the daemon's PATH)" : "(in ~/.dpm/bin)"}
            </p>
          ) : (
            <Callout tone="warn" title="dpm was not found" role="status">
              <p className={styles.reason}>{status.dpm.message}</p>
            </Callout>
          )}
          {!status.on && status.dpm.found && watchable ? <Statement>{describeWatchStart(status)}</Statement> : null}
        </div>
      </Card>

      {status.notes.length > 0 ? (
        <Callout tone="attention" title="Note" role="status">
          <ul className={styles.list}>
            {status.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </Callout>
      ) : null}

      <Card title="What it watches" description="Each DAR the spec's seed names, and the Daml project it is built from." flush>
        {status.dars.length === 0 ? (
          <EmptyState
            compact
            icon="deploy"
            title="No seed DAR files"
            description="The spec's seed names no DAR file. Add one under seed.dars by its path, built from a Daml project inside the spec's folder."
          />
        ) : (
          <ul className={styles.watchList}>
            {status.dars.map((dar) => (
              <WatchedRow key={dar.dar} dar={dar} on={status.on} />
            ))}
          </ul>
        )}
      </Card>

      <Card title="Last builds" description={`Newest first. Sandtable keeps the last ${WATCH_HISTORY_LIMIT} until it stops.`} flush>
        {status.builds.length === 0 ? (
          <EmptyState
            compact
            icon="terminal"
            title="No builds yet"
            description={status.on ? "Save a Daml source in a watched project, or choose Build now." : "Turn watch mode on, then save a Daml source."}
          />
        ) : (
          <ol className={styles.watchList}>
            {status.builds.map((build) => {
              const dar = darOf(build.dar);
              const offer = bumpApplies(build.bump, dar) ? build.bump : null;
              return (
                <BuildRow
                  key={build.id}
                  build={build}
                  onNavigate={(href) => ctx.navigate(href)}
                  onBump={offer === null ? null : () => setBumping({ dar: build.dar, offer })}
                />
              );
            })}
          </ol>
        )}
      </Card>

      <BumpDialog ctx={ctx} target={bumping} on={status.on} onClose={() => setBumping(null)} />
    </div>
  );
}

function WatchedRow({ dar, on }: { dar: WatchedDar; on: boolean }) {
  const activity = activityView(dar, on);
  return (
    <li className={styles.watchItem}>
      <div className={styles.watchHead}>
        <span className={styles.watchTitle}>{dar.dar}</span>
        <Badge tone={activity.tone} glyph={activity.glyph} size="sm">
          {activity.word}
        </Badge>
        {dar.pending ? (
          <Badge tone="busy" glyph="half" size="sm">
            builds again after this one
          </Badge>
        ) : null}
      </div>
      <dl className={styles.watchFacts}>
        {dar.project !== null ? (
          <>
            <div>
              <dt>Project</dt>
              <dd>
                <span className={styles.mono}>{dar.project.dir}</span>, {dar.project.name} {dar.project.version ?? "(no version)"}
                {dar.project.sdkVersion === null ? "" : `, SDK ${dar.project.sdkVersion}`}
              </dd>
            </div>
            <div>
              <dt>Sources</dt>
              <dd>{sourcesText(dar)}</dd>
            </div>
          </>
        ) : null}
        <div>
          <dt>Uploads to</dt>
          <dd>{dar.on.join(", ")}</dd>
        </div>
        <div>
          <dt>On disk</dt>
          <dd>
            {dar.current === null ? (
              <span className={styles.muted}>not built yet, or not readable</span>
            ) : (
              <span className={styles.inline}>
                {dar.current.name} {dar.current.version}
                {dar.current.packageId === null ? null : <Id value={dar.current.packageId} head={8} tail={6} what="the main package id" />}
              </span>
            )}
          </dd>
        </div>
      </dl>
      {dar.problem !== null ? <p className={dar.project === null ? styles.watchNote : styles.watchProblem}>{dar.problem}</p> : null}
    </li>
  );
}

function BuildRow({ build, onNavigate, onBump }: { build: WatchBuild; onNavigate: (href: string) => void; onBump: (() => void) | null }) {
  const view = buildView(build);
  const main = build.mainPackage;
  const said = build.units.flatMap((unit) => {
    const text = unitResultView(unit).said;
    return text === null ? [] : [{ unit: unit.unit, text }];
  });
  return (
    <li className={styles.watchItem} aria-busy={build.outcome === null ? true : undefined}>
      <div className={styles.watchHead}>
        <Badge tone={view.tone} glyph={view.glyph} size="sm">
          {view.word}
        </Badge>
        <time className={styles.watchTime} dateTime={build.startedAt}>
          {new Date(build.startedAt).toLocaleTimeString()}
        </time>
        <span className={styles.muted}>{triggerText(build.trigger)}</span>
        {build.durationMs !== null ? <span className={styles.muted}>· {durationText(build.durationMs)}</span> : null}
      </div>
      {build.summary !== null ? <p className={styles.watchSummary}>{build.summary}</p> : null}
      {main !== null ? (
        <div className={styles.watchPackage}>
          <span>
            {main.name} {main.version}
          </span>
          {main.packageId === null ? null : <Id value={main.packageId} head={8} tail={6} what="the main package id" />}
          {main.packageId === null || !build.units.some((unit) => unit.outcome === "uploaded") ? null : (
            <>
              <ButtonLink size="sm" href={packageHref(main.packageId)} onNavigate={onNavigate} iconEnd="chevron-right">
                Who vetted it
              </ButtonLink>
            </>
          )}
        </div>
      ) : null}
      {build.units.length > 0 ? (
        <ul className={styles.watchUnits} aria-label="What each validator answered">
          {build.units.map((unit) => {
            const line = unitResultView(unit);
            return (
              <li key={unit.unit}>
                <span className={styles.watchUnit}>{unit.unit}</span>
                <Badge tone={line.badge.tone} glyph={line.badge.glyph} size="sm">
                  {line.badge.word}
                </Badge>
                <span className={styles.outcomeDetail}>{line.detail}</span>
              </li>
            );
          })}
        </ul>
      ) : null}
      {refusalsOf(build).map(({ refusal, text }) => (
        <div key={refusal} className={styles.watchBump}>
          <p className={styles.reason}>{text}</p>
          {refusal === "same-version" && onBump !== null && build.bump !== null ? (
            <Button size="sm" icon="plus" onClick={onBump}>
              Use version {build.bump.to}
            </Button>
          ) : null}
        </div>
      ))}
      {said.length > 0 ? (
        <details className={styles.disclosure}>
          <summary>What the {said.length === 1 ? "node" : "nodes"} said</summary>
          <ul className={styles.list}>
            {said.map(({ unit, text }) => (
              <li key={unit} className={styles.small}>
                <span className={styles.watchUnit}>{unit}</span>: {text}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {build.output !== null ? (
        <details className={styles.disclosure} open={build.outcome === "build-failed"}>
          <summary>dpm&apos;s output</summary>
          <pre className={styles.code}>{build.output}</pre>
        </details>
      ) : null}
    </li>
  );
}

function BumpDialog({
  ctx,
  target,
  on,
  onClose,
}: {
  ctx: WebContext;
  target: { dar: string; offer: WatchBumpOffer } | null;
  on: boolean;
  onClose: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  async function bump(): Promise<void> {
    if (target === null) return;
    setBusy(true);
    try {
      const answer = await ctx.api.call(deployRoutes.watchBump, { body: { dar: target.dar, from: target.offer.from } });
      ctx.cache.invalidate(QUERY_KEYS.watch);
      toast.show({
        title: `${answer.file} says version ${answer.to}`,
        body: answer.rebuilds ? "Watch mode builds and uploads it now." : "Turn watch mode on to build and upload it.",
        tone: "ok",
      });
      onClose();
    } catch (error) {
      toast.show({ title: "The version was not changed", body: errorMessage(error), tone: "danger" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={target !== null}
      onClose={busy ? () => {} : onClose}
      title={target === null ? "Change the version" : `Use version ${target.offer.to}`}
      description="A participant keeps the package it has for a given name and version, so a changed package needs a new version."
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" busy={busy} disabled={target === null} onClick={() => void bump()}>
            Change daml.yaml
          </Button>
        </>
      }
    >
      {target !== null ? <Statement>{describeBump(target.offer, on)}</Statement> : null}
    </Dialog>
  );
}

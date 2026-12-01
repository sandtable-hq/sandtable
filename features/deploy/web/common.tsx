// Pieces every deploy tab uses: cache keys, live refresh from the event stream, the "in spec" mark,
// the notes for a failed read, and the dialog that adds an object to the spec after showing exactly
// what changes. The sentence that says what an action changes is the kit's Statement.

import { useEffect, useState } from "react";
import { Badge, Button, Callout, Dialog, Id, Skeleton, useToast, VisuallyHidden, type GlyphShape, type Tone } from "@sandtable/ui";
import type { QueryResult, WebContext } from "@sandtable/model";
import type { AdoptKind, AdoptRequest } from "../shared/requests.ts";
import { deployRoutes } from "../shared/routes.ts";
import type { AdoptResponse } from "../shared/types.ts";
import { describeAdopt, partyIdHead, planNeedsApproval } from "../shared/view.ts";
import { QUERY_KEYS, subscribeDeployEvents } from "./events.ts";
import styles from "./Deploy.module.css";

export { QUERY_KEYS };

// The kit's glyph for a callout in a tone, so the state never depends on color alone.
export function glyphFor(tone: Tone): GlyphShape {
  if (tone === "ok") return "dot";
  if (tone === "danger") return "cross";
  if (tone === "unknown") return "question";
  if (tone === "busy") return "spinner";
  return tone === "warn" || tone === "attention" ? "triangle" : "ring";
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Refetches what an event says changed, whoever made the change: this tab, another tab, the CLI,
// or the permissions screen (events.ts).
export function useDeployEvents(ctx: WebContext): void {
  useEffect(() => subscribeDeployEvents(ctx.events, ctx.cache), [ctx]);
}

// A read that failed: shown as unknown with the reason, never as an empty list.
export function UnknownCallout({ title, reason, onRetry }: { title: string; reason: string; onRetry?: (() => void) | undefined }) {
  return (
    <Callout
      tone="unknown"
      title={title}
      role="status"
      actions={
        onRetry ? (
          <Button size="sm" icon="refresh" onClick={onRetry}>
            Try again
          </Button>
        ) : undefined
      }
    >
      <p className={styles.reason}>{reason}</p>
    </Callout>
  );
}

// Shown above a list whose last refresh failed: what is on screen is older, and from when.
export function StaleCallout<T>({ query }: { query: QueryResult<T> }) {
  if (query.status !== "error" || query.data === undefined) return null;
  const when = query.updatedAt === null ? "an unknown time" : new Date(query.updatedAt).toLocaleTimeString();
  return (
    <Callout
      tone="warn"
      title="Could not refresh"
      role="status"
      actions={
        <Button size="sm" icon="refresh" onClick={query.refetch}>
          Try again
        </Button>
      }
    >
      <p className={styles.reason}>
        {errorMessage(query.error)}. What is shown was read at {when}, and anything newer is unknown.
      </p>
    </Callout>
  );
}

// Cards of a list that is loading: the page's shape, with the region marked busy.
export function LoadingCards({ what, count = 2 }: { what: string; count?: number }) {
  return (
    <div className={styles.stack} aria-busy="true">
      <VisuallyHidden>
        <span role="status">Loading {what}…</span>
      </VisuallyHidden>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className={styles.skeletonCard}>
          <Skeleton width="30%" height={16} />
          <Skeleton lines={3} />
        </div>
      ))}
    </div>
  );
}

// A party id, cut after its hint and the start of its fingerprint, with the whole id one copy away.
export function PartyId({ id }: { id: string }) {
  return <Id value={id} head={partyIdHead(id)} tail={4} what="the party id" />;
}

export interface AdoptTarget {
  kind: AdoptKind;
  id: string;
  on: string[];
  // How the object is named in sentences, such as "the party alice".
  label: string;
}

// The spec column of a row: in the spec, or not, with the one action that adds it.
export function SpecMark({ inSpec, adoptable, reason, onAdd }: { inSpec: boolean; adoptable: boolean; reason: string | null; onAdd: () => void }) {
  if (inSpec)
    return (
      <Badge tone="ok" size="sm">
        in spec
      </Badge>
    );
  return (
    <span className={styles.specMark}>
      <Badge tone="attention" size="sm" title="Made through Sandtable. The spec does not declare it, so a new network from this spec would not have it">
        not in spec
      </Badge>
      {adoptable ? (
        <Button size="sm" variant="ghost" icon="plus" onClick={onAdd}>
          Add to spec
        </Button>
      ) : reason ? (
        <span className={styles.muted} title={reason}>
          cannot be added
        </span>
      ) : null}
    </span>
  );
}

type Preview = { status: "loading" } | { status: "ready"; response: AdoptResponse } | { status: "error"; message: string };

// Shows the spec change a target makes, from a preview the daemon computes, and makes it on request.
export function AdoptDialog({ ctx, target, onClose }: { ctx: WebContext; target: AdoptTarget | null; onClose: () => void }) {
  const toast = useToast();
  const [preview, setPreview] = useState<Preview>({ status: "loading" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (target === null) return;
    const controller = new AbortController();
    setPreview({ status: "loading" });
    const body: AdoptRequest = { kind: target.kind, id: target.id, preview: true };
    if (target.on.length > 0) body.on = target.on;
    ctx.api
      .call(deployRoutes.adopt, { body, signal: controller.signal })
      .then((response) => setPreview({ status: "ready", response }))
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setPreview({ status: "error", message: errorMessage(error) });
      });
    return () => controller.abort();
  }, [ctx, target]);

  async function add(): Promise<void> {
    if (target === null) return;
    setBusy(true);
    try {
      const body: AdoptRequest = { kind: target.kind, id: target.id };
      if (target.on.length > 0) body.on = target.on;
      const response = await ctx.api.call(deployRoutes.adopt, { body });
      ctx.cache.invalidate("deploy/");
      const waiting = response.plan !== null && planNeedsApproval(response.plan.steps);
      toast.show({
        title: response.changes.length === 0 ? "Already in the spec" : "Added to the spec",
        body:
          response.plan === null
            ? response.summary.join(" ")
            : `New spec revision. Plan “${response.plan.title}”${waiting ? " has steps waiting for approval on the network screen" : ` is ${response.plan.state}`}.`,
        tone: "ok",
      });
      onClose();
    } catch (error) {
      toast.show({ title: "Not added to the spec", body: errorMessage(error), tone: "danger" });
    } finally {
      setBusy(false);
    }
  }

  const ready = preview.status === "ready" ? preview.response : null;
  return (
    <Dialog
      open={target !== null}
      onClose={busy ? () => {} : onClose}
      title={target === null ? "Add to spec" : `Add ${target.label} to the spec`}
      description={target === null ? undefined : describeAdopt(target.kind, target.label, target.on)}
      size="lg"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" busy={busy} disabled={ready === null || ready.changes.length === 0} onClick={() => void add()}>
            Add to spec
          </Button>
        </>
      }
    >
      {preview.status === "loading" ? (
        <div className={styles.stack} aria-busy="true">
          <VisuallyHidden>
            <span role="status">Working out the change…</span>
          </VisuallyHidden>
          <Skeleton lines={3} />
        </div>
      ) : null}
      {preview.status === "error" ? (
        <Callout tone="danger" title="It cannot be added" role="alert">
          {preview.message}
        </Callout>
      ) : null}
      {ready ? (
        <div className={styles.stack}>
          <ul className={styles.list}>
            {ready.summary.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          {ready.changes.length > 0 ? <pre className={styles.code}>{JSON.stringify(ready.changes, null, 2)}</pre> : null}
        </div>
      ) : null}
    </Dialog>
  );
}

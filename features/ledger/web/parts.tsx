// Small pieces the ledger screens share. Logic lives in shared/.

import { createContext, useContext, type MouseEvent, type ReactNode } from "react";
import {
  Badge,
  Button,
  Callout,
  cx,
  Icon,
  Id,
  KeyValue,
  Skeleton,
  StatusGlyph,
  SwitchField,
  VisuallyHidden,
  type IconName,
  type KeyValueItem,
} from "@sandtable/ui";
import type { AppFilter, QueryResult, UpdateKind } from "@sandtable/model";
import {
  describeApps,
  describeCoverage,
  describeHidden,
  ledgerHref,
  partyIdHead,
  presentCollector,
  shortId,
  shortParty,
  templateSearch,
  unitLocation,
  startedBy,
  templateName,
  type LedgerCollectorStatus,
  type RootAction,
  type WorkflowLabel,
} from "../shared/index.ts";
import styles from "./LedgerScreen.module.css";

// What every part of the screen needs to link and to name parties: the module's base path, how to
// navigate in place, and the spec's aliases.
export interface LedgerNav {
  base: string;
  navigate(to: string): void;
  aliasOf(id: string): string | null;
  isParty(text: string): boolean;
}

const NavContext = createContext<LedgerNav>({ base: "/ledger", navigate: () => undefined, aliasOf: () => null, isParty: () => false });
export const LedgerNavProvider = NavContext.Provider;

export function useLedgerNav(): LedgerNav {
  return useContext(NavContext);
}

// A party as a person wrote it in a path, or as an id: by alias when it has one.
export function partyLabel(nav: LedgerNav, party: string): string {
  return nav.aliasOf(party) ?? (party.includes("::") ? shortParty(party) : party);
}

function plainClick(event: MouseEvent): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

// A link inside the app: a plain click navigates in place; any other opens it as the browser does.
export function Link({ href, children, title, className }: { href: string; children: ReactNode; title?: string | undefined; className?: string | undefined }) {
  const nav = useLedgerNav();
  return (
    <a
      href={href}
      title={title}
      className={cx(styles.link, className)}
      onClick={(event) => {
        if (!plainClick(event)) return;
        event.preventDefault();
        nav.navigate(href);
      }}
    >
      {children}
    </a>
  );
}

// A contract id that opens its contract page on a unit. The template, when known, narrows the search.
export function ContractLink({ unit, contractId, templateId = null }: { unit: string; contractId: string; templateId?: string | null }) {
  const nav = useLedgerNav();
  const href = ledgerHref(nav.base, unitLocation(unit, { tab: "contracts", contractId }), templateSearch(templateId));
  return (
    <Link href={href} title={`Open contract ${contractId} on ${unit}`} className={styles.mono}>
      {shortId(contractId, 14)}
    </Link>
  );
}

// An update id that opens its tree on a unit.
export function UpdateLink({ unit, updateId, party = null, label }: { unit: string; updateId: string; party?: string | null; label?: ReactNode }) {
  const nav = useLedgerNav();
  const href = ledgerHref(nav.base, unitLocation(unit, { party, updateId }));
  return (
    <Link href={href} title={`Open update ${updateId} on ${unit}`} className={label === undefined ? styles.mono : undefined}>
      {label ?? shortId(updateId, 14)}
    </Link>
  );
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function formatTime(iso: string | null): string {
  if (iso === null) return "an unknown time";
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? iso : new Date(ms).toLocaleString();
}

export function CollectorBadge({ status, size = "sm" }: { status: LedgerCollectorStatus | null; size?: "sm" | "md" }) {
  if (!status) {
    return (
      <Badge tone="unknown" glyph="question" size={size} title="The collector's state is not known.">
        unknown
      </Badge>
    );
  }
  const p = presentCollector(status.state);
  const title = [p.meaning, status.detail, status.error].filter((part): part is string => part !== null && part !== "").join(" ");
  return (
    <Badge tone={p.tone} glyph={p.glyph} size={size} title={title}>
      {p.label}
    </Badge>
  );
}

const UPDATE_KINDS: Record<UpdateKind, { icon: IconName | undefined; meaning: string }> = {
  transaction: { icon: undefined, meaning: "Contracts created, exercised, or archived" },
  reassignment: { icon: "transfer", meaning: "A contract moved from one synchronizer to another" },
  topology: { icon: "topology", meaning: "A change to the synchronizer's topology, such as a party hosted on a participant" },
};

// An update's kind as a neutral pill. Reassignments and topology changes also have an icon, so the
// rarer kinds stand out in a list of transactions by more than their word.
export function UpdateKindBadge({ kind }: { kind: UpdateKind }) {
  const p = UPDATE_KINDS[kind];
  return (
    <Badge tone="neutral" size="sm" icon={p.icon} title={p.meaning}>
      {kind}
    </Badge>
  );
}

// Whether a collector's data is current. When it is, its coverage is a quiet line next to the list;
// otherwise CollectorNote says what is missing.
export function collectorIsCurrent(status: LedgerCollectorStatus | null): boolean {
  return status !== null && presentCollector(status.state).data === "current" && !status.prunedGap && !status.departed;
}

// What the collector's state means for the list next to it. Silent when the data is current: the
// list's card says its coverage then.
export function CollectorNote({ status }: { status: LedgerCollectorStatus | null }) {
  if (!status) {
    return (
      <Callout tone="unknown" title="The collector's state is not known">
        <p className={styles.reason}>Whether this list is complete is unknown until the collector statuses load.</p>
      </Callout>
    );
  }
  if (collectorIsCurrent(status)) return null;
  const p = presentCollector(status.state);
  const coverage = describeCoverage(status);
  return (
    <Callout tone={p.tone} glyph={p.glyph} title={`Collector ${p.label}`} role="status">
      <div className={styles.stackTight}>
        <p className={styles.reason}>{p.meaning}</p>
        {status.detail && status.detail !== status.error ? <p className={styles.reason}>{status.detail}</p> : null}
        {status.error ? <p className={styles.mono}>{status.error}</p> : null}
        {coverage.map((line) => (
          <p key={line} className={styles.reason}>
            {line}
          </p>
        ))}
        {status.updatedAt ? <p className={styles.muted}>Last change {formatTime(status.updatedAt)}.</p> : null}
      </div>
    </Callout>
  );
}

// Shown when a refresh failed but earlier data is still on screen.
export function RefreshNote<T>({ query }: { query: QueryResult<T> }) {
  if (query.error === undefined || query.error === null || query.data === undefined) return null;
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
        {errorMessage(query.error)} What is shown arrived at {query.updatedAt === null ? "an unknown time" : new Date(query.updatedAt).toLocaleTimeString()},
        and anything newer is unknown.
      </p>
    </Callout>
  );
}

// A query with no data yet: loading, in the shape of what loads, or failed. A failure is unknown,
// never empty.
export function Pending<T>({ query, what, lines = 4 }: { query: QueryResult<T>; what: string; lines?: number }) {
  if (query.status === "error") {
    return (
      <Callout
        tone="unknown"
        title={`${capitalize(what)} unknown`}
        role="alert"
        actions={
          <Button size="sm" icon="refresh" onClick={query.refetch}>
            Try again
          </Button>
        }
      >
        <p className={styles.reason}>{errorMessage(query.error)}</p>
      </Callout>
    );
  }
  return (
    <div className={styles.stack} aria-busy="true">
      <VisuallyHidden>
        <span role="status">Loading {what}…</span>
      </VisuallyHidden>
      <Skeleton width="40%" />
      <Skeleton lines={lines} />
    </div>
  );
}

// A party by its alias from the spec's seed when it has one, by its id otherwise. The whole id is
// in the tooltip.
export function PartyName({ id, onSelect }: { id: string; onSelect?: ((party: string) => void) | undefined }) {
  const alias = useLedgerNav().aliasOf(id);
  if (!onSelect) {
    if (alias === null) return <Id value={id} head={partyIdHead(id)} tail={0} copy={false} />;
    return (
      <span className={styles.alias} title={id}>
        {alias}
      </span>
    );
  }
  return (
    <button type="button" className={styles.partyLink} title={`View as ${id}`} onClick={() => onSelect(id)}>
      {alias ?? shortParty(id)}
    </button>
  );
}

export function Parties({ ids, onSelect }: { ids: readonly string[]; onSelect?: ((party: string) => void) | undefined }) {
  if (ids.length === 0) return <span className={styles.muted}>none</span>;
  return (
    <span className={styles.parties}>
      {ids.map((id) => (
        <PartyName key={id} id={id} onSelect={onSelect} />
      ))}
    </span>
  );
}

// What started an update (shared/roots.ts): each distinct choice of its root actions, or "create", at
// most two, with every root action in the tooltip. Unknown when the header does not say.
export function RootChoices({ roots, seenOn }: { roots: readonly RootAction[] | undefined | null; seenOn?: string | undefined }) {
  if (roots === undefined || roots === null) return <span className={styles.muted}>unknown</span>;
  if (roots.length === 0) return <span className={styles.muted}>none</span>;
  const labels = [...new Set(roots.map((root) => root.choice ?? "create"))];
  const shown = labels.slice(0, 2);
  const title = [
    ...roots.map((root) =>
      root.choice === null
        ? `create ${templateName(root.templateId)}`
        : `${root.choice} on ${templateName(root.templateId)}${root.interfaceId === null ? "" : `, through ${templateName(root.interfaceId)}`}`,
    ),
    ...(seenOn === undefined ? [] : [`As ${seenOn} sees it`]),
  ].join("\n");
  return (
    <span className={styles.choices} title={title}>
      {shown.map((label) =>
        label === "create" && roots.some((root) => root.choice === null) ? (
          <span key={label} className={styles.muted}>
            create
          </span>
        ) : (
          <code key={label} className={styles.choice}>
            {label}
          </code>
        ),
      )}
      {labels.length > shown.length ? <span className={styles.muted}>+{labels.length - shown.length}</span> : null}
    </span>
  );
}

// The parties that started an update: its root exercises' acting parties, and its root creates'
// signatories, who authorized them.
export function RootParties({ roots, onSelect }: { roots: readonly RootAction[] | undefined | null; onSelect?: ((party: string) => void) | undefined }) {
  if (roots === undefined || roots === null) return <span className={styles.muted}>unknown</span>;
  const parties = startedBy(roots);
  const createsOnly = roots.length > 0 && roots.every((root) => root.choice === null);
  return (
    <span title={createsOnly ? "A create has no acting parties: these are its signatories, who authorized it." : undefined}>
      <Parties ids={parties.slice(0, 3)} onSelect={onSelect} />
      {parties.length > 3 ? <span className={styles.muted}> +{parties.length - 3}</span> : null}
    </span>
  );
}

// The apps an update belongs to (PLAN.md v6, phase A8): one app's title, or a mark that it is between
// apps, naming them. Nothing for an update of no app.
export function AppTags({ apps, filter }: { apps: readonly string[]; filter: Pick<AppFilter, "titleOf"> }) {
  const words = describeApps(apps, filter.titleOf);
  if (words === null) return <span className={styles.muted}>none</span>;
  if (apps.length === 1) {
    return (
      <Badge tone="neutral" size="sm" title={`It belongs to ${words} because it was seen on that app's validators or names its parties.`}>
        {words}
      </Badge>
    );
  }
  // Between apps: the mark, then a chip per app, which wrap inside a narrow column or cell.
  return (
    <span className={styles.appTags} title={`It was seen on the validators of more than one app, or names their parties, so it is ${words}.`}>
      <span className={styles.between}>
        <StatusGlyph shape="diamond" />
        between
      </span>
      {apps.map((app) => (
        <Badge key={app} tone="neutral" size="sm">
          {filter.titleOf(app)}
        </Badge>
      ))}
      <VisuallyHidden>{words}</VisuallyHidden>
    </span>
  );
}

// The workflow steps an update was matched to (milestone W, phase W2), each a link to the step on the
// Workflows screen. Unplaced: the update fits several steps, which are all shown, dashed. Legs are
// shown only when asked for.
export function WorkflowTags({ labels, legs = false }: { labels: readonly WorkflowLabel[]; legs?: boolean }) {
  const shown = labels.filter((label) => legs || label.leg === null);
  if (shown.length === 0) return <span className={styles.muted}>none</span>;
  const unplaced = shown.some((label) => label.unplaced);
  return (
    <span className={styles.workflowTags}>
      {unplaced ? (
        <span
          className={styles.between}
          title="Conditions and lineage could not tell these steps apart: Sandtable did not see the contract it exercises created, or the steps lack conditions that tell them apart."
        >
          <StatusGlyph shape="diamond" />
          fits {shown.length}
        </span>
      ) : null}
      {shown.map((label) => (
        <Link
          key={`${label.app}/${label.workflow}/${label.step}/${label.leg ?? ""}`}
          className={cx(styles.workflowTag, label.unplaced && styles.workflowTagUnplaced)}
          href={workflowStepHref(label)}
          title={`${label.title}: ${label.stepTitle}${label.legTitle ? `, ${label.legTitle}` : ""}. ${label.unplaced ? "One of the steps it fits" : `Placed by ${HOW[label.how]}`}. Open it on the Workflows screen.`}
        >
          <Icon name="workflow" size={12} />
          <span>{label.title}</span>
          <span className={styles.workflowStep}>
            {label.stepTitle}
            {label.legTitle ? ` · ${label.legTitle}` : ""}
          </span>
        </Link>
      ))}
    </span>
  );
}

// The step on the Workflows screen, which lives at /workflows.
export function workflowStepHref(label: Pick<WorkflowLabel, "app" | "workflow" | "step">): string {
  return `/workflows/${encodeURIComponent(label.app)}/${encodeURIComponent(label.workflow)}?${new URLSearchParams({ step: label.step }).toString()}`;
}

const HOW: Record<WorkflowLabel["how"], string> = {
  action: "its action alone",
  condition: "the step's conditions",
  lineage: "lineage: the step that created the contract it exercises",
};

// Labeled facts, as the kit's key-value list.
export function Facts({ items, layout = "columns" }: { items: [string, ReactNode][]; layout?: "columns" | "stacked" }) {
  const list: KeyValueItem[] = items.map(([label, value]) => ({ label, value, key: label }));
  return <KeyValue items={list} layout={layout} />;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// The switch that hides network automation (shared/automation.ts), with how many updates it hid.
// `where` finishes the count's sentence, such as "on this page".
export function AutomationSwitch({
  hide,
  hidden,
  where,
  onChange,
}: {
  hide: boolean;
  hidden: number | null;
  where: string;
  onChange: (hide: boolean) => void;
}) {
  const what = "Splice's own transactions among the network's parties, such as rewards, liveness records, and rounds";
  return (
    <SwitchField
      className={styles.automationSwitch}
      label="Hide network automation"
      hint={hide && hidden !== null ? `${what}. ${describeHidden(hidden)} ${where}.` : `${what}.`}
      checked={hide}
      onChange={(event) => onChange(event.target.checked)}
    />
  );
}

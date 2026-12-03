// The UI kit gallery at /kit: every component in every variant and state, in the current theme.
// Phase-2 screens are built from what is shown here; packages/ui/DESIGN.md says when to use which.

import { useState, type ReactNode } from "react";
import { parseMarkdown } from "@sandtable/markdown";
import { HOST_STATUSES, OBSERVED_STATUSES, UNIT_ACTIVITIES, UNIT_STATUSES, type ScreenProps } from "@sandtable/model";
import {
  ActivityBadge,
  Badge,
  Button,
  ButtonLink,
  Callout,
  Card,
  CheckboxField,
  ConfirmDialog,
  consequences,
  CopyButton,
  Dialog,
  EmptyState,
  FieldRow,
  FileDrop,
  Icon,
  ICON_NAMES,
  IconButton,
  Id,
  KeyValue,
  Markdown,
  Meter,
  NetworkView,
  PageHeader,
  PlanView,
  presentStatus,
  RadioGroup,
  SegmentedControl,
  SelectField,
  Skeleton,
  Spinner,
  Statement,
  StatusBadge,
  SwitchField,
  Table,
  Tabs,
  TextareaField,
  TextField,
  Tooltip,
  useToast,
  type Column,
  type NetworkViewEdge,
  type NetworkViewNode,
  type PlanViewStep,
  type Tone,
} from "@sandtable/ui";
import { KitWorkflows } from "./KitWorkflows.tsx";
import styles from "./KitScreen.module.css";

const NODES: NetworkViewNode[] = [
  { id: "global", kind: "sv", status: "running", activity: "restarting" },
  ...UNIT_STATUSES.filter((s) => s !== "absent").map((status): NetworkViewNode => ({ id: `v-${status}`, kind: "validator", status })),
  { id: "v-restarting", kind: "validator", status: "degraded", activity: "restarting" },
  { id: "v-new", kind: "validator", status: "absent", pending: true, detail: "added by plan" },
];
// A departed validator has no link: it is gone, only its license stays on the synchronizer.
const EDGES: NetworkViewEdge[] = NODES.filter((n) => n.kind === "validator" && n.status !== "departed").map((n) => ({
  from: n.id,
  to: "global",
  state: n.pending ? "pending" : n.status === "running" ? "up" : n.status === "unknown" ? "unknown" : "down",
}));

const REMOVE_STEPS: PlanViewStep[] = [
  { id: "1", class: "disruptive", title: "Restart the shared processes without bank-b", state: "done", interrupts: "every node, for about 90 seconds" },
  { id: "2", class: "destructive", title: "Drop the databases of bank-b", unit: "bank-b", loses: "every contract and party bank-b hosts", state: "running" },
  { id: "3", class: "safe", title: "Forget the port block of bank-b", state: "pending" },
];

// A long plan halfway through: the done steps fold into one line with foldDone.
const LONG_STEPS: PlanViewStep[] = [
  ...[
    "Reserve ports for bank-c",
    "Write the Canton configuration",
    "Write the Splice configuration",
    "Create bank-c's databases",
    "Pull nothing new",
    "Validate the configuration",
  ].map((title, i): PlanViewStep => ({ id: `l${i + 1}`, class: "safe", title, state: "done" })),
  {
    id: "l7",
    class: "disruptive",
    title: "Restart the shared processes",
    state: "running",
    interrupts: "every node, for about 90 seconds",
    startedAt: new Date(Date.now() - 95_000).toISOString(),
    progress: "starting the shared processes. Compose starts Splice once Canton reports healthy",
  },
  { id: "l8", class: "safe", title: "Wait until every node is ready", state: "pending" },
  {
    id: "l9",
    class: "destructive",
    title: "Drop the databases of old-bank",
    unit: "old-bank",
    state: "awaiting-approval",
    loses: "every contract old-bank hosts",
  },
];

const FAILED_STEPS: PlanViewStep[] = [
  { id: "1", class: "safe", title: "Allocate party trader on market", state: "failed", detail: "The participant answered 503. Retry it or decide what to do." },
  { id: "2", class: "safe", title: "Run script Setup:init", state: "uncertain", detail: "The daemon stopped while it ran. It is not run again by itself." },
];

const TONES: readonly Tone[] = ["ok", "busy", "warn", "danger", "neutral", "attention", "unknown"];

const TONE_USE: Record<Tone, string> = {
  ok: "running, done, safe",
  busy: "in progress, restarting",
  warn: "degraded, disruptive",
  danger: "failed, interrupted, destructive",
  neutral: "stopped, pending, facts",
  attention: "orphaned, stray, uncertain",
  unknown: "could not be read",
};

const SURFACES = [
  ["bg", "Canvas behind everything"],
  ["surface", "Cards, sidebar, tables"],
  ["surface-sunken", "Wells, footers, logs"],
  ["surface-hover", "Hovered rows and items"],
  ["surface-active", "Pressed, tracks"],
  ["border", "Hairlines"],
  ["border-strong", "Control outlines"],
  ["border-control", "Checkboxes, switches"],
  ["accent", "Primary action"],
  ["accent-soft", "Current place"],
] as const;

const TYPE_SCALE = [
  ["2xl", "Page title", "24 / semibold"],
  ["xl", "Dialog hero", "20 / semibold"],
  ["lg", "Plan and dialog titles", "16 / semibold"],
  ["md", "Body and controls", "14 / regular"],
  ["sm", "Labels, hints, table cells in dense views", "13 / medium"],
  ["xs", "Table headers, badges, small print", "12 / medium"],
] as const;

interface Endpoint {
  name: string;
  port: number;
  auth: "token" | "none";
  address: string;
}

const ENDPOINTS: Endpoint[] = [
  { name: "Ledger API", port: 20101, auth: "token", address: "127.0.0.1:20101" },
  { name: "Admin API", port: 20102, auth: "none", address: "127.0.0.1:20102" },
  { name: "JSON Ledger API", port: 20175, auth: "token", address: "http://127.0.0.1:20175" },
];

const ENDPOINT_COLUMNS: Column<Endpoint>[] = [
  { id: "name", header: "Endpoint", cell: (r) => r.name },
  {
    id: "auth",
    header: "Auth",
    cell: (r) =>
      r.auth === "none" ? (
        <Badge tone="warn" size="sm" glyph="triangle">
          no auth
        </Badge>
      ) : (
        <Badge tone="neutral" size="sm">
          token
        </Badge>
      ),
  },
  { id: "address", header: "Address", dropWhenNarrow: true, cell: (r) => <Id value={r.address} what={`the ${r.name} address`} head={24} tail={0} /> },
  { id: "port", header: "Port", cell: (r) => r.port, numeric: true },
];

interface Update {
  offset: number;
  updateId: string;
  kind: string;
  at: string;
}

const UPDATES: Update[] = Array.from({ length: 18 }, (_, i) => ({
  offset: 4120 + i * 3,
  updateId: `1220${(0x9f3e2a71 + i * 7919).toString(16)}c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1${i.toString(16).padStart(2, "0")}`,
  kind: i % 4 === 0 ? "reassignment" : "transaction",
  at: `00:${String(41 + Math.floor(i / 2)).padStart(2, "0")}:${String((i * 17) % 60).padStart(2, "0")}`,
}));

const UPDATE_COLUMNS: Column<Update>[] = [
  { id: "offset", header: "Offset", cell: (u) => u.offset, numeric: true, width: "96px" },
  { id: "id", header: "Update id", cell: (u) => <Id value={u.updateId} what="the update id" head={12} tail={6} /> },
  { id: "kind", header: "Kind", cell: (u) => u.kind },
  { id: "at", header: "Recorded", cell: (u) => u.at, numeric: true },
];

// Cells of several lines start at the top, and the name column keeps a readable width.
const REACH_COLUMNS: Column<Endpoint>[] = [
  { id: "name", header: "Endpoint", minWidth: "10rem", verticalAlign: "top", cell: (r) => r.name },
  {
    id: "reach",
    header: "Reached by",
    verticalAlign: "top",
    cell: (r) => (
      <span className={styles.cellLines}>
        <Id value={r.address} what={`the ${r.name} address`} head={24} tail={0} />
        <span>{r.auth === "none" ? "Anyone on this machine" : "A token for the unit's user"}</span>
      </span>
    ),
  },
];

// Text someone else writes, such as a README: the docs site renders the same subset.
const MARKDOWN_SAMPLE = parseMarkdown(`### What to look at

In the app, pick **alice** and choose *Offer to bob*. Then open [her latest transaction](https://docs.canton.network) and the \`TransferOffer\` it created.

- One created contract, signed by issuer and alice
- Observed by bob, so bank-b holds it too

| Party | Hosted on |
| --- | --- |
| alice | \`bank-a\` |
| bob | \`bank-b\` |

\`\`\`sh
sandtable acs bank-a --party alice   # the contracts alice sees
\`\`\`

> **Tip** Update ids are the same on every validator. Offsets are not.
`).blocks;

const PARTY = "trader::1220f2a7c3b9e4d5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1";

const SECTIONS = [
  ["foundations", "Foundations"],
  ["icons", "Icons"],
  ["buttons", "Buttons"],
  ["status", "Badges and status"],
  ["forms", "Forms"],
  ["navigation", "Navigation"],
  ["cards", "Cards and data"],
  ["feedback", "Feedback"],
  ["text", "Text"],
  ["overlays", "Overlays"],
  ["plans", "Plans"],
  ["network", "Network view"],
  ["workflows", "Workflows"],
] as const;

function Section({ id, title, lead, children }: { id: string; title: string; lead: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className={styles.section} aria-labelledby={`${id}-title`}>
      <div className={styles.sectionHead}>
        <h2 id={`${id}-title`} className={styles.sectionTitle}>
          {title}
        </h2>
        <p className={styles.sectionLead}>{lead}</p>
      </div>
      {children}
    </section>
  );
}

function Specimen({ label, children, wide = false }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? styles.specimenWide : styles.specimen}>
      <p className={styles.specimenLabel}>{label}</p>
      <div className={styles.specimenBody}>{children}</div>
    </div>
  );
}

export function KitScreen(_props: ScreenProps) {
  const toast = useToast();
  const [dialog, setDialog] = useState(false);
  const [confirm, setConfirm] = useState<"warn" | "danger" | null>(null);
  const [dropped, setDropped] = useState<File | null>(null);
  const [name, setName] = useState("Bank D");
  const [tab, setTab] = useState("units");
  const [layout, setLayout] = useState<"shared" | "isolated">("shared");
  const [theme, setTheme] = useState<"system" | "light" | "dark">("system");
  const [selected, setSelected] = useState<string | null>("Admin API");
  const [intent, setIntent] = useState<"running" | "stopped">("running");
  const nameError = /^[a-z][a-z0-9-]{0,19}$/.test(name) ? null : "Lowercase letters, digits, and hyphens, starting with a letter, at most 20.";

  return (
    <div className={styles.screen}>
      <PageHeader
        title="UI kit"
        description="Every component of @sandtable/ui in every variant and state, in the current theme. Switch the theme in the sidebar to check both."
        meta={
          <>
            <span>{ICON_NAMES.length} icons</span>
            <span>{OBSERVED_STATUSES.length} observed statuses</span>
            <span>Guide: packages/ui/DESIGN.md</span>
          </>
        }
      />

      <nav className={styles.toc} aria-label="Sections of the kit">
        {SECTIONS.map(([id, label]) => (
          <a key={id} href={`#${id}`} className={styles.tocLink}>
            {label}
          </a>
        ))}
      </nav>

      <Section id="foundations" title="Foundations" lead="Tokens from theme.css. Components read only these, so both themes follow from one set of names.">
        <Card title="Surfaces and accent" description="A cool-gray canvas, white surfaces, hairline borders, one accent.">
          <div className={styles.swatches}>
            {SURFACES.map(([token, use]) => (
              <div key={token} className={styles.swatch}>
                <span className={styles.swatchChip} style={{ background: `var(--st-color-${token})` }} />
                <code>--st-color-{token}</code>
                <span>{use}</span>
              </div>
            ))}
          </div>
        </Card>
        <div className={styles.two}>
          <Card title="Tones" description="Foreground, soft background, and border. Status is never color alone: each pairs with a shape and a word.">
            <div className={styles.toneList}>
              {TONES.map((tone) => (
                <div key={tone} className={styles.toneRow}>
                  <Badge tone={tone} glyph={tone === "unknown" ? "question" : tone === "busy" ? "spinner" : "dot"}>
                    {tone}
                  </Badge>
                  <span className={styles.muted}>{TONE_USE[tone]}</span>
                </div>
              ))}
            </div>
          </Card>
          <Card title="Text" description="Three levels of slate, all at least 4.5:1 on every surface.">
            <div className={styles.textLevels}>
              <p style={{ color: "var(--st-color-text)" }}>Text: titles, values, and body.</p>
              <p style={{ color: "var(--st-color-text-muted)" }}>Muted: descriptions, labels, hints.</p>
              <p style={{ color: "var(--st-color-text-faint)" }}>Faint: section headings in the sidebar, placeholders.</p>
              <p style={{ color: "var(--st-color-accent-text)" }}>Accent text: links and the current place.</p>
            </div>
          </Card>
        </div>
        <div className={styles.two}>
          <Card title="Type scale" description="The system font. Tabular figures for numbers, monospace for ids.">
            <div className={styles.typeScale}>
              {TYPE_SCALE.map(([size, use, spec]) => (
                <div key={size} className={styles.typeRow}>
                  <span style={{ fontSize: `var(--st-text-${size})`, fontWeight: size === "2xl" || size === "xl" || size === "lg" ? 600 : undefined }}>
                    {use}
                  </span>
                  <code className={styles.muted}>
                    --st-text-{size} · {spec}
                  </code>
                </div>
              ))}
              <div className={styles.typeRow}>
                <code>participant::1220a0b1…e6f7</code>
                <code className={styles.muted}>--st-font-mono</code>
              </div>
            </div>
          </Card>
          <Card title="Space, shape, elevation" description="A 4px grid. 8px corners on controls, 12px on cards. Shadows grow with height.">
            <div className={styles.spaceRow}>
              {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                <div key={n} className={styles.spaceItem}>
                  <span className={styles.spaceBar} style={{ width: `var(--st-space-${n})` }} />
                  <code className={styles.muted}>{n}</code>
                </div>
              ))}
            </div>
            <div className={styles.elevations}>
              {(["xs", "sm", "md", "lg"] as const).map((level) => (
                <div key={level} className={styles.elevation} style={{ boxShadow: `var(--st-shadow-${level})` }}>
                  <code>shadow-{level}</code>
                </div>
              ))}
            </div>
          </Card>
        </div>
      </Section>

      <Section id="icons" title="Icons" lead="In-house line icons on a 16px grid. Decorative by default; give a label when an icon stands alone.">
        <Card>
          <div className={styles.icons}>
            {ICON_NAMES.map((icon) => (
              <div key={icon} className={styles.iconCell}>
                <Icon name={icon} size={20} />
                <code>{icon}</code>
              </div>
            ))}
          </div>
        </Card>
      </Section>

      <Section id="buttons" title="Buttons" lead="One primary action per view. Warn for what interrupts, danger for what deletes: both ask first.">
        <Card>
          <div className={styles.specimens}>
            <Specimen label="Variants">
              <Button variant="primary">Add validators</Button>
              <Button>Show the plan</Button>
              <Button variant="ghost">Close</Button>
              <Button variant="warn">Park</Button>
              <Button variant="danger">Remove</Button>
            </Specimen>
            <Specimen label="With icons">
              <Button variant="primary" icon="plus">
                Add validators
              </Button>
              <Button icon="refresh">Refresh</Button>
              <Button icon="terminal">Logs</Button>
              <Button variant="ghost" iconEnd="external">
                Docs
              </Button>
              <Button variant="danger" icon="trash">
                Remove
              </Button>
            </Specimen>
            <Specimen label="Sizes">
              <Button size="sm">Small</Button>
              <Button>Medium</Button>
              <Button size="lg" variant="primary">
                Large
              </Button>
            </Specimen>
            <Specimen label="States">
              <Button variant="primary" busy>
                Approving
              </Button>
              <Button busy>Loading</Button>
              <Button disabled>Disabled</Button>
              <Button variant="primary" disabled>
                Disabled
              </Button>
            </Specimen>
            <Specimen label="Icon buttons">
              <IconButton icon="x" label="Close" />
              <IconButton icon="more" label="More actions" />
              <IconButton icon="refresh" label="Refresh" variant="secondary" />
              <IconButton icon="plus" label="Add" variant="primary" />
              <IconButton icon="copy" label="Copy" size="sm" />
              <IconButton icon="refresh" label="Refreshing" busy />
            </Specimen>
            <Specimen label="Extra small, inside a chip">
              <Badge tone="ok" glyph="dot">
                act as trader
                <IconButton icon="x" size="xs" label="Revoke act as trader" />
              </Badge>
              <Badge tone="neutral">
                read as bank
                <IconButton icon="x" size="xs" label="Revoke read as bank" />
              </Badge>
            </Specimen>
            <Specimen label="Links drawn as buttons">
              <ButtonLink href="#buttons" size="sm">
                Try
              </ButtonLink>
              <ButtonLink href="#plans" variant="secondary" iconEnd="chevron-right">
                Open the plan
              </ButtonLink>
            </Specimen>
          </div>
        </Card>
      </Section>

      <Section id="status" title="Badges and status" lead="Soft pills. A status is a shape, a word, and its meaning on hover: it never depends on color alone.">
        <Card title="Observed statuses" description="PLAN.md section 7.3, with what each applies to.">
          <div className={styles.statusGrid}>
            {OBSERVED_STATUSES.map((status) => (
              <div key={status} className={styles.status}>
                <StatusBadge status={status} />
                <p>{presentStatus(status).meaning}</p>
                <p className={styles.applies}>
                  {[UNIT_STATUSES.includes(status) ? "units" : null, HOST_STATUSES.includes(status) ? "hosts" : null].filter(Boolean).join(" and ")}
                </p>
              </div>
            ))}
          </div>
        </Card>
        <Card>
          <div className={styles.specimens}>
            <Specimen label="Activity next to the status it keeps">
              {UNIT_ACTIVITIES.map((activity) => (
                <ActivityBadge key={activity} activity={activity} />
              ))}
              <StatusBadge status="running" activity="restarting" />
              <StatusBadge status="stopped" detail="parked" />
            </Specimen>
            <Specimen label="Sizes">
              <StatusBadge status="running" size="sm" />
              <StatusBadge status="running" />
              <Badge tone="neutral" size="sm">
                shared layout
              </Badge>
              <Badge tone="warn" size="sm" glyph="triangle">
                no auth
              </Badge>
            </Specimen>
            <Specimen label="A kind, with an icon for the rarer ones">
              <Badge tone="neutral" size="sm">
                transaction
              </Badge>
              <Badge tone="neutral" size="sm" icon="transfer">
                reassignment
              </Badge>
              <Badge tone="neutral" size="sm" icon="topology">
                topology
              </Badge>
            </Specimen>
          </div>
        </Card>
      </Section>

      <Section id="forms" title="Forms" lead="Native controls, restyled. Labels above, hints and errors below and wired to aria-describedby.">
        <div className={styles.two}>
          <Card title="Text and choice">
            <form className={styles.form} onSubmit={(e) => e.preventDefault()}>
              <TextField
                label="Validator id"
                value={name}
                onChange={(e) => setName(e.target.value)}
                hint="Becomes part of container and database names."
                error={nameError}
              />
              <TextField label="Party hint" placeholder="trader" hint="The node may ignore it." />
              <TextField label="Participant id" defaultValue="participant::1220a0b1c2d3" mono disabled />
              <SelectField
                label="Synchronizer"
                options={[
                  { value: "global", label: "global (the SV's)" },
                  { value: "private-1", label: "private-1 (arrives in M4)", disabled: true },
                ]}
              />
              <SelectField
                label="Package"
                hint="Grouped, with the Daml system packages last."
                options={[
                  { group: "Your packages", options: [{ value: "demo-trade", label: "demo-trade 1.0.0 (59e73659…)" }] },
                  { group: "Splice packages", options: [{ value: "splice-util", label: "splice-util 0.1.0 (0f319b3b…)" }] },
                  {
                    group: "Daml system packages",
                    options: [
                      { value: "daml-prim", label: "daml-prim 0.0.0 (2857149d…)" },
                      { value: "daml-stdlib", label: "daml-stdlib 3.3.0 (9d1a644e…)" },
                    ],
                  },
                ]}
              />
              <TextareaField
                label="Create arguments"
                defaultValue={'{\n  "owner": "trader"\n}'}
                mono
                hint="JSON, as the JSON Ledger API encodes Daml values."
              />
            </form>
          </Card>
          <Card title="Toggles and groups">
            <div className={styles.form}>
              <CheckboxField label="Start it now" hint="Otherwise it is added parked." defaultChecked />
              <CheckboxField label="Vet the package on every validator" />
              <CheckboxField label="I understand the data is lost" error="Confirm to continue." />
              <SwitchField label="Follow new updates" hint="Takes effect at once." defaultChecked />
              <SwitchField label="Show departed validators" />
              <RadioGroup<"running" | "stopped">
                label="Run intent"
                value={intent}
                onChange={setIntent}
                options={[
                  { value: "running", label: "Running", hint: "Started with the next plan." },
                  { value: "stopped", label: "Parked", hint: "Left out of the running configuration, databases kept." },
                ]}
              />
              <div className={styles.inlineControls}>
                <SegmentedControl
                  label="Layout"
                  value={layout}
                  onChange={setLayout}
                  options={[
                    { value: "shared", label: "Shared" },
                    { value: "isolated", label: "Isolated" },
                  ]}
                />
                <SegmentedControl
                  label="Theme"
                  value={theme}
                  onChange={setTheme}
                  size="sm"
                  iconOnly
                  options={[
                    { value: "system", label: "Match the system", icon: "monitor" },
                    { value: "light", label: "Light", icon: "sun" },
                    { value: "dark", label: "Dark", icon: "moon" },
                  ]}
                />
              </div>
            </div>
          </Card>
        </div>
        <div className={styles.two}>
          <Card title="Rows and files" description="A button stays level with the control beside it, whatever hint the field shows.">
            <div className={styles.form}>
              <FieldRow>
                <TextField label="Read at offset" hint="Empty: the ledger end" inputMode="numeric" />
                <Button>Read</Button>
              </FieldRow>
              <FieldRow>
                <TextField label="Template id" hint={'"#<package name>:<Module>:<Template>"'} mono />
                <Button>Use the package</Button>
              </FieldRow>
              <FileDrop
                label="DAR file"
                accept=".dar"
                icon="deploy"
                file={dropped}
                onFile={setDropped}
                prompt="Choose a DAR file, or drop it here"
                hint={dropped === null ? "A .dar of up to 32 MB" : "Choose or drop another to replace it."}
                error={dropped !== null && !dropped.name.endsWith(".dar") ? `${dropped.name} is not a .dar file` : null}
              />
            </div>
          </Card>
          <Card title="Before an action" description="What it does, said before it runs. What it interrupts or loses is a warn or danger callout.">
            <div className={styles.form}>
              <Statement>
                Uploads app-1.0.0.dar (2.0 KB) to bank-a and bank-b and vets every package in it. Nothing is interrupted, and the spec is not changed.
              </Statement>
              <Statement title="What the plan does">
                <ul>
                  <li>Adds bank-c to the spec and reserves its ports.</li>
                  <li>Writes the change into sandtable.json and makes a plan. Nothing runs until you approve the plan.</li>
                </ul>
              </Statement>
            </div>
          </Card>
        </div>
      </Section>

      <Section id="navigation" title="Navigation" lead="A page header holds the only h1, a one-line description, actions at the right, and the screen's tabs.">
        <Card>
          <PageHeader
            title="Deploy"
            badge={<StatusBadge status="running" size="sm" />}
            description="DARs, parties, users, and commands, on every validator of the network."
            meta={
              <>
                <span>
                  Spec revision <code>8c1d4e0b</code>
                </span>
                <span>Observed 00:57:10</span>
              </>
            }
            actions={
              <>
                <Button icon="refresh">Refresh</Button>
                <Button variant="primary" icon="plus">
                  Upload DAR
                </Button>
              </>
            }
            tabs={
              <Tabs
                label="Deploy sections"
                current={tab}
                onSelect={setTab}
                items={[
                  { id: "units", label: "DARs", count: 3 },
                  { id: "parties", label: "Parties", count: 12 },
                  { id: "users", label: "Users" },
                  { id: "submit", label: "Submit" },
                  { id: "later", label: "Traffic", disabled: true },
                ]}
              />
            }
          />
        </Card>
      </Section>

      <Section id="cards" title="Cards and data" lead="Cards sit on the canvas. A table fills a flush card; the card is its frame.">
        <div className={styles.two}>
          <Card
            title="Unit bank-a"
            description="Validator in the shared processes."
            actions={<IconButton icon="x" label="Close" size="sm" />}
            footer={
              <>
                <Button size="sm" variant="warn">
                  Park
                </Button>
                <Button size="sm" variant="danger">
                  Remove
                </Button>
              </>
            }
          >
            <KeyValue
              items={[
                { label: "Status", value: <StatusBadge status="running" size="sm" /> },
                { label: "Runs in", value: "canton, splice, postgres" },
                { label: "Ports", value: "20100–20199", mono: true },
                {
                  label: "Participant",
                  value: <Id value="participant::1220a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7" what="the participant id" head={16} tail={4} />,
                },
                { label: "Operator party", value: <Id value={PARTY} what="the operator party" /> },
                {
                  label: "Memory",
                  value: (
                    <Badge tone="unknown" size="sm" glyph="question">
                      unknown
                    </Badge>
                  ),
                },
              ]}
            />
          </Card>
          <Card title="Summary" description="Stacked and inline key-value lists.">
            <div className={styles.form}>
              <KeyValue
                layout="stacked"
                items={[
                  { label: "Units", value: "6" },
                  { label: "Departed", value: "2" },
                  { label: "Spec revision", value: "8c1d4e0b", mono: true, title: "8c1d4e0b7f3a…" },
                  { label: "Layout", value: "shared" },
                ]}
              />
              <KeyValue
                layout="inline"
                items={[
                  { label: "name", value: "demo", mono: true },
                  { label: "instance", value: "nw-3f9c2a71", mono: true },
                  { label: "applied", value: "same" },
                ]}
              />
              <div className={styles.copyRow}>
                <code>127.0.0.1:20101</code>
                <CopyButton text="127.0.0.1:20101" what="the Ledger API address" />
                <CopyButton text="127.0.0.1:20101" what="the Ledger API address" label="Copy" variant="secondary" />
              </div>
            </div>
          </Card>
        </div>
        <Card
          title="Endpoints"
          description="Selectable rows, a numeric column, ids cut in the middle. The address column gives way when the table is narrower than 720px, as in the two small tables below."
          flush
          actions={
            <Button size="sm" icon="filter">
              Filter
            </Button>
          }
        >
          <Table
            caption="Endpoints"
            hideCaption
            columns={ENDPOINT_COLUMNS}
            rows={ENDPOINTS}
            rowKey={(r) => r.name}
            selectedKey={selected}
            onRowSelect={(r) => setSelected(r.name)}
          />
        </Card>
        <Card title="Updates" description="A long table scrolls under a sticky header. Offsets and times use tabular figures." flush>
          <Table caption="Updates" hideCaption columns={UPDATE_COLUMNS} rows={UPDATES} rowKey={(u) => String(u.offset)} maxHeight="280px" dense />
        </Card>
        <Card
          title="Cells of several lines"
          description="verticalAlign top lines the cells up as rows; minWidth keeps a column readable, and a narrow table scrolls."
          flush
        >
          <Table caption="How each endpoint is reached" hideCaption columns={REACH_COLUMNS} rows={ENDPOINTS} rowKey={(r) => r.name} />
        </Card>
        <div className={styles.two}>
          <Card title="Loading" flush>
            <Table caption="Loading rows" hideCaption columns={ENDPOINT_COLUMNS} rows={[]} rowKey={(r) => r.name} loading />
          </Card>
          <Card title="Empty" flush>
            <Table
              caption="No rows"
              hideCaption
              columns={ENDPOINT_COLUMNS}
              rows={[]}
              rowKey={(r) => r.name}
              empty={<EmptyState compact icon="search" title="No endpoints yet" description="A unit publishes its endpoints once it is created." />}
            />
          </Card>
        </div>
      </Section>

      <Section id="feedback" title="Feedback" lead="Callouts for states that need attention, toasts for what just happened, skeletons while loading.">
        <div className={styles.two}>
          <Card title="Callouts">
            <div className={styles.form}>
              <Callout tone="warn" title="Restarts the shared processes">
                Every node is away for about 90 seconds. Data is kept.
              </Callout>
              <Callout tone="danger" title="The plan failed at step 4" actions={<Button size="sm">Show the plan</Button>}>
                The participant answered 503.
              </Callout>
              <Callout tone="unknown" title="Status unknown">
                Docker could not be reached. Nothing is shown as absent.
              </Callout>
              <Callout tone="busy" title="Restarting">
                Waiting for every node.
              </Callout>
              <Callout tone="ok" title="Plan applied">
                bank-c joined the network.
              </Callout>
              <Callout tone="attention" title="The spec is ahead of the network" />
              <Callout tone="neutral" title="Mock data">
                No daemon is connected.
              </Callout>
            </div>
          </Card>
          <div className={styles.column}>
            <Card title="Toasts">
              <div className={styles.row}>
                <Button onClick={() => toast.show({ title: "Copied", body: "http://127.0.0.1:20175", tone: "ok" })}>Success</Button>
                <Button onClick={() => toast.show({ title: "Plan made", body: "“Add validator bank-c” waits for your approval. Nothing has run." })}>
                  Info
                </Button>
                <Button onClick={() => toast.show({ title: "Plan cancelled", body: "It ran no further steps.", tone: "warn" })}>Warning</Button>
                <Button onClick={() => toast.show({ title: "The plan failed", body: "Step 4 did not finish.", tone: "danger" })}>Error, stays</Button>
              </div>
            </Card>
            <Card title="Meters" description="Memory against what Docker has. Striped: what a plan would add.">
              <div className={styles.form}>
                <div className={styles.meterRow}>
                  <span>4.7 GiB of 7.7 GiB</span>
                  <Meter label="Memory" value={4850} max={7834} valueText="4.7 GiB of 7.7 GiB" />
                </div>
                <div className={styles.meterRow}>
                  <span>6.8 GiB of 7.7 GiB after the plan</span>
                  <Meter label="Memory after a plan" value={4850} projected={7000} max={7834} valueText="6.8 GiB of 7.7 GiB" />
                </div>
              </div>
            </Card>
            <Card title="Loading and empty">
              <div className={styles.form}>
                <div className={styles.row}>
                  <Spinner label="Loading" />
                  <Skeleton circle width={32} />
                  <Skeleton width={140} />
                </div>
                <Skeleton lines={3} />
                <EmptyState
                  compact
                  icon="ledger"
                  title="No updates yet"
                  description="The collector reads new updates as they happen."
                  actions={<Button size="sm">Refresh</Button>}
                />
              </div>
            </Card>
            <Card title="Tooltip">
              <div className={styles.row}>
                <Tooltip content="Sends the plan to the daemon. Nothing runs before you approve it.">
                  <Button>Hover or focus me</Button>
                </Tooltip>
                <Tooltip content="Below the control." placement="bottom">
                  <IconButton icon="info" label="More about this" />
                </Tooltip>
              </div>
            </Card>
          </div>
        </div>
      </Section>

      <Section id="text" title="Text" lead="Markdown someone else wrote, such as a README, as a tree: HTML in it is never interpreted.">
        <div className={styles.two}>
          <Card title="Markdown" description="Headings, emphasis, links, lists, tables, code with a copy button, and callouts, at the app's body size.">
            <Markdown blocks={MARKDOWN_SAMPLE} idPrefix="kit-" />
          </Card>
        </div>
      </Section>

      <Section id="overlays" title="Overlays" lead="A dialog asks before anything disruptive or destructive, and says what it interrupts or loses.">
        <Card>
          <div className={styles.row}>
            <Button onClick={() => setDialog(true)}>Open a dialog</Button>
            <Button variant="warn" onClick={() => setConfirm("warn")}>
              Park bank-b
            </Button>
            <Button variant="danger" onClick={() => setConfirm("danger")}>
              Remove bank-b
            </Button>
          </div>
          <Dialog
            open={dialog}
            onClose={() => setDialog(false)}
            title="Add validators"
            description="A plan is made first. Nothing runs until you approve it."
            footer={
              <>
                <Button onClick={() => setDialog(false)}>Cancel</Button>
                <Button variant="primary" onClick={() => setDialog(false)}>
                  Make the plan
                </Button>
              </>
            }
          >
            <TextField label="Validator id" defaultValue="bank-d" hint="Lowercase letters, digits, and hyphens." />
            <CheckboxField label="Start it now" defaultChecked />
          </Dialog>
          <ConfirmDialog
            open={confirm !== null}
            title={confirm === "danger" ? "Remove bank-b?" : "Park bank-b?"}
            tone={confirm ?? "warn"}
            confirmLabel={confirm === "danger" ? "Remove and drop data" : "Park"}
            consequences={
              confirm === "danger"
                ? consequences(REMOVE_STEPS, { hosts: ["canton", "splice"], expectedSeconds: 95 })
                : ["Restarts canton and splice: every node is away for about 90 seconds.", "bank-b stops. Its databases are kept."]
            }
            onConfirm={() => setConfirm(null)}
            onCancel={() => setConfirm(null)}
          />
        </Card>
      </Section>

      <Section id="plans" title="Plans" lead="Every step with its class, what it interrupts or loses, and its state while it runs.">
        <div className={styles.two}>
          <Card>
            <PlanView
              title="Remove validator bank-b"
              steps={REMOVE_STEPS}
              restart={{ hosts: ["canton", "splice"], expectedSeconds: 95 }}
              memory={{ beforeMiB: 5120, afterMiB: 4300, limitMiB: 7834 }}
              meta="A plan that is running."
            />
          </Card>
          <Card>
            <PlanView
              title="Seed the network"
              steps={FAILED_STEPS}
              meta="Steps that failed or are uncertain say why."
              actions={
                <>
                  <Button>Mark done</Button>
                  <Button variant="primary" icon="refresh">
                    Run again
                  </Button>
                </>
              }
            />
          </Card>
          <Card>
            <PlanView title="Add bank-c" steps={LONG_STEPS} foldDone meta="A long plan with foldDone: finished steps fold into one line." />
          </Card>
        </div>
      </Section>

      <Section
        id="network"
        title="Network view"
        lead="Hubs in the middle, validators around them. Light nodes with a status ring, a shape, and a word. Scroll or pinch to zoom, drag to pan."
      >
        <Card title="Every status" flush>
          <div className={styles.canvas}>
            <NetworkView label="Every status on one network" nodes={NODES} edges={EDGES} selectedId="v-running" onSelect={() => {}} />
          </div>
        </Card>
      </Section>

      <Section
        id="workflows"
        title="Workflows"
        lead="A workflow as a board: a card per step in the color of the role that acts, outcomes as pills, and a run laid over it. The matrix says who acts in and sees each step."
      >
        <KitWorkflows />
      </Section>
    </div>
  );
}

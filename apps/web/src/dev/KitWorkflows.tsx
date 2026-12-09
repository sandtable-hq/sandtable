// The workflow pictures in the kit gallery: a delivery versus payment between a buyer, a seller, a
// venue, and two registries, drawn from fixtures, with three runs to lay over it. The Workflows
// screen builds the same pictures from a workflow spec and the network's transactions.

import { useState } from "react";
import {
  Badge,
  Callout,
  Card,
  Icon,
  Id,
  KeyValue,
  RoleBadge,
  roleSlots,
  SegmentedControl,
  WorkflowBoard,
  WorkflowMatrix,
  type KeyValueItem,
  type WorkflowBoardLink,
  type WorkflowBoardRole,
  type WorkflowBoardStep,
  type WorkflowCell,
  type WorkflowMatrixColumn,
  type WorkflowStepState,
} from "@sandtable/ui";
import styles from "./KitWorkflows.module.css";

type RoleId = "buyer" | "seller" | "venue" | "cash-registry" | "bond-registry";

const ROLES: { id: RoleId; label: string }[] = [
  { id: "buyer", label: "Buyer" },
  { id: "seller", label: "Seller" },
  { id: "venue", label: "Venue" },
  { id: "cash-registry", label: "Cash registry" },
  { id: "bond-registry", label: "Bond registry" },
];

interface Disclosed {
  contract: string;
  from: string;
}

interface SpecStep extends WorkflowBoardStep {
  summary: string;
  /** Who is expected to see it, by role. */
  visibleTo?: RoleId[];
  /** In full, for the details. */
  does?: { verb: "Creates" | "Exercises"; name: string; on?: string };
  disclosedFrom?: Disclosed[];
}

const ALLOCATION = "Splice.Api.Token.AllocationV1:Allocation";
const FACTORY = "Splice.Api.Token.AllocationInstructionV1:AllocationFactory";

/** The legs of the settlement, each its own sub-action with its own witnesses. */
const LEGS: { id: string; title: string; visibleTo: RoleId[] }[] = [
  { id: "usd-leg", title: "USD leg", visibleTo: ["buyer", "seller", "venue", "cash-registry"] },
  { id: "bond-leg", title: "Bond leg", visibleTo: ["buyer", "seller", "venue", "bond-registry"] },
];

const STEPS: SpecStep[] = [
  {
    id: "trade",
    title: "Trade agreed",
    kind: "create",
    actor: "venue",
    action: "Dex.Otc:Trade",
    summary: "The venue records the trade both sides agreed to. It asks each side to allocate its leg.",
    visibleTo: ["buyer", "seller", "venue"],
    seenBy: 3,
    does: { verb: "Creates", name: "Dex.Otc:Trade" },
  },
  {
    id: "buyer-locks",
    title: "Buyer locks USD",
    kind: "exercise",
    actor: "buyer",
    action: "AllocationFactory_Allocate",
    summary: "The buyer allocates USD to the payment leg. The cash registry locks the holdings until the venue settles or the allocation is released.",
    visibleTo: ["buyer", "venue", "cash-registry"],
    seenBy: 3,
    disclosed: 1,
    does: { verb: "Exercises", name: "AllocationFactory_Allocate", on: FACTORY },
    disclosedFrom: [{ contract: "AllocationFactory", from: "Cash registry" }],
  },
  {
    id: "seller-locks",
    title: "Seller locks bond",
    kind: "exercise",
    actor: "seller",
    action: "AllocationFactory_Allocate",
    summary: "The seller allocates the bond to the delivery leg. The bond registry locks it until the venue settles or the allocation is released.",
    visibleTo: ["seller", "venue", "bond-registry"],
    seenBy: 3,
    disclosed: 1,
    does: { verb: "Exercises", name: "AllocationFactory_Allocate", on: FACTORY },
    disclosedFrom: [{ contract: "AllocationFactory", from: "Bond registry" }],
  },
  {
    id: "settle",
    title: "Venue settles",
    kind: "exercise",
    actor: "venue",
    action: "Trade_Settle",
    summary: "The venue settles both legs in one transaction, so both transfers happen or neither does. Each registry sees only its own leg.",
    visibleTo: ["buyer", "seller", "venue"],
    seenBy: 3,
    legs: LEGS.map((leg) => ({ id: leg.id, title: leg.title, kind: "exercise", action: "Allocation_ExecuteTransfer", actor: "venue", seenBy: leg.visibleTo })),
    disclosed: 2,
    does: { verb: "Exercises", name: "Trade_Settle", on: "Dex.Otc:Trade" },
    disclosedFrom: [
      { contract: "Execute-transfer context", from: "Cash registry" },
      { contract: "Execute-transfer context", from: "Bond registry" },
    ],
  },
  {
    id: "settled",
    title: "Settled",
    kind: "outcome",
    ending: "success",
    summary: "Each side holds the other's asset. The trade and both allocations are archived.",
  },
  {
    id: "buyer-released",
    title: "USD released",
    kind: "outcome",
    summary: "The buyer's USD is unlocked again: the buyer withdrew it, or the buyer, seller, and venue cancelled the allocation together.",
  },
  {
    id: "seller-released",
    title: "Bond released",
    kind: "outcome",
    summary: "The seller's bond is unlocked again: the seller withdrew it, or the buyer, seller, and venue cancelled the allocation together.",
  },
];

const LINKS: WorkflowBoardLink[] = [
  { from: "trade", to: "buyer-locks" },
  { from: "trade", to: "seller-locks" },
  { from: "buyer-locks", to: "settle" },
  { from: "seller-locks", to: "settle" },
  { from: "settle", to: "settled" },
  { from: "buyer-locks", to: "buyer-released", alternative: true },
  { from: "seller-locks", to: "seller-released", alternative: true },
];

interface Run {
  label: string;
  parties: Record<RoleId, string>;
  states: Partial<Record<string, WorkflowStepState>>;
  notes?: Partial<Record<string, string>>;
  transactions: Partial<Record<string, string>>;
  /** Roles that saw a step the spec leaves out. */
  extraViewers?: Partial<Record<string, RoleId[]>>;
}

const MAIN_PATH = { trade: "done", "buyer-locks": "done", "seller-locks": "done", settle: "done", settled: "done" } as const;

const RUNS: Record<string, Run> = {
  "7f3a": {
    label: "trade-7f3a",
    parties: { buyer: "alice", seller: "bob", venue: "dex-operator", "cash-registry": "usd-admin", "bond-registry": "bond-admin" },
    states: MAIN_PATH,
    transactions: {
      trade: "1220b7c4e1f09a8d41c2",
      "buyer-locks": "1220e05d7a33b1c29a17",
      "seller-locks": "12205d2290c7e4f103be",
      settle: "1220c9f1a0b2d3e47f3a",
    },
  },
  c21e: {
    label: "trade-c21e",
    parties: { buyer: "carol", seller: "dave", venue: "dex-operator", "cash-registry": "usd-admin", "bond-registry": "bond-admin" },
    states: { trade: "done", "buyer-locks": "done", "seller-locks": "waiting" },
    notes: { "seller-locks": "dave" },
    transactions: { trade: "1220a1f7c0d3e9b25d20", "buyer-locks": "1220449be2c1a07dc21e" },
  },
  "9b04": {
    label: "trade-9b04",
    parties: { buyer: "alice", seller: "bob", venue: "dex-operator", "cash-registry": "usd-admin", "bond-registry": "bond-admin" },
    states: MAIN_PATH,
    transactions: {
      trade: "12203f9e0a1b2c3de810",
      "buyer-locks": "1220d2b7c3a1f0e49b04",
      "seller-locks": "122017c0e9d8a6b566a1",
      settle: "12208cd1e2f3a4b5b3f0",
    },
    extraViewers: { "buyer-locks": ["seller"] },
  },
};

type View = "design" | keyof typeof RUNS;

export function KitWorkflows() {
  const [view, setView] = useState<View>("design");
  const [selected, setSelected] = useState("buyer-locks");
  const run = view === "design" ? null : (RUNS[view] ?? null);
  const slots = roleSlots(ROLES.map((role) => role.id));

  const roles: WorkflowBoardRole[] = ROLES.map((role) => ({ ...role, party: run?.parties[role.id] ?? null }));
  const steps: WorkflowBoardStep[] = STEPS.map((step) => {
    if (!run) return step;
    const state = run.states[step.id] ?? "unreached";
    const extra = run.extraViewers?.[step.id]?.length ?? 0;
    return {
      ...step,
      state,
      note: run.notes?.[step.id] ? `${run.notes[step.id]}` : null,
      flag: extra > 0 ? `${extra} privacy difference${extra === 1 ? "" : "s"}` : null,
    };
  });
  const links = LINKS.map((link) => ({
    ...link,
    taken: run ? run.states[link.from] === "done" && ["done", "waiting"].includes(run.states[link.to] ?? "") : false,
  }));

  const columns: WorkflowMatrixColumn[] = [
    ...STEPS.filter((step) => step.kind !== "outcome" && step.id !== "settle").map((step) => ({ id: step.id, title: step.title })),
    { id: "settle", title: "Trade_Settle", group: "Venue settles" },
    ...LEGS.map((leg) => ({ id: leg.id, title: leg.title, group: "Venue settles" })),
  ];
  const visibleTo = (column: string): RoleId[] => STEPS.find((step) => step.id === column)?.visibleTo ?? LEGS.find((leg) => leg.id === column)?.visibleTo ?? [];
  const actorOf = (column: string) => STEPS.find((step) => step.id === column)?.actor ?? "venue";
  const cell = (role: string, column: string): WorkflowCell => {
    if (actorOf(column) === role) return "acts";
    const extra = run?.extraViewers?.[column] ?? [];
    return visibleTo(column).includes(role as RoleId) || extra.includes(role as RoleId) ? "sees" : "none";
  };
  const difference = (role: string, column: string) =>
    run?.extraViewers?.[column]?.includes(role as RoleId) ? `Saw it on run ${run.label}, and the spec says it does not` : null;

  const step = STEPS.find((item) => item.id === selected) ?? STEPS[0];
  const shown = steps.find((item) => item.id === step?.id);

  return (
    <div className={styles.stack}>
      <Card
        title="Delivery versus payment"
        description="A DEX settles a trade against two registries. Each step is one transaction, in the color of the role that acts."
        actions={
          <SegmentedControl<View>
            label="Run shown on the board"
            size="sm"
            value={view}
            onChange={setView}
            options={[
              { value: "design", label: "Design" },
              { value: "7f3a", label: "Settled" },
              { value: "c21e", label: "Waiting" },
              { value: "9b04", label: "Differs" },
            ]}
          />
        }
        flush
      >
        <div className={styles.roles}>
          {roles.map((role) => (
            <RoleBadge key={role.id} label={role.label} slot={slots.get(role.id)} party={role.party} />
          ))}
          {run ? (
            <span className={styles.runLabel}>
              <Icon name="workflow" size={14} /> Run <code>{run.label}</code>
            </span>
          ) : null}
        </div>
        <div className={styles.board}>
          <WorkflowBoard label="Delivery versus payment" roles={roles} steps={steps} links={links} selectedId={selected} onSelect={setSelected} />
        </div>
      </Card>

      <div className={styles.split}>
        {step ? (
          <Card
            title={step.title}
            description={step.summary}
            actions={
              step.kind === "outcome" ? (
                <Badge tone={step.ending === "success" ? "ok" : "neutral"} icon={step.ending === "success" ? "check-circle" : "flag"}>
                  outcome
                </Badge>
              ) : (
                <Badge tone="neutral" icon={step.kind === "create" ? "plus" : "bolt"}>
                  {step.kind === "create" ? "creates" : "exercises"}
                </Badge>
              )
            }
          >
            <KeyValue layout="columns" items={details(step, roles, slots)} />
            {run && shown?.state ? <RunFacts run={run} step={step} state={shown.state} /> : null}
          </Card>
        ) : null}
        <Card title="Who sees what" description="A row per role, a column per step and per leg of the settlement.">
          <WorkflowMatrix
            label="Who acts in and sees each step of the delivery versus payment"
            roles={roles}
            columns={columns}
            cell={cell}
            difference={difference}
            selectedColumn={selected === "settle" ? "settle" : selected}
            onSelectColumn={(column) => setSelected(column.endsWith("-leg") ? "settle" : column)}
          />
        </Card>
      </div>
    </div>
  );
}

function details(step: SpecStep, roles: WorkflowBoardRole[], slots: ReturnType<typeof roleSlots>): KeyValueItem[] {
  const role = (id: string) => {
    const found = roles.find((item) => item.id === id);
    return found ? <RoleBadge key={id} label={found.label} slot={slots.get(id)} party={found.party} /> : id;
  };
  const items: KeyValueItem[] = [];
  if (step.actor) items.push({ label: "Acts", value: role(step.actor) });
  if (step.does)
    items.push({
      label: step.does.verb,
      value: (
        <span className={styles.code}>
          <code>{step.does.name}</code>
          {step.does.on ? (
            <>
              {" on "}
              <code>{step.does.on}</code>
            </>
          ) : null}
        </span>
      ),
    });
  if (step.disclosedFrom)
    items.push({
      label: "Disclosed",
      value: (
        <ul className={styles.list}>
          {step.disclosedFrom.map((item, i) => (
            <li key={i}>
              <Icon name="contract-in" size={14} /> {item.contract}, from the {item.from}'s token standard API
            </li>
          ))}
        </ul>
      ),
    });
  if (step.legs?.length) items.push({ label: "Legs", value: `${step.legs.length} sub-actions, each seen by its own registry` });
  if (step.visibleTo) items.push({ label: "Expected to see it", value: <span className={styles.badges}>{step.visibleTo.map(role)}</span> });
  if (step.kind === "outcome")
    items.push({ label: "Reached by", value: step.ending === "success" ? "Venue settles" : "Allocation_Withdraw or Allocation_Cancel" });
  return items;
}

function RunFacts({ run, step, state }: { run: Run; step: SpecStep; state: WorkflowStepState }) {
  const transaction = run.transactions[step.id];
  const extra = run.extraViewers?.[step.id] ?? [];
  const word = { done: "Done", waiting: "Waiting", unreached: "Not reached", unknown: "Unknown" }[state];
  const tone = { done: "ok", waiting: "busy", unreached: "neutral", unknown: "unknown" } as const;
  return (
    <div className={styles.run}>
      <KeyValue
        layout="columns"
        items={[
          {
            label: `On ${run.label}`,
            value: (
              <Badge tone={tone[state]} icon={state === "done" ? "check" : state === "waiting" ? "clock" : undefined}>
                {word}
              </Badge>
            ),
          },
          ...(transaction ? [{ label: "Transaction", value: <Id value={transaction} head={8} tail={4} what="the update id" /> }] : []),
          ...(state === "waiting"
            ? [{ label: "Waiting for", value: `${run.notes?.[step.id] ?? "a party"} to allocate. The trade asks for it before 15:00.` }]
            : []),
        ]}
      />
      {extra.length > 0 ? (
        <Callout tone="danger" title="The seller saw this step">
          bob's participant holds events of this transaction, but the spec leaves the seller out. Either the spec or the registry's template is wrong.
        </Callout>
      ) : null}
    </div>
  );
}

import { useId, useMemo, useState, type FocusEvent, type KeyboardEvent } from "react";
import { Button, IconButton } from "./Button.tsx";
import { cx } from "./cx.ts";
import { layoutFlow, type FlowArrow, type FlowEdge, type PlacedFlowNode } from "./flow-layout.ts";
import { truncateMiddle } from "./format.ts";
import { iconParts, type IconName } from "./icons.ts";
import { roleSlots, roleStyle, type RoleSlot } from "./roles.ts";
import { LEG_ROW, legAction, legSentence, stepCardLayout, stepFacts, type StepCardLayout, type StepFact } from "./step-card.ts";
import { useViewport } from "./use-viewport.tsx";
import { ZOOM_STEP, type ViewBox } from "./view-box.ts";
import { VisuallyHidden } from "./VisuallyHidden.tsx";
import styles from "./WorkflowBoard.module.css";
import tones from "./tones.module.css";

export interface WorkflowBoardRole {
  /** What steps name as their actor. Roles take their colors in this order. */
  id: string;
  label: string;
  /** The party a run bound the role to, written after its name. */
  party?: string | null | undefined;
}

/** A step creates a contract or exercises a choice; an outcome is where a run ends. */
export type WorkflowStepKind = "create" | "exercise" | "outcome";

/** Where a run stands at a step. Without a run, steps have no state. */
export type WorkflowStepState = "done" | "waiting" | "unreached" | "unknown";

/** A sub-action of a step's transaction, such as one leg of a settlement, with its own witnesses. */
export interface WorkflowBoardLeg {
  id: string;
  /** Short: about 24 characters fit. */
  title: string;
  kind: "create" | "exercise";
  /** The choice it exercises, or the template it creates, as for a step. */
  action?: string | null | undefined;
  /** The role that acts, by id. The card names it when it is not the step's. */
  actor?: string | null | undefined;
  /** The roles expected to see it, by id. */
  seenBy: readonly string[];
}

export interface WorkflowBoardStep {
  /** Unique in the workflow, and what `onSelect` reports. */
  id: string;
  /** Short: about 24 characters fit. The whole title is in the tooltip. */
  title: string;
  kind: WorkflowStepKind;
  /** The role that acts, by id. */
  actor?: string | null | undefined;
  /** What it does, such as `AllocationFactory_Allocate`, in monospace under the title. */
  action?: string | null | undefined;
  /** How many roles are expected to see it. */
  seenBy?: number | null | undefined;
  /** How many contracts come in disclosed by another app. */
  disclosed?: number | null | undefined;
  /**
   * The sub-actions the step's transaction holds, such as the two legs of a settlement. The card
   * counts them, and opens on them with the button on its bottom edge.
   */
  legs?: readonly WorkflowBoardLeg[] | null | undefined;
  /** How many conditions a transaction must meet to be this step, beyond its action. */
  conditions?: number | null | undefined;
  /** For an outcome: `success` is drawn in the ok tone, anything else in the neutral one. */
  ending?: "success" | "other" | undefined;
  state?: WorkflowStepState | null | undefined;
  /** A short line under the state, such as "waiting for bob". */
  note?: string | null | undefined;
  /** Where a run differs from the spec here, such as "1 privacy difference". Drawn in the danger tone. */
  flag?: string | null | undefined;
}

export interface WorkflowBoardLink {
  from: string;
  to: string;
  /** A way out of the main path, such as cancelling: drawn dashed. */
  alternative?: boolean | undefined;
  /** Taken by the run shown: drawn in the ok tone. */
  taken?: boolean | undefined;
}

export interface WorkflowBoardProps {
  /** Names the picture for assistive technology. */
  label: string;
  roles: readonly WorkflowBoardRole[];
  steps: readonly WorkflowBoardStep[];
  links: readonly WorkflowBoardLink[];
  selectedId?: string | null | undefined;
  onSelect?: ((id: string) => void) | undefined;
}

const OUTCOME_HEIGHT = 52;
/** An outcome's pill fits its title: the icon, the words, and room at both ends. */
const outcomeWidth = (title: string) => Math.min(260, Math.max(150, 62 + Math.min(title.length, 24) * 8.2));
/** A board is never flatter than this, so a long chain keeps readable text when it is fitted. */
const MIN_ASPECT = 0.34;

const STATE: Record<Exclude<WorkflowStepState, "unreached">, { tone: "ok" | "busy" | "unknown"; icon: IconName | null; word: string }> = {
  done: { tone: "ok", icon: "check", word: "done" },
  waiting: { tone: "busy", icon: "clock", word: "waiting" },
  unknown: { tone: "unknown", icon: null, word: "unknown" },
};

/**
 * A workflow as a board: each step a card, in the color of the role that acts, with what it does,
 * who is expected to see it, and what comes in disclosed; outcomes as pills; links from left to
 * right, dashed for the ways out of the main path. A run, when given, marks each step done,
 * waiting, not reached, or unknown, colors the path it took, and flags where it differs from the
 * spec. It pans and zooms like the network view.
 */
export function WorkflowBoard({ label, roles, steps, links, selectedId, onSelect }: WorkflowBoardProps) {
  // The steps whose cards are open on their legs. Opening one makes its card taller and wider, and the board is laid out again.
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const withLegs = steps.filter((step) => step.kind !== "outcome" && (step.legs?.length ?? 0) > 0).map((step) => step.id);
  const allOpen = withLegs.length > 0 && withLegs.every((id) => open.has(id));
  const toggle = (id: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const cardOf = (step: WorkflowBoardStep) => stepCardLayout(open.has(step.id) ? (step.legs?.length ?? 0) : 0);
  const layout = useMemo(
    () =>
      layoutFlow(
        steps.map((step) => {
          if (step.kind === "outcome") return { id: step.id, width: outcomeWidth(step.title), height: OUTCOME_HEIGHT };
          const card = stepCardLayout(open.has(step.id) ? (step.legs?.length ?? 0) : 0);
          return { id: step.id, width: card.width, height: card.height };
        }),
        links,
        { start: true, gapX: 80, gapY: 40 },
      ),
    [steps, links, open],
  );
  const slots = useMemo(() => roleSlots(roles.map((role) => role.id)), [roles]);
  const box = atLeastAspect(layout.box, MIN_ASPECT);
  const viewport = useViewport(box);
  const { fit, shown } = viewport;
  const hintId = `st-board-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}-hint`;
  const shadowId = `${hintId}-shadow`;
  const running = steps.some((step) => step.state);
  const linkOf = (edge: FlowEdge) => links.find((link) => link.from === edge.from && link.to === edge.to);

  return (
    <figure className={styles.figure} onKeyDown={viewport.onKeyDown}>
      <svg
        ref={viewport.svgRef}
        className={cx(styles.svg, viewport.dragging && styles.dragging)}
        style={{ aspectRatio: `${fit.width} / ${fit.height}` }}
        viewBox={`${shown.x} ${shown.y} ${shown.width} ${shown.height}`}
        role="group"
        aria-label={label}
        aria-describedby={hintId}
        tabIndex={0}
        onPointerDown={viewport.onPointerDown}
        onPointerMove={viewport.onPointerMove}
        onPointerUp={viewport.onPointerEnd}
        onPointerCancel={viewport.onPointerEnd}
        onClickCapture={viewport.onClickCapture}
      >
        <defs>
          <filter id={shadowId} x="-20%" y="-20%" width="140%" height="150%" colorInterpolationFilters="sRGB">
            <feDropShadow className={styles.shadow} dx="0" dy="2" stdDeviation="4" />
          </filter>
        </defs>
        <g aria-hidden="true">
          {layout.start ? (
            <g className={styles.start}>
              {layout.start.edges.map((edge) => (
                <Link key={`start->${edge.to}`} edge={edge} className={cx(running && styles.taken)} />
              ))}
              <circle className={styles.startDot} cx={layout.start.at.x} cy={layout.start.at.y} r={7} />
              <text className={styles.startLabel} x={layout.start.at.x} y={layout.start.at.y - 16}>
                Start
              </text>
            </g>
          ) : null}
          {layout.edges.map((edge) => {
            const link = linkOf(edge);
            return (
              <Link
                key={`${edge.from}->${edge.to}`}
                edge={edge}
                className={cx(link?.alternative && styles.alternative, link?.taken && styles.taken, running && !link?.taken && styles.dim)}
              />
            );
          })}
        </g>
        {steps.map((step) => {
          const at = layout.nodes.get(step.id);
          if (!at) return null;
          const actor = roles.find((role) => role.id === step.actor) ?? null;
          return (
            <Step
              key={step.id}
              step={step}
              at={at}
              card={cardOf(step)}
              actor={actor}
              roles={roles}
              slots={slots}
              selected={step.id === selectedId}
              onSelect={onSelect}
              onToggle={() => toggle(step.id)}
              onFocus={(event) => viewport.revealBox(at, event.currentTarget)}
              shadow={`url(#${shadowId})`}
            />
          );
        })}
      </svg>
      <VisuallyHidden id={hintId}>
        Scroll with Control or pinch to zoom, and drag to pan. With the board or a step focused, plus and minus zoom, the arrow keys pan, and 0 fits the whole
        workflow. A step with legs has a button after it, its legs count, that shows them on its card.
      </VisuallyHidden>
      {withLegs.length > 0 ? (
        <div className={styles.legsControl}>
          <Button
            size="sm"
            variant="secondary"
            icon="workflow"
            aria-pressed={allOpen}
            title="Each leg is a sub-action of its step's transaction, with what it does and the roles expected to see it"
            onClick={() => setOpen(allOpen ? new Set() : new Set(withLegs))}
          >
            {allOpen ? "Hide legs" : "Show all legs"}
          </Button>
        </div>
      ) : null}
      <div className={styles.controls} role="group" aria-label="Zoom">
        <IconButton icon="plus" label="Zoom in" title="Zoom in (+)" size="sm" onClick={() => viewport.zoomBy(ZOOM_STEP)} />
        <IconButton icon="minus" label="Zoom out" title="Zoom out (−)" size="sm" onClick={() => viewport.zoomBy(1 / ZOOM_STEP)} />
        <IconButton icon="fit" label="Fit the workflow" title="Fit the workflow (0)" size="sm" onClick={viewport.fitAll} />
      </div>
    </figure>
  );
}

/** Grows the box's height, around its middle, so it is at least `aspect` times as tall as it is wide. */
function atLeastAspect(box: ViewBox, aspect: number): ViewBox {
  const height = Math.max(box.height, box.width * aspect);
  return { x: box.x, y: box.y - (height - box.height) / 2, width: box.width, height };
}

function Link({ edge, className }: { edge: FlowEdge; className?: string | undefined }) {
  return (
    <g className={cx(styles.link, edge.back && styles.back, className)}>
      <path className={styles.edge} d={edge.path} />
      <path className={styles.arrow} d={arrowPath(edge.arrow)} />
    </g>
  );
}

function arrowPath({ x, y, direction }: FlowArrow): string {
  return direction === "right" ? `M${x} ${y}L${x - 8} ${y - 4.5}L${x - 8} ${y + 4.5}Z` : `M${x} ${y}L${x - 4.5} ${y + 8}L${x + 4.5} ${y + 8}Z`;
}

/** A kit icon inside the board, `size` pixels wide with its top left at x, y. */
function SvgIcon({ name, x, y, size = 16, className }: { name: IconName; x: number; y: number; size?: number; className?: string | undefined }) {
  return (
    <g className={cx(styles.icon, className)} transform={`translate(${x} ${y}) scale(${size / 16})`}>
      {iconParts(name).map((part, i) => (part.fill ? <path key={i} d={part.d} className={styles.iconFill} /> : <path key={i} d={part.d} />))}
    </g>
  );
}

interface StepProps {
  step: WorkflowBoardStep;
  at: PlacedFlowNode;
  /** The card's size and lines, closed or open on its legs. */
  card: StepCardLayout;
  actor: WorkflowBoardRole | null;
  roles: readonly WorkflowBoardRole[];
  slots: ReadonlyMap<string, RoleSlot | null>;
  selected: boolean;
  onSelect: ((id: string) => void) | undefined;
  onToggle: () => void;
  onFocus: (event: FocusEvent<SVGGElement>) => void;
  shadow: string;
}

/** The counts a card shows, with its legs counted. */
const countsOf = (step: WorkflowBoardStep) => ({ conditions: step.conditions, legs: step.legs?.length, disclosed: step.disclosed, seenBy: step.seenBy });

function Step({ step, at, card, actor, roles, slots, selected, onSelect, onToggle, onFocus, shadow }: StepProps) {
  const state = step.state && step.state !== "unreached" ? STATE[step.state] : null;
  const labelOf = (id: string) => roles.find((role) => role.id === id)?.label ?? id;
  const legs = step.kind === "outcome" ? [] : (step.legs ?? []);
  const open = card.legsTop !== null;
  const accessibleName = [
    step.title,
    step.kind === "outcome" ? "outcome" : step.kind === "create" ? "creates a contract" : "exercises a choice",
    actor ? `by ${actor.label}${actor.party ? ` (${actor.party})` : ""}` : null,
    step.action,
    // The counts are drawn hidden from assistive technology, so the name says them, left to right.
    ...stepFacts(countsOf(step))
      .reverse()
      .map((fact) => fact.label),
    open
      ? `legs: ${legs.map((leg) => legSentence(leg, labelOf(leg.actor ?? step.actor ?? ""), actor?.label ?? null, leg.seenBy.map(labelOf))).join(" ")}`
      : null,
    step.state === "unreached" ? "not reached" : state?.word,
    step.note,
    step.flag,
  ]
    .filter(Boolean)
    .join(", ");
  const select = onSelect ? () => onSelect(step.id) : undefined;
  const onKeyDown = (event: KeyboardEvent<SVGGElement>) => {
    if (!select) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      select();
    }
  };
  const { width: w, height: h } = at;
  const radius = step.kind === "outcome" ? h / 2 : 14;
  const does = step.kind === "outcome" ? null : legAction(step.kind, null).verb;
  // The legs count is the card's own button: it opens the card on its legs.
  const legsFact = legs.length > 0 ? placeFacts(step, w - 16).find((fact) => fact.icon === "workflow") : undefined;

  return (
    <g transform={`translate(${at.x} ${at.y})`}>
      <g
        className={cx(
          styles.step,
          step.kind === "outcome" && styles.outcome,
          step.kind === "outcome" && tones[step.ending === "success" ? "ok" : "neutral"],
          step.state === "waiting" && styles.waiting,
          step.state === "unknown" && styles.unknownState,
          step.state === "unreached" && styles.unreached,
          selected && styles.selected,
        )}
        style={roleStyle(actor ? slots.get(actor.id) : null)}
        role={onSelect ? "button" : "img"}
        tabIndex={onSelect ? 0 : undefined}
        aria-pressed={onSelect ? selected : undefined}
        aria-label={accessibleName}
        onClick={select}
        onKeyDown={onKeyDown}
        onFocus={onSelect ? onFocus : undefined}
      >
        <title>{accessibleName}</title>
        <rect className={styles.selection} x={-6} y={-6} width={w + 12} height={h + 12} rx={radius + 6} />
        <rect className={styles.focus} x={-9} y={-9} width={w + 18} height={h + 18} rx={radius + 9} />
        <rect className={styles.card} width={w} height={h} rx={radius} filter={shadow} />
        {step.kind === "outcome" ? (
          <g aria-hidden="true">
            <SvgIcon name={step.ending === "success" ? "check-circle" : "flag"} x={18} y={h / 2 - 9} size={18} className={styles.outcomeIcon} />
            <text className={styles.outcomeTitle} x={44} y={h / 2}>
              {truncateMiddle(step.title, 24, 0)}
            </text>
          </g>
        ) : (
          <g aria-hidden="true">
            <path className={styles.bar} d={`M${radius} 0H5a5 5 0 0 0-5 5v${h - 10}a5 5 0 0 0 5 5H${radius}`} />
            <rect className={styles.kindBack} x={18} y={16} width={26} height={26} rx={7} />
            <SvgIcon name={step.kind === "create" ? "plus" : "bolt"} x={23} y={21} className={styles.kindIcon} />
            <text className={styles.title} x={56} y={29}>
              {truncateMiddle(step.title, 24, 0)}
            </text>
            {step.action ? (
              <text className={styles.action} x={18} y={62}>
                {/* An open card says what the step does in words, like each of its legs under it. */}
                {open ? <tspan className={styles.verb}>{`${does} `}</tspan> : null}
                {truncateMiddle(step.action, 30, 0)}
              </text>
            ) : null}
            {open && card.legsTop !== null ? (
              <LegRows legs={legs} stepActor={step.actor ?? null} top={card.legsTop} width={w} labelOf={labelOf} slots={slots} />
            ) : null}
            <line className={styles.rule} x1={18} x2={w - 16} y1={card.rule} y2={card.rule} />
            {actor ? <ActorLine actor={actor} y={card.footer} room={w - 16 - factsWidth(step) - 12 - 32} /> : null}
            <Facts step={step} right={w - 16} y={card.footer} />
          </g>
        )}
        {state ? <StatePill state={state} note={step.note} right={w - 14} /> : null}
        {step.flag ? <FlagPill text={step.flag} x={18} y={0} /> : null}
      </g>
      {legsFact ? <LegsToggle fact={legsFact} open={open} title={step.title} y={card.footer} onToggle={onToggle} onFocus={onFocus} /> : null}
    </g>
  );
}

/**
 * The legs of an open card, as a tree under the step's own action: each leg's title, what it does,
 * who acts when that is not the step's actor, and a dot for each role expected to see it. Each row
 * says all of it in its tooltip.
 */
function LegRows({
  legs,
  stepActor,
  top,
  width,
  labelOf,
  slots,
}: {
  legs: readonly WorkflowBoardLeg[];
  stepActor: string | null;
  top: number;
  width: number;
  labelOf: (id: string) => string;
  slots: ReadonlyMap<string, RoleSlot | null>;
}) {
  const right = width - 16;
  const lineOf = (index: number) => top + index * LEG_ROW + 10;
  const tree = `M${TREE_X} ${top - 8}V${lineOf(legs.length - 1)}${legs.map((_leg, index) => `M${TREE_X} ${lineOf(index)}H${TREE_X + 8}`).join("")}`;
  return (
    <g className={styles.legs}>
      <path className={styles.tree} d={tree} />
      {legs.map((leg, index) => {
        const y = lineOf(index);
        const actor = leg.actor ?? stepActor;
        const other = actor !== null && actor !== stepActor ? actor : null;
        const { verb, name } = legAction(leg.kind, leg.action);
        // Who sees it, from the right edge: a dot per role, then the eye.
        const dotsLeft = right - leg.seenBy.length * SEEN_DOT + 2;
        const eyeX = dotsLeft - 4 - 12;
        const titleChars = Math.floor((eyeX - 8 - LEG_TEXT_X) / CHAR.legTitle);
        // What it does, then "as" the role it acts as when that is not the step's: the name is cut to the room left.
        const otherLabel = other === null ? "" : labelOf(other);
        const asWidth = other === null ? 0 : " as ".length * CHAR.legSans + AS_DOT + otherLabel.length * CHAR.legActor;
        const nameRoom = right - LEG_TEXT_X - (verb.length + 1) * CHAR.legSans - asWidth;
        return (
          <g key={leg.id} className={styles.leg}>
            <title>{legSentence(leg, actor === null ? null : labelOf(actor), stepActor === null ? null : labelOf(stepActor), leg.seenBy.map(labelOf))}</title>
            <rect className={styles.factHit} x={TREE_X + 4} y={y - 12} width={right - TREE_X - 4} height={LEG_ROW - 4} rx={6} />
            <g style={roleStyle(actor === null ? null : slots.get(actor))}>
              <SvgIcon name={leg.kind === "create" ? "plus" : "bolt"} x={LEG_TEXT_X - 17} y={y - 6} size={12} className={styles.legIcon} />
            </g>
            <text className={styles.legTitle} x={LEG_TEXT_X} y={y}>
              {truncateMiddle(leg.title, titleChars, 0)}
            </text>
            <SvgIcon name="eye" x={eyeX} y={y - 6} size={12} className={styles.legSeen} />
            {leg.seenBy.map((role, n) => (
              <circle key={role} className={styles.roleDot} style={roleStyle(slots.get(role))} cx={dotsLeft + n * SEEN_DOT + 1.5} cy={y} r={3.5} />
            ))}
            <text className={styles.legDoes} x={LEG_TEXT_X} y={y + 17}>
              <tspan className={styles.verb}>{`${verb} `}</tspan>
              <tspan className={styles.legName}>{truncateMiddle(name, Math.max(6, Math.floor(nameRoom / CHAR.legMono)), 0)}</tspan>
              {other !== null ? (
                <>
                  <tspan className={styles.verb}>{" as "}</tspan>
                  {/* The role's color, then its name, as everywhere a role is named. */}
                  <tspan className={styles.asDot} style={roleStyle(slots.get(other))}>
                    {"● "}
                  </tspan>
                  <tspan className={styles.legActor}>{otherLabel}</tspan>
                </>
              ) : null}
            </text>
          </g>
        );
      })}
    </g>
  );
}

/**
 * The legs count at the bottom right of a card with legs, with a chevron: a button that opens the
 * card on its legs, or closes it. It sits over the card, outside the card's own button, so choosing
 * it does not select the step.
 */
function LegsToggle({
  fact,
  open,
  title,
  y,
  onToggle,
  onFocus,
}: {
  fact: PlacedFact;
  open: boolean;
  title: string;
  y: number;
  onToggle: () => void;
  onFocus: (event: FocusEvent<SVGGElement>) => void;
}) {
  const onKeyDown = (event: KeyboardEvent<SVGGElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onToggle();
    }
  };
  return (
    <g
      className={styles.legsToggle}
      role="button"
      tabIndex={0}
      aria-expanded={open}
      aria-label={`${open ? "Hide" : "Show"} the ${fact.count} leg${fact.count === 1 ? "" : "s"} of ${title}`}
      onClick={onToggle}
      onKeyDown={onKeyDown}
      onFocus={onFocus}
    >
      <title>{`${fact.label}: ${open ? "hide them" : "show them on the card"}`}</title>
      <rect className={styles.toggleBack} x={fact.x - 5} y={y - 11} width={fact.width + 9} height={22} rx={6} />
      <SvgIcon name={fact.icon} x={fact.x} y={y - 7} size={14} />
      <text className={styles.fact} x={fact.x + 18} y={y}>
        {fact.count}
      </text>
      <SvgIcon name={open ? "chevron-up" : "chevron-down"} x={fact.x + fact.width - 11} y={y - 5.5} size={11} />
    </g>
  );
}

/** Where a leg's tree runs, and where its words start. */
const TREE_X = 30;
const LEG_TEXT_X = 60;
/** The space each role's dot takes in a leg's row, and the dot before the role a leg acts as. */
const SEEN_DOT = 9;
const AS_DOT = 10;

/** Rough widths of the board's small text, for cutting it to fit without measuring it. */
// A leg's words were measured in the browser at 5.6 (sans), 5.7 (the actor), 6.5 (its title), and 6.9 (mono) per character.
const CHAR = { label: 6.6, mono: 7.3, legSans: 5.9, legActor: 6, legTitle: 6.8, legMono: 6.9 };

/** The role that acts and the party that plays it, cut to the room left of the counts. */
function ActorLine({ actor, y, room }: { actor: WorkflowBoardRole; y: number; room: number }) {
  const labelChars = Math.max(4, Math.floor(room / CHAR.label));
  const label = truncateMiddle(actor.label, labelChars, 0);
  const left = room - label.length * CHAR.label - 6;
  const partyChars = Math.floor(left / CHAR.mono);
  const party = actor.party && partyChars >= 3 ? truncateMiddle(actor.party, partyChars - 1, 0) : null;
  return (
    <g>
      <circle className={styles.roleDot} cx={22} cy={y} r={4} />
      <text className={styles.roleName} x={32} y={y}>
        {label}
        {party ? <tspan className={styles.party}>{` ${party}`}</tspan> : null}
      </text>
    </g>
  );
}

const factWidth = (count: number) => 14 + 4 + String(count).length * 7;
/** Room after the legs count for its chevron. */
const CHEVRON = 14;

interface PlacedFact extends StepFact {
  /** Its left edge, and the width it takes. */
  x: number;
  width: number;
}

/** Where each count sits, leftwards from `right`. The legs count is rightmost, with room for its chevron. */
function placeFacts(step: WorkflowBoardStep, right: number): PlacedFact[] {
  let x = right;
  return stepFacts(countsOf(step)).map((fact) => {
    const width = factWidth(fact.count) + (fact.icon === "workflow" ? CHEVRON : 0);
    x -= width;
    const placed = { ...fact, x, width };
    x -= 10;
    return placed;
  });
}

function factsWidth(step: WorkflowBoardStep): number {
  return Math.max(0, ...placeFacts(step, 0).map((fact) => -fact.x));
}

/**
 * The counts at the bottom right of a step: who is expected to see it, what comes in disclosed, and
 * the conditions it must meet. Each says what it counts in a tooltip, over the icon and the number
 * both. The legs count is drawn by LegsToggle, which is a button.
 */
function Facts({ step, right, y }: { step: WorkflowBoardStep; right: number; y: number }) {
  return (
    <g className={styles.facts}>
      {placeFacts(step, right)
        .filter((fact) => fact.icon !== "workflow")
        .map(({ icon, count, label, x, width }) => (
          <g key={icon}>
            <title>{label}</title>
            <rect className={styles.factHit} x={x - 3} y={y - 10} width={width + 2} height={20} />
            <SvgIcon name={icon} x={x} y={y - 7} size={14} />
            <text className={styles.fact} x={x + 18} y={y}>
              {count}
            </text>
          </g>
        ))}
    </g>
  );
}

/** The run's state on a step, as a pill on its top edge: an icon in the state's tone, and a word. */
function StatePill({ state, note, right }: { state: (typeof STATE)[keyof typeof STATE]; note: string | null | undefined; right: number }) {
  const text = note ? `${state.word}: ${note}` : state.word;
  const width = (state.icon ? 30 : 14) + text.length * 6.3;
  const x = right - width;
  return (
    <g className={cx(styles.pill, tones[state.tone])} aria-hidden="true">
      <rect x={x} y={-11} width={width} height={22} rx={11} />
      {state.icon ? <SvgIcon name={state.icon} x={x + 8} y={-6} size={12} className={styles.pillIcon} /> : null}
      <text x={x + (state.icon ? 24 : 8)} y={0}>
        {text}
      </text>
    </g>
  );
}

/** A difference from the spec, as a danger pill on the bottom edge. */
function FlagPill({ text, x, y }: { text: string; x: number; y: number }) {
  const width = 30 + text.length * 6.3;
  return (
    <g className={cx(styles.pill, styles.flag, tones.danger)} aria-hidden="true">
      <rect x={x} y={y - 11} width={width} height={22} rx={11} />
      <SvgIcon name="alert" x={x + 8} y={y - 6} size={12} className={styles.pillIcon} />
      <text x={x + 24} y={y}>
        {text}
      </text>
    </g>
  );
}

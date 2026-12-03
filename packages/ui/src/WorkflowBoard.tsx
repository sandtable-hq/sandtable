import { useId, useMemo, type FocusEvent, type KeyboardEvent } from "react";
import { IconButton } from "./Button.tsx";
import { cx } from "./cx.ts";
import { layoutFlow, type FlowArrow, type FlowEdge, type PlacedFlowNode } from "./flow-layout.ts";
import { truncateMiddle } from "./format.ts";
import { iconParts, type IconName } from "./icons.ts";
import { roleSlots, roleStyle } from "./roles.ts";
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
  /** How many sub-actions the step's transaction holds, such as the two legs of a settlement. */
  legs?: number | null | undefined;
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

// Room for a title of 24 characters, the most a workflow spec allows.
const STEP = { width: 264, height: 108 };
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
  const layout = useMemo(
    () =>
      layoutFlow(
        steps.map((step) => ({ id: step.id, ...(step.kind === "outcome" ? { width: outcomeWidth(step.title), height: OUTCOME_HEIGHT } : STEP) })),
        links,
        { start: true, gapX: 80, gapY: 40 },
      ),
    [steps, links],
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
              actor={actor}
              roleStyle={roleStyle(actor ? slots.get(actor.id) : null)}
              selected={step.id === selectedId}
              onSelect={onSelect}
              onFocus={(event) => viewport.revealBox(at, event.currentTarget)}
              shadow={`url(#${shadowId})`}
            />
          );
        })}
      </svg>
      <VisuallyHidden id={hintId}>
        Scroll with Control or pinch to zoom, and drag to pan. With the board or a step focused, plus and minus zoom, the arrow keys pan, and 0 fits the whole
        workflow.
      </VisuallyHidden>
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
  actor: WorkflowBoardRole | null;
  roleStyle: ReturnType<typeof roleStyle>;
  selected: boolean;
  onSelect: ((id: string) => void) | undefined;
  onFocus: (event: FocusEvent<SVGGElement>) => void;
  shadow: string;
}

function Step({ step, at, actor, roleStyle: role, selected, onSelect, onFocus, shadow }: StepProps) {
  const state = step.state && step.state !== "unreached" ? STATE[step.state] : null;
  const accessibleName = [
    step.title,
    step.kind === "outcome" ? "outcome" : step.kind === "create" ? "creates a contract" : "exercises a choice",
    actor ? `by ${actor.label}${actor.party ? ` (${actor.party})` : ""}` : null,
    step.action,
    step.conditions ? `${step.conditions} condition${step.conditions === 1 ? "" : "s"}` : null,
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

  return (
    <g
      transform={`translate(${at.x} ${at.y})`}
      className={cx(
        styles.step,
        step.kind === "outcome" && styles.outcome,
        step.kind === "outcome" && tones[step.ending === "success" ? "ok" : "neutral"],
        step.state === "waiting" && styles.waiting,
        step.state === "unknown" && styles.unknownState,
        step.state === "unreached" && styles.unreached,
        selected && styles.selected,
      )}
      style={role}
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
              {truncateMiddle(step.action, 30, 0)}
            </text>
          ) : null}
          <line className={styles.rule} x1={18} x2={w - 16} y1={76} y2={76} />
          {actor ? <ActorLine actor={actor} y={92} room={w - 16 - factsWidth(step) - 12 - 32} /> : null}
          <Facts step={step} right={w - 16} y={92} />
        </g>
      )}
      {state ? <StatePill state={state} note={step.note} right={w - 14} /> : null}
      {step.flag ? <FlagPill text={step.flag} x={18} y={0} /> : null}
    </g>
  );
}

/** Rough widths of the board's small text, for cutting it to fit without measuring it. */
const CHAR = { label: 6.6, mono: 7.3 };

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

function factList(step: WorkflowBoardStep): Array<{ icon: IconName; count: number }> {
  const facts: Array<{ icon: IconName; count: number }> = [];
  if (step.conditions) facts.push({ icon: "filter", count: step.conditions });
  if (step.legs) facts.push({ icon: "workflow", count: step.legs });
  if (step.disclosed) facts.push({ icon: "contract-in", count: step.disclosed });
  if (step.seenBy) facts.push({ icon: "eye", count: step.seenBy });
  return facts;
}

const factWidth = (count: number) => 14 + 4 + String(count).length * 7;

function factsWidth(step: WorkflowBoardStep): number {
  const facts = factList(step);
  return facts.reduce((sum, fact) => sum + factWidth(fact.count), 0) + 10 * Math.max(0, facts.length - 1);
}

/** The counts at the bottom right of a step: who is expected to see it, what comes in disclosed, and its legs. */
function Facts({ step, right, y }: { step: WorkflowBoardStep; right: number; y: number }) {
  const facts = factList(step);
  let x = right;
  return (
    <g className={styles.facts}>
      {facts.map(({ icon, count }) => {
        const text = String(count);
        x -= factWidth(count);
        const at = x;
        x -= 10;
        return (
          <g key={icon}>
            <SvgIcon name={icon} x={at} y={y - 7} size={14} />
            <text className={styles.fact} x={at + 18} y={y}>
              {text}
            </text>
          </g>
        );
      })}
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

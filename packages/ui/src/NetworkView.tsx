import { type FocusEvent, type KeyboardEvent, useId } from "react";
import type { ObservedStatus, UnitActivity } from "@sandtable/model";
import { GlyphPaths } from "./Badge.tsx";
import { IconButton } from "./Button.tsx";
import { cx } from "./cx.ts";
import { groupShape, orderForGroups, unionBox, type GroupShape } from "./network-groups.ts";
import { initials, layoutNetwork, trimSegment, type NodeKind, type PlacedNode } from "./network-layout.ts";
import { presentActivity, presentStatus } from "./status.ts";
import { useViewport } from "./use-viewport.tsx";
import { ZOOM_STEP } from "./view-box.ts";
import { VisuallyHidden } from "./VisuallyHidden.tsx";
import styles from "./NetworkView.module.css";
import tones from "./tones.module.css";

export interface NetworkViewNode {
  /** Unique in the picture, and what `onSelect` reports. */
  id: string;
  /** The name drawn under the node. Defaults to `id`. Two nodes may share a label, such as a departed instance and the unit that replaced it. */
  label?: string | undefined;
  kind: NodeKind;
  status: ObservedStatus;
  /** A short word after the status, such as "parked". */
  detail?: string | null | undefined;
  /** Not created yet: shown as a ghost because a pending plan adds it. */
  pending?: boolean | undefined;
  /** What is happening to the node right now, such as "restarting". Shown next to its status, which it keeps. */
  activity?: UnitActivity | null | undefined;
  /** Drawn faded, and said to be so: outside what a filter, such as the app filter, keeps. */
  muted?: boolean | undefined;
}

export type NetworkEdgeState = "up" | "down" | "pending" | "unknown";

export interface NetworkViewEdge {
  from: string;
  to: string;
  state: NetworkEdgeState;
}

/** A named group of validators, such as an app and the validators that run it. */
export interface NetworkViewGroup {
  /** Unique among the groups, and what `onSelectGroup` reports. */
  id: string;
  /** The name drawn outside the group's outline. */
  label: string;
  /** The ids of the nodes in it. Its members are placed next to each other. */
  members: readonly string[];
  /** Drawn faded: outside what a filter keeps. */
  muted?: boolean | undefined;
}

export interface NetworkViewProps {
  /** Names the picture for assistive technology. */
  label: string;
  nodes: readonly NetworkViewNode[];
  edges: readonly NetworkViewEdge[];
  selectedId?: string | null | undefined;
  onSelect?: ((id: string) => void) | undefined;
  /** Drawn as outlines around their members, under the links and nodes. */
  groups?: readonly NetworkViewGroup[] | undefined;
  selectedGroupId?: string | null | undefined;
  onSelectGroup?: ((id: string) => void) | undefined;
}

const KIND_LABEL: Record<NodeKind, string> = { sv: "SV", validator: "validator", synchronizer: "synchronizer" };

/** Room around a node for its label and status words, kept in view when the keyboard focuses it. */
const LABEL_ROOM = 40;

const NO_GROUPS: readonly NetworkViewGroup[] = [];

/**
 * The network as a picture: the SV (and later synchronizers) in the middle,
 * validators around it, a line per link, and the observed status of each
 * node as color, shape, and words. Groups, such as apps, are outlines around
 * their validators, which sit next to each other, with their names outside.
 * It pans and zooms: a pinch, or the wheel with Control, zooms at the pointer,
 * a drag pans, the keyboard and the buttons do both, and the whole network
 * fits until someone moves the view. A plain wheel scrolls the page.
 */
export function NetworkView({ label, nodes, edges, selectedId, onSelect, groups = NO_GROUPS, selectedGroupId, onSelectGroup }: NetworkViewProps) {
  const layout = layoutNetwork(orderForGroups(nodes, groups));
  const placed = new Map<string, PlacedNode>(layout.nodes.map((n) => [n.id, n]));
  const shapes = groups.flatMap((group) => {
    const members = group.members.map((id) => placed.get(id)).filter((member): member is PlacedNode => member !== undefined);
    const shape = groupShape(members, group.label);
    return shape === null ? [] : [{ group, shape, size: members.length }];
  });
  const box = shapes.reduce((all, { shape }) => unionBox(all, shape.box), layout.box);
  const viewport = useViewport(box);
  const { fit, shown } = viewport;
  const reactId = useId();
  // An id usable in url(#…): React's ids may hold characters a URL fragment does not take as is.
  const shadowId = `st-node-shadow-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const hintId = `${shadowId}-hint`;

  return (
    <figure className={styles.figure} onKeyDown={viewport.onKeyDown}>
      <svg
        ref={viewport.svgRef}
        className={cx(styles.svg, viewport.dragging && styles.dragging)}
        // The element keeps the fitted proportions whatever the view, so zooming never resizes it.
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
          <filter id={shadowId} x="-50%" y="-50%" width="200%" height="200%" colorInterpolationFilters="sRGB">
            <feDropShadow className={styles.shadow} dx="0" dy="2" stdDeviation="3" />
          </filter>
        </defs>
        {shapes.map(({ group, shape, size }) => (
          <Group
            key={group.id}
            group={group}
            shape={shape}
            size={size}
            selected={group.id === selectedGroupId}
            onSelect={onSelectGroup}
            onFocus={(event) => viewport.revealBox(shape.box, event.currentTarget)}
          />
        ))}
        <g aria-hidden="true">
          {edges.map((edge) => {
            const a = placed.get(edge.from);
            const b = placed.get(edge.to);
            const muted = nodes.some((node) => (node.id === edge.from || node.id === edge.to) && node.muted === true);
            if (!a || !b) return null;
            const segment = trimSegment(a, b, a.radius + 2, b.radius + 2);
            if (!segment) return null;
            return (
              <line
                key={`${edge.from}->${edge.to}`}
                {...segment}
                className={cx(
                  styles.edge,
                  edge.state === "down" && styles.down,
                  edge.state === "unknown" && styles.unknownEdge,
                  edge.state === "pending" && styles.pendingEdge,
                  muted && styles.muted,
                )}
              />
            );
          })}
        </g>
        {nodes.map((node) => {
          const at = placed.get(node.id);
          if (!at) return null;
          return (
            <Node
              key={node.id}
              node={node}
              at={at}
              selected={node.id === selectedId}
              onSelect={onSelect}
              onFocus={(event) => viewport.revealPoint(at, at.radius + LABEL_ROOM, event.currentTarget)}
              shadow={`url(#${shadowId})`}
            />
          );
        })}
      </svg>
      <VisuallyHidden id={hintId}>
        Scroll or pinch to zoom, and drag to pan. With the picture or a node focused, plus and minus zoom, the arrow keys pan, and 0 fits the whole network.
      </VisuallyHidden>
      <div className={styles.controls} role="group" aria-label="Zoom">
        <IconButton icon="plus" label="Zoom in" title="Zoom in (+)" size="sm" onClick={() => viewport.zoomBy(ZOOM_STEP)} />
        <IconButton icon="minus" label="Zoom out" title="Zoom out (−)" size="sm" onClick={() => viewport.zoomBy(1 / ZOOM_STEP)} />
        <IconButton icon="fit" label="Fit the network" title="Fit the network (0)" size="sm" onClick={viewport.fitAll} />
      </div>
    </figure>
  );
}

interface GroupProps {
  group: NetworkViewGroup;
  shape: GroupShape;
  size: number;
  selected: boolean;
  onSelect: ((id: string) => void) | undefined;
  onFocus: (event: FocusEvent<SVGGElement>) => void;
}

function Group({ group, shape, size, selected, onSelect, onFocus }: GroupProps) {
  const accessibleName = `${group.label}, ${size} validator${size === 1 ? "" : "s"}${group.muted ? ", outside the filter" : ""}`;
  const select = onSelect ? () => onSelect(group.id) : undefined;
  const onKeyDown = (event: KeyboardEvent<SVGGElement>) => {
    if (!select) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      select();
    }
  };
  return (
    <g
      className={cx(styles.group, selected && styles.groupSelected, group.muted && styles.muted)}
      role={onSelect ? "button" : "img"}
      tabIndex={onSelect ? 0 : undefined}
      aria-pressed={onSelect ? selected : undefined}
      aria-label={accessibleName}
      onClick={select}
      onKeyDown={onKeyDown}
      onFocus={onSelect ? onFocus : undefined}
    >
      <title>{accessibleName}</title>
      <path className={styles.groupOutline} d={shape.path} />
      <text
        className={styles.groupLabel}
        x={shape.label.x}
        y={shape.label.y}
        textAnchor={shape.label.anchor}
        dominantBaseline={shape.label.baseline}
        aria-hidden="true"
      >
        {group.label}
      </text>
    </g>
  );
}

interface NodeProps {
  node: NetworkViewNode;
  at: PlacedNode;
  selected: boolean;
  onSelect: ((id: string) => void) | undefined;
  onFocus: (event: FocusEvent<SVGGElement>) => void;
  /** The drop shadow filter, as a url(). */
  shadow: string;
}

function Node({ node, at, selected, onSelect, onFocus, shadow }: NodeProps) {
  const status = presentStatus(node.status);
  const r = at.radius;
  const hub = node.kind !== "validator";
  const name = node.label ?? node.id;
  const activity = node.activity ? presentActivity(node.activity).label : null;
  const words = [status.label, activity, node.detail].filter(Boolean).join(" · ");
  const labelY = at.labelSide === "above" ? -r - 28 : r + 22;
  const sublabelY = at.labelSide === "above" ? -r - 12 : r + 38;
  const glyphOffset = r * Math.SQRT1_2;
  const accessibleName = [name, KIND_LABEL[node.kind], node.pending ? "pending, added by a plan" : null, words, node.muted ? "outside the filter" : null]
    .filter(Boolean)
    .join(", ");

  const select = onSelect ? () => onSelect(node.id) : undefined;
  const onKeyDown = (event: KeyboardEvent<SVGGElement>) => {
    if (!select) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      select();
    }
  };

  return (
    <g
      transform={`translate(${at.x} ${at.y})`}
      className={cx(
        styles.node,
        tones[status.tone],
        hub && styles.hub,
        node.pending && styles.pending,
        node.status === "unknown" && styles.unknownNode,
        node.status === "departed" && styles.departedNode,
        selected && styles.selected,
        node.muted && styles.muted,
      )}
      role={onSelect ? "button" : "img"}
      tabIndex={onSelect ? 0 : undefined}
      aria-pressed={onSelect ? selected : undefined}
      aria-label={accessibleName}
      onClick={select}
      onKeyDown={onKeyDown}
      onFocus={onSelect ? onFocus : undefined}
    >
      <title>{accessibleName}</title>
      <circle className={styles.selection} r={r + 6} />
      <circle className={styles.focus} r={r + 10} />
      <circle className={styles.body} r={r} filter={shadow} />
      <circle className={styles.ring} r={r} />
      {hub ? <circle className={styles.hubInner} r={r - 5} /> : null}
      {node.activity ? <circle className={styles.activity} r={r + 4} /> : null}
      <text className={styles.initials} aria-hidden="true">
        {hub ? KIND_LABEL[node.kind].slice(0, 3).toUpperCase() : initials(name)}
      </text>
      <g transform={`translate(${glyphOffset - 9} ${glyphOffset - 9})`} aria-hidden="true">
        <circle className={styles.glyphBack} cx={9} cy={9} r={9} />
        <g className={styles.glyph} transform="translate(3 3)">
          <GlyphPaths shape={status.glyph} />
        </g>
      </g>
      <text className={styles.label} y={labelY} aria-hidden="true">
        {name}
        {node.pending ? " (pending)" : ""}
      </text>
      <text className={cx(styles.sublabel, node.activity && styles.busyLabel)} y={sublabelY} aria-hidden="true">
        {words}
      </text>
    </g>
  );
}

import type { KeyboardEvent } from "react";
import { GlyphPaths } from "./Badge.tsx";
import { cx } from "./cx.ts";
import { initials, layoutNetwork, trimSegment, type NodeKind, type PlacedNode } from "./network-layout.ts";
import { presentStatus, type ObservedStatus } from "./status.ts";
import styles from "./NetworkView.module.css";
import tones from "./tones.module.css";

export interface NetworkViewNode {
  id: string;
  kind: NodeKind;
  status: ObservedStatus;
  /** A short word after the status, such as "parked". */
  detail?: string | null | undefined;
  /** Not created yet: shown as a ghost because a pending plan adds it. */
  pending?: boolean | undefined;
  /** An operation is doing something to this node right now, such as "restarting". */
  activity?: string | null | undefined;
}

export type NetworkEdgeState = "up" | "down" | "pending" | "unknown";

export interface NetworkViewEdge {
  from: string;
  to: string;
  state: NetworkEdgeState;
}

export interface NetworkViewProps {
  /** Names the picture for assistive technology. */
  label: string;
  nodes: readonly NetworkViewNode[];
  edges: readonly NetworkViewEdge[];
  selectedId?: string | null | undefined;
  onSelect?: ((id: string) => void) | undefined;
}

const KIND_LABEL: Record<NodeKind, string> = { sv: "SV", validator: "validator", synchronizer: "synchronizer" };

/**
 * The network as a picture: the SV (and later synchronizers) in the middle,
 * validators around it, a line per link, and the observed status of each
 * node as color, shape, and words.
 */
export function NetworkView({ label, nodes, edges, selectedId, onSelect }: NetworkViewProps) {
  const layout = layoutNetwork(nodes);
  const placed = new Map<string, PlacedNode>(layout.nodes.map((n) => [n.id, n]));
  const { box } = layout;

  return (
    <figure className={styles.figure}>
      <svg className={styles.svg} viewBox={`${box.x} ${box.y} ${box.width} ${box.height}`} role="group" aria-label={label}>
        <g aria-hidden="true">
          {edges.map((edge) => {
            const a = placed.get(edge.from);
            const b = placed.get(edge.to);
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
                )}
              />
            );
          })}
        </g>
        {nodes.map((node) => {
          const at = placed.get(node.id);
          if (!at) return null;
          return <Node key={node.id} node={node} at={at} selected={node.id === selectedId} onSelect={onSelect} />;
        })}
      </svg>
    </figure>
  );
}

interface NodeProps {
  node: NetworkViewNode;
  at: PlacedNode;
  selected: boolean;
  onSelect: ((id: string) => void) | undefined;
}

function Node({ node, at, selected, onSelect }: NodeProps) {
  const status = presentStatus(node.status);
  const r = at.radius;
  const hub = node.kind !== "validator";
  const words = [node.activity ?? status.label, node.detail].filter(Boolean).join(" · ");
  const labelY = at.labelSide === "above" ? -r - 26 : r + 18;
  const sublabelY = at.labelSide === "above" ? -r - 11 : r + 33;
  const glyphOffset = r * Math.SQRT1_2;
  const accessibleName = [node.id, KIND_LABEL[node.kind], node.pending ? "pending, added by a plan" : null, words].filter(Boolean).join(", ");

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
        selected && styles.selected,
      )}
      role={onSelect ? "button" : "img"}
      tabIndex={onSelect ? 0 : undefined}
      aria-pressed={onSelect ? selected : undefined}
      aria-label={accessibleName}
      onClick={select}
      onKeyDown={onKeyDown}
    >
      <title>{accessibleName}</title>
      <circle className={styles.selection} r={r + 7} />
      <circle className={styles.focus} r={r + 11} />
      <circle className={styles.body} r={r} />
      {node.activity ? <circle className={styles.activity} r={r + 4} /> : null}
      <text className={styles.initials} aria-hidden="true">
        {hub ? KIND_LABEL[node.kind].slice(0, 3).toUpperCase() : initials(node.id)}
      </text>
      <g transform={`translate(${glyphOffset - 8} ${glyphOffset - 8})`} aria-hidden="true">
        <circle className={styles.glyphBack} cx={8} cy={8} r={8} />
        <g className={styles.glyph} transform="translate(2 2)">
          <GlyphPaths shape={status.glyph} />
        </g>
      </g>
      <text className={styles.label} y={labelY} aria-hidden="true">
        {node.id}
        {node.pending ? " (pending)" : ""}
      </text>
      <text className={cx(styles.sublabel, node.activity && styles.busyLabel)} y={sublabelY} aria-hidden="true">
        {words}
      </text>
    </g>
  );
}

import assert from "node:assert/strict";
import { test } from "node:test";
import { initials, layoutNetwork, ringCapacity, trimSegment, type LayoutNode } from "./network-layout.ts";

function network(validators: number): LayoutNode[] {
  const nodes: LayoutNode[] = [{ id: "global", kind: "sv" }];
  for (let i = 0; i < validators; i++) nodes.push({ id: `v-${i}`, kind: "validator" });
  return nodes;
}

function distance(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

test("the SV sits in the middle and validators on a ring around it", () => {
  const { nodes } = layoutNetwork(network(4));
  const [hub, ...spokes] = nodes;
  assert.ok(hub);
  assert.deepEqual({ x: hub.x, y: hub.y }, { x: 0, y: 0 });
  for (const spoke of spokes) assert.ok(Math.abs(distance(hub, spoke) - 160) < 0.05, spoke.id);
  // The first validator is at the top, with its label above it.
  assert.equal(spokes[0]?.x, 0);
  assert.equal(spokes[0]?.y, -160);
  assert.equal(spokes[0]?.labelSide, "above");
});

test("validators keep their distance, and a full ring spills onto the next one", () => {
  const { nodes } = layoutNetwork(network(14));
  const spokes = nodes.slice(1);
  assert.equal(spokes.length, 14);
  for (let i = 0; i < spokes.length; i++) {
    for (let j = i + 1; j < spokes.length; j++) {
      const a = spokes[i];
      const b = spokes[j];
      assert.ok(a && b);
      assert.ok(distance(a, b) >= 100, `${a.id} and ${b.id} overlap`);
    }
  }
  const radii = new Set(spokes.map((s) => Math.round(Math.hypot(s.x, s.y))));
  assert.deepEqual(
    [...radii].sort((a, b) => a - b),
    [160, 270],
  );
  assert.equal(spokes.filter((s) => Math.round(Math.hypot(s.x, s.y)) === 160).length, ringCapacity(160, 120));
});

test("a link from the hub never passes through another validator, up to two rings", () => {
  for (let count = 1; count <= 16; count++) {
    const { nodes } = layoutNetwork(network(count));
    const [hub, ...spokes] = nodes;
    assert.ok(hub);
    for (const target of spokes) {
      for (const other of spokes) {
        if (other === target) continue;
        // Distance from the other node's center to the segment hub -> target.
        const dx = target.x - hub.x;
        const dy = target.y - hub.y;
        const t = Math.max(0, Math.min(1, ((other.x - hub.x) * dx + (other.y - hub.y) * dy) / (dx * dx + dy * dy)));
        const d = Math.hypot(hub.x + t * dx - other.x, hub.y + t * dy - other.y);
        assert.ok(d > other.radius + 4, `${count} validators: the link to ${target.id} crosses ${other.id}`);
      }
    }
  }
});

test("the layout is deterministic and the box contains every node", () => {
  const first = layoutNetwork(network(6));
  const second = layoutNetwork(network(6));
  assert.deepEqual(first, second);
  const { box } = first;
  for (const n of first.nodes) {
    assert.ok(n.x - n.radius >= box.x && n.x + n.radius <= box.x + box.width, n.id);
    assert.ok(n.y - n.radius >= box.y && n.y + n.radius <= box.y + box.height, n.id);
  }
});

test("several hubs share the middle row", () => {
  const { nodes } = layoutNetwork([
    { id: "global", kind: "sv" },
    { id: "private-1", kind: "synchronizer" },
    { id: "bank-a", kind: "validator" },
  ]);
  const [a, b] = nodes;
  assert.ok(a && b);
  assert.equal(a.y, 0);
  assert.equal(b.y, 0);
  assert.equal(a.x, -b.x);
});

test("an empty network still has a box", () => {
  const { nodes, box } = layoutNetwork([]);
  assert.equal(nodes.length, 0);
  assert.ok(box.width > 0 && box.height > 0);
});

test("edges start and end on node borders", () => {
  const segment = trimSegment({ x: 0, y: 0 }, { x: 100, y: 0 }, 30, 20);
  assert.deepEqual(segment, { x1: 30, y1: 0, x2: 80, y2: 0 });
  assert.equal(trimSegment({ x: 0, y: 0 }, { x: 40, y: 0 }, 30, 20), null);
});

test("node initials", () => {
  assert.equal(initials("bank-a"), "BA");
  assert.equal(initials("issuer"), "IS");
  assert.equal(initials("x"), "X");
});

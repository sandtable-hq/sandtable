import assert from "node:assert/strict";
import { test } from "node:test";
import { convexHull, groupShape, orderForGroups, unionBox, type GroupMember } from "./network-groups.ts";
import { layoutNetwork, type Point } from "./network-layout.ts";

// Whether a point is inside a convex polygon given counter-clockwise, or on its border.
function inside(polygon: readonly Point[], point: Point): boolean {
  return polygon.every((a, index) => {
    const b = polygon[(index + 1) % polygon.length] as Point;
    return (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x) >= -1e-6;
  });
}

function pathPoints(path: string): Point[] {
  return [...path.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((match) => ({ x: Number(match[1]), y: Number(match[2]) }));
}

test("the convex hull keeps the outer points, counter-clockwise, and drops the inner ones", () => {
  const hull = convexHull([
    { x: 0, y: 0 },
    { x: 2, y: 0 },
    { x: 2, y: 2 },
    { x: 0, y: 2 },
    { x: 1, y: 1 },
  ]);
  assert.equal(hull.length, 4);
  assert.ok(!hull.some((point) => point.x === 1 && point.y === 1));
  assert.ok(inside(hull, { x: 1, y: 1 }));
  assert.deepEqual(convexHull([{ x: 1, y: 1 }]), [{ x: 1, y: 1 }]);
});

test("a group's outline encloses each member's circle and words, and its name sits outside, away from the middle", () => {
  const members: GroupMember[] = [
    { x: 160, y: 0, radius: 26, labelSide: "below" },
    { x: 113, y: 113, radius: 26, labelSide: "below" },
  ];
  const shape = groupShape(members, "Token registry");
  assert.ok(shape);
  const outline = pathPoints(shape.path);
  for (const member of members) {
    for (const point of [
      { x: member.x, y: member.y - member.radius },
      { x: member.x + member.radius, y: member.y },
      { x: member.x, y: member.y + member.radius + 38 },
    ])
      assert.ok(inside(outline, point), `${JSON.stringify(point)} is inside`);
  }
  // To the lower right of the middle: the name is further out than the outline, anchored at its start.
  assert.ok(!inside(outline, shape.label));
  assert.ok(Math.hypot(shape.label.x, shape.label.y) > Math.max(...members.map((member) => Math.hypot(member.x, member.y))));
  assert.equal(shape.label.anchor, "start");
  for (const point of outline) {
    assert.ok(point.x >= shape.box.x - 0.01 && point.x <= shape.box.x + shape.box.width + 0.01);
    assert.ok(point.y >= shape.box.y - 0.01 && point.y <= shape.box.y + shape.box.height + 0.01);
  }
  assert.ok(shape.box.x + shape.box.width >= shape.label.x + "Token registry".length * 7, "the box holds the name");
});

test("a group straight above the middle is named above it, centered; one with no member has no shape", () => {
  const shape = groupShape([{ x: 0, y: -160, radius: 26, labelSide: "above" }], "dex");
  assert.ok(shape);
  assert.equal(shape.label.anchor, "middle");
  assert.equal(shape.label.baseline, "auto");
  assert.ok(shape.label.y < -160 - 26 - 46, "above the member's words");
  assert.equal(groupShape([], "nothing"), null);
});

test("nodes are ordered so a group's members are neighbors on the ring", () => {
  const nodes = [
    { id: "global", kind: "sv" as const },
    { id: "wallet", kind: "validator" as const },
    { id: "registry", kind: "validator" as const },
    { id: "trader", kind: "validator" as const },
    { id: "issuer", kind: "validator" as const },
  ];
  const ordered = orderForGroups(nodes, [{ members: ["registry", "issuer", "missing"] }, { members: ["issuer"] }]);
  assert.deepEqual(
    ordered.map((node) => node.id),
    ["global", "registry", "issuer", "wallet", "trader"],
  );
  // Laid out, the two members are next to each other.
  const placed = layoutNetwork(ordered).nodes;
  const angle = (id: string): number => {
    const node = placed.find((item) => item.id === id) as Point;
    return Math.atan2(node.y, node.x);
  };
  const step = (2 * Math.PI) / 4;
  assert.ok(Math.abs(Math.abs(angle("registry") - angle("issuer")) - step) < 1e-6);
});

test("two boxes' union holds both", () => {
  assert.deepEqual(unionBox({ x: 0, y: 0, width: 10, height: 10 }, { x: -5, y: 5, width: 10, height: 20 }), { x: -5, y: 0, width: 15, height: 25 });
});

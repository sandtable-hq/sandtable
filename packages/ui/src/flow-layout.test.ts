import assert from "node:assert/strict";
import { test } from "node:test";
import { layoutFlow, type FlowLinkInput, type FlowNodeInput, type PlacedFlowNode } from "./flow-layout.ts";

const step = (id: string): FlowNodeInput => ({ id, width: 240, height: 100 });
const end = (id: string): FlowNodeInput => ({ id, width: 176, height: 52 });
const link = (from: string, to: string): FlowLinkInput => ({ from, to });
const middle = (node: PlacedFlowNode | undefined) => (node ? node.y + node.height / 2 : NaN);

function overlaps(a: PlacedFlowNode, b: PlacedFlowNode): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

test("a chain reads as a straight line, one column per step", () => {
  const layout = layoutFlow([step("a"), step("b"), end("c")], [link("a", "b"), link("b", "c")]);
  const [a, b, c] = ["a", "b", "c"].map((id) => layout.nodes.get(id));
  assert.deepEqual([a?.rank, b?.rank, c?.rank], [0, 1, 2]);
  assert.equal(middle(a), middle(b));
  assert.equal(middle(b), middle(c));
  assert.ok((a?.x ?? 0) < (b?.x ?? 0) && (b?.x ?? 0) < (c?.x ?? 0));
  assert.ok(layout.edges.every((edge) => !edge.back && edge.arrow.direction === "right"));
});

test("a DvP: two allocations side by side, each release beside its own allocation, and nothing overlaps", () => {
  const nodes = [step("trade"), step("buyer"), step("seller"), step("settle"), end("settled"), end("buyer-released"), end("seller-released")];
  const links = [
    link("trade", "buyer"),
    link("trade", "seller"),
    link("buyer", "settle"),
    link("seller", "settle"),
    link("settle", "settled"),
    link("buyer", "buyer-released"),
    link("seller", "seller-released"),
  ];
  const layout = layoutFlow(nodes, links, { start: true });
  const at = (id: string) => layout.nodes.get(id);
  assert.deepEqual(
    nodes.map((node) => at(node.id)?.rank),
    [0, 1, 1, 2, 3, 2, 2],
  );
  // The buyer's release sits above the settlement, near the buyer; the seller's below, near the seller.
  assert.ok(middle(at("buyer")) < middle(at("seller")));
  assert.ok(middle(at("buyer-released")) < middle(at("settle")));
  assert.ok(middle(at("seller-released")) > middle(at("settle")));
  // The settlement sits between the two allocations, and the trade between them too.
  assert.equal(middle(at("settle")), (middle(at("buyer")) + middle(at("seller"))) / 2);
  const placed = [...layout.nodes.values()];
  for (const a of placed) for (const b of placed) if (a !== b) assert.ok(!overlaps(a, b), `${a.id} overlaps ${b.id}`);
  // The start mark leads to the trade, left of everything.
  assert.equal(layout.start?.edges.length, 1);
  assert.equal(layout.start?.edges[0]?.to, "trade");
  assert.ok((layout.start?.at.x ?? 0) < (at("trade")?.x ?? 0));
  // The box holds every step and the start mark.
  for (const node of placed) {
    assert.ok(node.x >= layout.box.x && node.x + node.width <= layout.box.x + layout.box.width);
    assert.ok(node.y >= layout.box.y && node.y + node.height <= layout.box.y + layout.box.height);
  }
});

test("a loop back to an earlier step is routed underneath, and the walk ends", () => {
  const layout = layoutFlow([step("offer"), step("counter"), end("agreed")], [link("offer", "counter"), link("counter", "offer"), link("counter", "agreed")]);
  const back = layout.edges.filter((edge) => edge.back);
  assert.deepEqual(
    back.map((edge) => [edge.from, edge.to, edge.arrow.direction]),
    [["counter", "offer", "up"]],
  );
  const lowest = Math.max(...[...layout.nodes.values()].map((node) => node.y + node.height));
  assert.ok(layout.box.y + layout.box.height > lowest, "the box makes room for the loop");
});

test("links to steps that do not exist, and links to themselves, are left out", () => {
  const layout = layoutFlow([step("a"), step("b")], [link("a", "b"), link("a", "ghost"), link("b", "b")]);
  assert.deepEqual(
    layout.edges.map((edge) => `${edge.from}->${edge.to}`),
    ["a->b"],
  );
  assert.equal(layoutFlow([step("a")], [], { start: true }).start?.edges.length, 1);
});

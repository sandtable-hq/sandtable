import assert from "node:assert/strict";
import { test } from "node:test";
import { createEventHub } from "./events.ts";

test("messages reach the subscribers of their topic as parsed JSON", () => {
  const bad: string[] = [];
  const { hub, dispatch } = createEventHub((m) => bad.push(m.data));
  const network: unknown[] = [];
  const unsubscribe = hub.subscribe("network", (d) => network.push(d));
  hub.subscribe("plan", () => assert.fail("wrong topic"));
  dispatch({ event: "network", data: '{"units":[]}', lastEventId: "1" });
  dispatch({ event: "network", data: "not json", lastEventId: "2" });
  dispatch({ event: "nobody-listens", data: "not json either", lastEventId: "3" });
  unsubscribe();
  dispatch({ event: "network", data: "{}", lastEventId: "4" });
  assert.deepEqual(network, [{ units: [] }]);
  assert.deepEqual(bad, ["not json"]);
});

test("state changes notify once per change", () => {
  const { hub, setState } = createEventHub();
  let calls = 0;
  hub.subscribeState(() => calls++);
  assert.equal(hub.getState(), "closed");
  setState("connecting");
  setState("connecting");
  setState("open");
  assert.equal(hub.getState(), "open");
  assert.equal(calls, 2);
});

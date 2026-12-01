import assert from "node:assert/strict";
import { test } from "node:test";
import { DEPLOY_TOPICS } from "../shared/routes.ts";
import { PERMISSIONS_USERS_TOPIC, QUERY_KEYS, subscribeDeployEvents } from "./events.ts";

function hub(): { subscribe(topic: string, handler: (data: unknown) => void): () => void; emit(topic: string): void; count(): number } {
  const handlers = new Map<string, Set<(data: unknown) => void>>();
  return {
    subscribe(topic, handler) {
      const set = handlers.get(topic) ?? new Set();
      set.add(handler);
      handlers.set(topic, set);
      return () => set.delete(handler);
    },
    emit(topic) {
      for (const handler of handlers.get(topic) ?? []) handler({});
    },
    count: () => [...handlers.values()].reduce((sum, set) => sum + set.size, 0),
  };
}

test("the deploy screen refetches what each topic changes, users on the permissions feature's topic too", () => {
  const events = hub();
  const invalidated: string[] = [];
  const stop = subscribeDeployEvents(events, { invalidate: (prefix) => invalidated.push(prefix) });

  events.emit(PERMISSIONS_USERS_TOPIC);
  assert.deepEqual(invalidated, [QUERY_KEYS.users]);
  events.emit(DEPLOY_TOPICS.users);
  events.emit(DEPLOY_TOPICS.dars);
  events.emit("network");
  assert.deepEqual(invalidated, [QUERY_KEYS.users, QUERY_KEYS.users, QUERY_KEYS.dars, "deploy/packages/", QUERY_KEYS.network]);
  assert.ok(QUERY_KEYS.packages("bank-a").startsWith("deploy/packages/"));

  stop();
  assert.equal(events.count(), 0);
  events.emit(PERMISSIONS_USERS_TOPIC);
  assert.equal(invalidated.length, 5);
});

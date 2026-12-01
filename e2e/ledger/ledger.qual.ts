// Qualification suite for the ledger capability (PLAN.md section 16), the part the ledger feature
// owns: collectors reach the ledger end, the index agrees with the nodes, the same transaction is
// matched across validators by update id, a party's view is what the node returns for that party,
// and active contracts page consistently at a stated offset.
//
// It needs a running daemon with a network up, on which a workflow between parties on at least two
// validators has run (the deploy feature's two-party workflow, or a wallet transfer offer as in the
// spike's E6). It changes nothing on the network: every call is a read.
//
//   SANDTABLE_DAEMON_URL=http://127.0.0.1:<port> SANDTABLE_TOKEN=<token> node --test e2e/ledger/ledger.qual.ts
//
// Without SANDTABLE_DAEMON_URL every test is skipped.

import assert from "node:assert/strict";
import { test } from "node:test";
import { pathOf, tokenHeaderValue, TOKEN_HEADER, type RouteDef, type UpdateHeader } from "@sandtable/model";
import { ledgerRoutes, type LedgerCollectorStatus, type UpdatePage } from "../../features/ledger/shared/index.ts";

const daemon = process.env["SANDTABLE_DAEMON_URL"];
const token = process.env["SANDTABLE_TOKEN"] ?? "";
const skip = daemon === undefined ? "SANDTABLE_DAEMON_URL is not set" : false;
// How long collectors get to reach the ledger end.
const CATCH_UP_MS = Number(process.env["SANDTABLE_CATCH_UP_MS"] ?? 180_000);

async function call<Params, Body, Response>(route: RouteDef<Params, Body, Response>, params: Record<string, string>, body?: Body): Promise<Response> {
  const response = await fetch(`${daemon}${pathOf(route, params)}`, {
    method: route.method,
    headers: { [TOKEN_HEADER]: tokenHeaderValue(token), "Content-Type": "application/json" },
    body: route.method === "GET" ? null : JSON.stringify(body ?? {}),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${route.method} ${route.path}: ${response.status} ${text}`);
  return JSON.parse(text) as Response;
}

async function liveCollectors(): Promise<LedgerCollectorStatus[]> {
  const deadline = Date.now() + CATCH_UP_MS;
  for (;;) {
    const statuses = (await call(ledgerRoutes.collectors, {})).filter((s) => !s.departed);
    const waiting = statuses.filter((s) => s.state !== "live" && s.state !== "lagging" && s.state !== "paused");
    if (waiting.length === 0) return statuses.filter((s) => s.state !== "paused");
    if (Date.now() > deadline) assert.fail(`collectors not caught up: ${waiting.map((s) => `${s.unit} ${s.state} ${s.error ?? ""}`).join(", ")}`);
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

async function newest(unit: string, limit: number): Promise<UpdateHeader[]> {
  return (await call(ledgerRoutes.updates, { unit }, { limit })).headers;
}

test("every running participant's collector reaches the ledger end, and records the record time per synchronizer", { skip }, async () => {
  const statuses = await liveCollectors();
  assert.ok(statuses.length >= 2, "an SV and at least one validator");
  for (const status of statuses) {
    assert.equal(status.error, null, status.unit);
    assert.ok(status.lastOffset !== null && status.ledgerEndOffset !== null, status.unit);
    assert.ok(status.lastOffset >= status.ledgerEndOffset - 1, `${status.unit} read up to the ledger end`);
    assert.ok(Object.keys(status.recordTimes).length >= 1, `${status.unit} has a record time per synchronizer`);
  }
});

test("the index agrees with the node: each indexed update is returned by its node at the same offset", { skip }, async () => {
  for (const status of await liveCollectors()) {
    for (const header of await newest(status.unit, 5)) {
      const lookup = await call(ledgerRoutes.lookup, { updateId: header.updateId }, { unit: status.unit });
      const result = lookup.results[0];
      assert.ok(result?.outcome === "found", `${status.unit} returns ${header.updateId}`);
      assert.equal(result.update.header.offset, header.offset);
      assert.equal(result.update.header.recordTime, header.recordTime);
    }
  }
});

test("the same transaction is matched across validators by update id, with one record time", { skip }, async () => {
  let shared = 0;
  for (const status of await liveCollectors()) {
    for (const header of await newest(status.unit, 20)) {
      const lookup = await call(ledgerRoutes.lookup, { updateId: header.updateId }, {});
      const found = lookup.results.filter((r) => r.outcome === "found");
      for (const result of found) {
        assert.equal(result.update.header.updateId, header.updateId);
        assert.equal(result.update.header.recordTime, header.recordTime, `${result.unit} sees the same record time`);
        assert.equal(result.update.header.synchronizerId, header.synchronizerId);
      }
      // No unit answers "unknown" while every collector is live.
      assert.deepEqual(
        lookup.results.filter((r) => r.outcome === "unknown").map((r) => r.unit),
        [],
      );
      if (found.length >= 2) shared += 1;
    }
  }
  assert.ok(shared >= 1, "at least one transaction is seen on two participants: run a two-party workflow first");
});

test("a party's view is what its node returns for that party, and is part of the validator's view", { skip }, async () => {
  let checked = 0;
  for (const status of await liveCollectors()) {
    for (const header of (await newest(status.unit, 20)).filter((h) => h.witnesses.length >= 2).slice(0, 3)) {
      const whole = (await call(ledgerRoutes.lookup, { updateId: header.updateId }, { unit: status.unit })).results[0];
      assert.ok(whole?.outcome === "found");
      const wholeEvents = new Set(whole.update.events.map((e) => e.eventId));
      for (const party of header.witnesses) {
        const view = (await call(ledgerRoutes.lookup, { updateId: header.updateId }, { unit: status.unit, party })).results[0];
        assert.ok(view?.outcome === "found", `${party} sees ${header.updateId} on ${status.unit}`);
        for (const event of view.update.events) {
          assert.ok(event.witnesses.includes(party), `${party} witnesses ${event.eventId}`);
          assert.ok(wholeEvents.has(event.eventId), `${event.eventId} is in the validator's view`);
        }
        const page: UpdatePage = await call(ledgerRoutes.updates, { unit: status.unit }, { party, before: header.offset + 1, limit: 1 });
        assert.equal(page.headers[0]?.updateId, header.updateId, `the party's update list on ${status.unit} has it`);
        checked += 1;
      }
    }
  }
  assert.ok(checked >= 2, "updates with two witnesses exist");
});

test("active contracts page at one stated offset without overlap, and read the same again", { skip }, async () => {
  const [status] = await liveCollectors();
  assert.ok(status);
  const first = await call(ledgerRoutes.activeContracts, { unit: status.unit }, { pageSize: 5 });
  assert.ok(Number.isInteger(first.atOffset));
  const again = await call(ledgerRoutes.activeContracts, { unit: status.unit }, { pageSize: 5, offset: first.atOffset });
  assert.deepEqual(
    again.contracts.map((c) => c.contractId),
    first.contracts.map((c) => c.contractId),
  );
  if (first.nextPageToken !== null) {
    const second = await call(ledgerRoutes.activeContracts, { unit: status.unit }, { pageSize: 5, offset: first.atOffset, pageToken: first.nextPageToken });
    const ids = new Set(first.contracts.map((c) => c.contractId));
    assert.ok(second.contracts.every((c) => !ids.has(c.contractId)));
  }
});

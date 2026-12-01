// Qualification scenario for taking a validator offline (PLAN.md section 6.7), and spike E13's open
// question: once a validator's participant is disconnected from its synchronizers through the Admin
// API, does its validator app connect it again by itself? Written, not run yet.
//
// Through the same routes the screen and the CLI use, against a running daemon, it:
//
//   1. asks to take the validator offline without confirming, and checks that nothing changed;
//   2. takes it offline, and checks that the plan is safe, restarts nothing, and runs at once, that
//      the validator reads stopped and offline with its link disconnected, and that every other
//      unit and host runs as before;
//   3. watches it for SANDTABLE_QUAL_OFFLINE_MINUTES (5 by default), every 10 seconds, through the
//      daemon's status and, independently, through the validator's own Ledger API, and records
//      whether anything connected it again, and when. That is the E13 answer, printed as a
//      diagnostic line starting with "E13:" and as one JSON line starting with "E13 result:";
//   4. brings it back online, and checks that it runs and is connected again, with no restart.
//
// It also checks that the sv unit cannot be taken offline. Nothing is deleted and nothing restarts.
// If the run stops halfway, the validator is brought online again on the way out.
//
//   SANDTABLE_QUALIFY=network \
//   SANDTABLE_URL=http://127.0.0.1:<daemon port> \
//   SANDTABLE_TOKEN=<session token> \
//   SANDTABLE_NETWORK=<network name> \
//   SANDTABLE_QUAL_OFFLINE=<validator unit> \
//   [SANDTABLE_QUAL_OFFLINE_MINUTES=5] \
//   node --disable-warning=ExperimentalWarning --test e2e/network/offline.qual.ts
//
// SANDTABLE_NETWORK must name the network the daemon serves, so the scenario never acts on another
// one. The validator must be running. The daemon must have the Admin API protos (it copies them from
// the stack's canton image on first start), or every status here reads unknown.
//
// Not run by `npm test`, which takes only *.test.ts files.

import assert from "node:assert/strict";
import { after, test, type TestContext } from "node:test";
import {
  ADMIN_USER,
  coreRoutes,
  NodeError,
  pathOf,
  tokenHeaderValue,
  TOKEN_HEADER,
  type ApiErrorBody,
  type NetworkSnapshot,
  type Plan,
  type RouteDef,
  type UnitSnapshot,
} from "@sandtable/model";
import { createNodeAccess } from "@sandtable/canton-client";
import { networkRoutes, type ConnectivityAnswer } from "@sandtable/feature-network/shared";

const env = {
  qualify: process.env["SANDTABLE_QUALIFY"] ?? "",
  url: process.env["SANDTABLE_URL"] ?? "",
  token: process.env["SANDTABLE_TOKEN"] ?? "",
  network: process.env["SANDTABLE_NETWORK"] ?? "",
  unit: process.env["SANDTABLE_QUAL_OFFLINE"] ?? "",
  minutes: Number(process.env["SANDTABLE_QUAL_OFFLINE_MINUTES"] ?? "5"),
};
const enabled = env.qualify.split(",").includes("network") && env.url !== "" && env.token !== "" && env.network !== "" && env.unit !== "";
const skip = enabled
  ? false
  : "set SANDTABLE_QUALIFY=network, SANDTABLE_URL, SANDTABLE_TOKEN, SANDTABLE_NETWORK, and SANDTABLE_QUAL_OFFLINE=<validator> to run it";

const PLAN_DEADLINE_MS = 5 * 60_000;
const POLL_MS = 2_000;
const WATCH_EVERY_MS = 10_000;

class ApiFailure extends Error {
  readonly status: number;
  readonly code: string | null;
  constructor(status: number, code: string | null, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function call<Params, Body, Response>(
  route: RouteDef<Params, Body, Response>,
  input: { params?: Record<string, string>; body?: Body } = {},
): Promise<Response> {
  const url = new URL(pathOf(route, input.params ?? {}), env.url);
  const headers: Record<string, string> = { Accept: "application/json", [TOKEN_HEADER]: tokenHeaderValue(env.token) };
  const init: RequestInit = { method: route.method, headers };
  if (input.body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(input.body);
  }
  const response = await fetch(url, init);
  const data: unknown = await response.json();
  if (!response.ok) {
    const error = (data as Partial<ApiErrorBody>).error;
    throw new ApiFailure(response.status, error?.code ?? null, `${route.method} ${url.pathname}: ${error?.code ?? response.status} ${error?.message ?? ""}`);
  }
  return data as Response;
}

const network = (): Promise<NetworkSnapshot> => call(coreRoutes.network);

function unitOf(snapshot: NetworkSnapshot, id: string): UnitSnapshot {
  const found = snapshot.units.find((u) => u.id === id);
  assert.ok(found, `the daemon lists ${id}`);
  return found;
}

const linkOf = (snapshot: NetworkSnapshot, id: string): string => snapshot.links.find((link) => link.from === id)?.state ?? "none";

// Waits until the plan ends, and says how long that took.
async function finished(plan: Plan): Promise<{ plan: Plan; seconds: number }> {
  const started = Date.now();
  const deadline = started + PLAN_DEADLINE_MS;
  for (;;) {
    const current = await call(coreRoutes.plan, { params: { id: plan.id } });
    if (current.state === "done" || current.state === "failed" || current.state === "cancelled")
      return { plan: current, seconds: (Date.now() - started) / 1000 };
    assert.notEqual(current.state, "awaiting-approval", `plan ${plan.id} waits for approval, though every step should be safe`);
    assert.ok(Date.now() < deadline, `plan ${plan.id} did not end within ${PLAN_DEADLINE_MS / 60_000} minutes`);
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

function stepsOf(plan: Plan): string {
  return plan.steps.map((s) => `${s.id} ${s.state}${s.detail ? ` (${s.detail})` : ""}`).join("; ");
}

// The validator's own view, through its Ledger API with the admin user: which synchronizers it is
// connected to. Independent of the daemon's reading of the Admin API.
function ledgerView(snapshot: NetworkSnapshot): () => Promise<string> {
  const nodes = createNodeAccess({
    endpoints: (unit) => snapshot.units.find((u) => u.id === unit)?.endpoints ?? [],
    svUnit: snapshot.units.find((u) => u.kind === "sv")?.id ?? "sv",
    timeoutMs: 10_000,
  });
  return async () => {
    try {
      const connected = await nodes.ledger(env.unit, { userId: ADMIN_USER }).connectedSynchronizers();
      return connected.length === 0 ? "none" : connected.map((c) => c.alias).join(",");
    } catch (error) {
      return `unknown (${error instanceof NodeError ? `${error.reason} ${error.code ?? ""}`.trim() : String(error)})`;
    }
  };
}

let offline = false;
after(async () => {
  if (!enabled || !offline) return;
  // Leave the validator as it was found: online.
  const answer = await call(networkRoutes.onlineUnit, { params: { id: env.unit } }).catch(() => null);
  if (answer?.plan) await finished(answer.plan).catch(() => undefined);
});

test("E13: a validator taken offline, whether it is connected again by itself, and back online", { skip }, async (t: TestContext) => {
  const start = await network();
  assert.equal(start.name, env.network, "the daemon serves the network named in SANDTABLE_NETWORK");
  const sv = start.units.find((u) => u.kind === "sv");
  assert.ok(sv && sv.status === "running", "the SV runs");
  const target = unitOf(start, env.unit);
  assert.equal(target.kind, "validator", `${env.unit} is a validator`);
  assert.deepEqual([target.status, target.intent], ["running", "running"], `${env.unit} runs`);
  assert.equal(linkOf(start, env.unit), "connected", `${env.unit} is connected before`);
  const others = start.units.filter((u) => u.id !== env.unit && u.status === "running").map((u) => u.id);
  const ledger = ledgerView(start);
  t.diagnostic(`before: ${env.unit}'s Ledger API lists connected synchronizers: ${await ledger()}`);

  await t.test("the sv unit cannot be taken offline, and nothing changes when it is asked", async () => {
    await assert.rejects(call(networkRoutes.offlineUnit, { params: { id: sv.id }, body: { confirm: true } }), (error: unknown) => {
      assert.ok(error instanceof ApiFailure);
      assert.equal(error.code, "invalid-request");
      return true;
    });
    assert.equal((await network()).specRevision, start.specRevision);
  });

  await t.test("without confirm, it only says what going offline interrupts", async () => {
    const preview = await call(networkRoutes.offlineUnit, { params: { id: env.unit } });
    assert.equal(preview.plan, null);
    assert.match(preview.statement.join(" "), /stops seeing and confirming transactions/);
    const now = await network();
    assert.equal(unitOf(now, env.unit).intent, "running", "nothing changed");
    assert.equal(now.specRevision, start.specRevision);
  });

  await t.test("taking it offline is one safe plan that restarts nothing and runs at once", async () => {
    const answer: ConnectivityAnswer = await call(networkRoutes.offlineUnit, { params: { id: env.unit }, body: { confirm: true } });
    assert.ok(answer.plan, "a plan was made");
    offline = true;
    assert.equal(answer.plan.restart, null, "no restart");
    assert.ok(
      answer.plan.steps.every((s) => s.class === "safe"),
      stepsOf(answer.plan),
    );
    const { plan, seconds } = await finished(answer.plan);
    t.diagnostic(`taking ${env.unit} offline took ${seconds.toFixed(1)} s: ${stepsOf(plan)}`);
    if (plan.state !== "done" && /again right after it was disconnected/.test(stepsOf(plan))) {
      t.diagnostic(`E13: ${env.unit} was connected again at once, within the disconnect step: something reconnects it immediately`);
      t.diagnostic(`E13 result: ${JSON.stringify({ unit: env.unit, reconnected: true, afterSeconds: 0, watchedMinutes: 0 })}`);
    }
    assert.equal(plan.state, "done", stepsOf(plan));
  });

  await t.test("it reads offline, with its link disconnected, and nothing else changed", async () => {
    const now = await network();
    const unit = unitOf(now, env.unit);
    assert.deepEqual([unit.status, unit.intent], ["stopped", "offline"], unit.statusDetail ?? "");
    assert.match(unit.statusDetail ?? "", /^offline: its participant is disconnected/);
    assert.equal(linkOf(now, env.unit), "disconnected");
    assert.ok(unit.hosts.length > 0, "it still runs in the shared processes");
    assert.ok(
      now.hosts.every((host) => host.status === "running"),
      JSON.stringify(now.hosts.map((host) => [host.name, host.status])),
    );
    for (const id of others) assert.equal(unitOf(now, id).status, "running", `${id} still runs`);
    t.diagnostic(`offline: ${env.unit}'s Ledger API lists connected synchronizers: ${await ledger()}`);
  });

  // The E13 question. Recorded, then asserted separately, so the answer is in the output whichever
  // way it goes.
  const watch = { reconnectedAfter: null as number | null, daemonAgreed: true, notes: [] as string[] };
  await t.test(`E13: is it connected again by itself within ${env.minutes} minutes?`, async () => {
    const started = Date.now();
    let last = "";
    while (Date.now() - started < env.minutes * 60_000) {
      await new Promise((resolve) => setTimeout(resolve, WATCH_EVERY_MS));
      const now = await network();
      const unit = unitOf(now, env.unit);
      const fromLedger = await ledger();
      const seen = `daemon: ${unit.status} (${unit.statusDetail ?? ""}), link ${linkOf(now, env.unit)}; Ledger API: ${fromLedger}`;
      if (seen !== last) {
        t.diagnostic(`after ${Math.round((Date.now() - started) / 1000)} s: ${seen}`);
        last = seen;
      }
      const daemonConnected = unit.status === "running" || unit.status === "degraded";
      const ledgerConnected = !fromLedger.startsWith("none") && !fromLedger.startsWith("unknown");
      if (!fromLedger.startsWith("unknown") && daemonConnected !== ledgerConnected) {
        watch.daemonAgreed = false;
        watch.notes.push(seen);
      }
      if ((daemonConnected || ledgerConnected) && watch.reconnectedAfter === null) watch.reconnectedAfter = (Date.now() - started) / 1000;
      if (watch.reconnectedAfter !== null && daemonConnected) break;
    }
    t.diagnostic(
      watch.reconnectedAfter === null
        ? `E13: ${env.unit} stayed disconnected for ${env.minutes} minutes: nothing, its validator app included, connected it again`
        : `E13: ${env.unit} was connected again by itself after about ${Math.round(watch.reconnectedAfter)} s`,
    );
    t.diagnostic(
      `E13 result: ${JSON.stringify({ unit: env.unit, reconnected: watch.reconnectedAfter !== null, afterSeconds: watch.reconnectedAfter, watchedMinutes: env.minutes })}`,
    );
  });

  await t.test("the daemon's status agreed with the validator's own Ledger API throughout", () => {
    assert.ok(watch.daemonAgreed, `they disagreed: ${watch.notes.join(" | ")}`);
  });

  await t.test("it stayed offline for the whole watch", async () => {
    if (watch.reconnectedAfter !== null) {
      // Not offline any more: the daemon must say so, never offline by guess.
      const unit = unitOf(await network(), env.unit);
      assert.match(unit.statusDetail ?? "", /should be offline/, "the daemon says it should be offline");
    }
    assert.equal(
      watch.reconnectedAfter,
      null,
      `${env.unit} was connected again after about ${Math.round(watch.reconnectedAfter ?? 0)} s, so taking a validator offline does not hold on this ` +
        "stack. Record the answer in docs/spike-findings.md (E13) and decide how to keep it offline (PLAN.md section 6.7)",
    );
  });

  await t.test("bringing it online connects it again, with no restart", async () => {
    const online = await call(networkRoutes.onlineUnit, { params: { id: env.unit } });
    assert.ok(online.plan);
    assert.equal(online.plan.restart, null);
    const { plan, seconds } = await finished(online.plan);
    assert.equal(plan.state, "done", stepsOf(plan));
    offline = false;
    t.diagnostic(`bringing ${env.unit} online took ${seconds.toFixed(1)} s`);
    // Its probes may take a moment to pass after it connects.
    const deadline = Date.now() + 2 * 60_000;
    let now = await network();
    while (unitOf(now, env.unit).status !== "running" && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      now = await network();
    }
    const unit = unitOf(now, env.unit);
    assert.deepEqual([unit.status, unit.intent], ["running", "running"], unit.statusDetail ?? "");
    assert.equal(linkOf(now, env.unit), "connected");
    assert.equal(unit.participantId, target.participantId, "the same participant");
    t.diagnostic(`online: ${env.unit}'s Ledger API lists connected synchronizers: ${await ledger()}`);
  });
});

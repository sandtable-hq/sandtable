// Qualification suite: permissions (PLAN.md sections 16 and 18, M3 exit). In the shared layout every
// Ledger API request carries a token for one user and the node enforces that user's rights (PLAN.md
// section 6.6). This suite proves, on a real network and through the daemon's control API only:
//
//   1. reading as a party without read-as is refused, and the refusal comes back as denied with the
//      node's error code, not as an empty read
//   2. granting read-as makes the same read pass, and revoking it makes it refused again
//   3. submitting as a party without act-as is refused
//   4. granting act-as makes the same submission commit, and revoking it makes it refused again
//   5. a user the validator does not have is refused, with the node's code
//   6. revoking says what stops working and changes nothing until confirmed, and Sandtable's own
//      users cannot be revoked from
//
// Run with `npm run qualify -- permissions`. Needs Docker with about 5 GB free, apps/daemon, and a DAR
// with a template whose only signatory is one party, for the submissions:
//
//   SANDTABLE_QUAL_DAR=/abs/path/app-1.0.0.dar
//   SANDTABLE_QUAL_TEMPLATE='#app:Main:Asset'
//   SANDTABLE_QUAL_CREATE='{"issuer": "{{a}}", "owner": "{{a}}", "name": "qual"}'
//
// "{{a}}" is replaced by the party the suite allocates. Without these, tests 3 and 4 fail and say
// why: a capability is qualified only when every scenario ran.
//
// It allocates one party and creates two users, and adds nothing to the spec. Assumptions about
// upstream that the documents do not settle are marked "Assumes".

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { after, before, test } from "node:test";
import { ADMIN_USER, coreRoutes, type NetworkSnapshot } from "@sandtable/model";
import { deployRoutes, type SubmitResponse } from "@sandtable/feature-deploy/shared";
import { permissionsRoutes, type CheckResponse } from "@sandtable/feature-permissions/shared";
import { ControlApiError } from "@sandtable/testkit";
import { bringUp, waitForNetwork, waitUntil } from "../harness/control.ts";
import { MINUTE, PLAN_TIMEOUT, openSuite, type Suite } from "../harness/suite.ts";

const NETWORK = "qual-perm";
const PORT_BASE = 33000;
const UNIT = "perm-a";
// Assumes: a change of rights applies to requests within this time. The node may cache a user's
// rights; the documents do not say for how long. Each test records how long the change took.
const RIGHTS_APPLY_MS = 60_000;

const env = {
  dar: process.env.SANDTABLE_QUAL_DAR,
  template: process.env.SANDTABLE_QUAL_TEMPLATE,
  create: process.env.SANDTABLE_QUAL_CREATE,
};

const run = Date.now().toString(36);
const alias = `qp${run}`;
const app = `qp-${run}-app`;
let party = "";
let suite: Suite;

const client = () => suite.daemon.client;

before(async () => {
  suite = await openSuite("permissions", { name: NETWORK, portBase: PORT_BASE, validators: [UNIT] });
  const plan = await bringUp(client(), PLAN_TIMEOUT);
  assert.equal(plan.state, "done", JSON.stringify(plan.steps.filter((step) => step.state !== "done")));
  await waitForNetwork(
    client(),
    `${UNIT} to run`,
    (network: NetworkSnapshot) => network.units.some((unit) => unit.id === UNIT && unit.status === "running" && unit.activity === null),
    5 * MINUTE,
  );
  const allocated = await waitUntil(`a party on ${UNIT}`, () => client().call(deployRoutes.allocateParty, { body: { alias, on: UNIT } }), {
    timeoutMs: 2 * MINUTE,
    intervalMs: 5000,
  });
  party = allocated.party.id;
  const created = await client().call(permissionsRoutes.createUser, { body: { id: app, on: UNIT } });
  assert.equal(created.created, true);
  assert.deepEqual(created.user.rights, []);
});

after(async () => {
  await suite?.close();
});

function check(ability: string, user = app): Promise<CheckResponse> {
  return client().call(permissionsRoutes.check, { body: { user, on: UNIT, ability, party, prove: true } });
}

// Asks until the node's answer to the proof read is `outcome`, and returns that answer with how long it took.
async function untilProof(ability: string, outcome: "allowed" | "denied"): Promise<{ answer: CheckResponse; ms: number }> {
  const start = Date.now();
  let last: CheckResponse | null = null;
  try {
    const answer = await waitUntil(
      `the proof of ${ability} to be ${outcome}`,
      async () => {
        last = await check(ability);
        return last.proof?.outcome === outcome ? last : undefined;
      },
      { timeoutMs: RIGHTS_APPLY_MS, intervalMs: 1000 },
    );
    return { answer, ms: Date.now() - start };
  } catch (error) {
    throw new Error(`${String(error)}. Last answer: ${JSON.stringify(last)}`, { cause: error });
  }
}

function assertRefused(answer: CheckResponse): void {
  const read = answer.proof?.steps.at(-1);
  assert.equal(read?.outcome, "denied", JSON.stringify(answer.proof));
  assert.equal(read?.failure?.reason, "unauthorized", JSON.stringify(read));
  // Assumes: the node names its refusal. The canton-client keeps the code of every error body.
  assert.ok(read?.failure?.code, `the refusal carries the node's code: ${JSON.stringify(read)}`);
}

test("reading as a party without read-as is refused, as denied with the node's code", async () => {
  const answer = await check("readAs");
  assert.equal(answer.verdict, "denied");
  assert.equal(answer.userExists, true);
  assert.equal(answer.proof?.steps[0]?.outcome, "allowed", "the user signs in: the ledger end needs no right");
  assertRefused(answer);
  assert.equal(answer.proof?.agrees, true);
});

test("granting read-as lets the user read, and revoking it refuses the read again", async () => {
  const granted = await client().call(permissionsRoutes.grant, { body: { user: app, on: UNIT, rights: `readAs:${party}` } });
  assert.deepEqual(granted.granted, [{ kind: "readAs", party }]);
  const allowed = await untilProof("readAs", "allowed");
  assert.equal(allowed.answer.verdict, "allowed");
  assert.equal(allowed.answer.proof?.agrees, true);
  console.log(`read-as applied after ${allowed.ms} ms`);

  const revoked = await client().call(permissionsRoutes.revoke, { body: { user: app, on: UNIT, rights: `readAs:${party}`, confirm: true } });
  assert.equal(revoked.applied, true);
  assert.deepEqual(revoked.rights, []);
  const denied = await untilProof("readAs", "denied");
  assertRefused(denied.answer);
  console.log(`read-as revocation applied after ${denied.ms} ms`);
});

async function submitAsApp(commandId: string): Promise<SubmitResponse> {
  assert.ok(env.template && env.create, "set SANDTABLE_QUAL_DAR, SANDTABLE_QUAL_TEMPLATE, and SANDTABLE_QUAL_CREATE: submissions need a template");
  return client().call(deployRoutes.submit, {
    body: {
      on: UNIT,
      actAs: party,
      userId: app,
      templateId: env.template,
      arguments: JSON.parse(env.create.replace(/\{\{a\}\}/g, party)) as unknown,
      commandId,
    },
  });
}

test("submitting as a party without act-as is refused", async () => {
  assert.ok(env.dar, "set SANDTABLE_QUAL_DAR: submissions need a DAR on the validator");
  const bytes = await readFile(env.dar);
  const upload = await client().call(deployRoutes.uploadDar, {
    body: { on: [UNIT], content: { fileName: basename(env.dar), base64: bytes.toString("base64") } },
  });
  assert.ok(
    upload.units.every((unit) => unit.outcome === "uploaded"),
    JSON.stringify(upload.units),
  );
  const refused = await submitAsApp(`qp-${run}-refused`);
  assert.equal(refused.outcome, "rejected", JSON.stringify(refused));
  assert.ok(refused.outcome === "rejected" && refused.reason === "unauthorized", JSON.stringify(refused));
  assert.equal(refused.userId, app);
});

test("granting act-as lets the same submission commit, and revoking it refuses it again", async () => {
  await client().call(permissionsRoutes.grant, { body: { user: app, on: UNIT, rights: `actAs:${party}` } });
  const start = Date.now();
  let attempt = 0;
  const committed = await waitUntil(
    "a submission as the party to commit",
    async () => {
      attempt += 1;
      const outcome = await submitAsApp(`qp-${run}-granted-${attempt}`);
      if (outcome.outcome === "rejected" && outcome.reason === "unauthorized") return undefined;
      return outcome;
    },
    { timeoutMs: RIGHTS_APPLY_MS, intervalMs: 1000 },
  );
  assert.equal(committed.outcome, "committed", JSON.stringify(committed));
  console.log(`act-as applied after ${Date.now() - start} ms`);
  const answer = await client().call(permissionsRoutes.check, { body: { user: app, on: UNIT, ability: "actAs", party } });
  assert.equal(answer.verdict, "allowed");

  await client().call(permissionsRoutes.revoke, { body: { user: app, on: UNIT, rights: `actAs:${party}`, confirm: true } });
  const refused = await waitUntil(
    "a submission as the party to be refused",
    async () => {
      attempt += 1;
      const outcome = await submitAsApp(`qp-${run}-revoked-${attempt}`);
      return outcome.outcome === "rejected" && outcome.reason === "unauthorized" ? outcome : undefined;
    },
    { timeoutMs: RIGHTS_APPLY_MS, intervalMs: 1000 },
  );
  assert.equal(refused.outcome, "rejected");
});

test("a user the validator does not have is refused, with the node's code", async () => {
  const answer = await check("readAs", `qp-${run}-ghost`);
  assert.equal(answer.verdict, "denied");
  assert.equal(answer.userExists, false);
  const signIn = answer.proof?.steps[0];
  assert.equal(signIn?.outcome, "denied", JSON.stringify(answer.proof));
  assert.ok(signIn?.failure?.code, JSON.stringify(signIn));
});

test("revoking says what stops working before it runs, and Sandtable's own users are kept", async () => {
  await client().call(permissionsRoutes.grant, { body: { user: app, on: UNIT, rights: `readAs:${party}` } });
  const preview = await client().call(permissionsRoutes.revoke, { body: { user: app, on: UNIT, rights: `readAs:${party}` } });
  assert.equal(preview.applied, false);
  assert.ok(preview.stopsWorking.length > 0);
  const users = await client().call(permissionsRoutes.users, { query: { unit: UNIT } });
  const unit = users.units[0];
  assert.ok(unit?.status === "ok", JSON.stringify(unit));
  assert.deepEqual(
    unit.users.find((user) => user.id === app)?.rights.map((view) => view.right),
    [{ kind: "readAs", party }],
  );
  await assert.rejects(
    client().call(permissionsRoutes.revoke, { body: { user: ADMIN_USER, on: UNIT, rights: "participantAdmin", confirm: true } }),
    (error: unknown) => error instanceof ControlApiError && error.code === "invalid-request",
  );
  const network = await client().call(coreRoutes.network);
  assert.ok(
    network.units.some((entry) => entry.id === UNIT && entry.status === "running"),
    "the validator still runs",
  );
  const stillAdmin = await client().call(permissionsRoutes.check, { body: { user: ADMIN_USER, on: UNIT, ability: "participantAdmin", prove: true } });
  assert.equal(stillAdmin.proof?.outcome, "allowed");
});

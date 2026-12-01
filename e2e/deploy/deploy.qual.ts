// Qualification of the deploy feature against a running daemon and network: the deploy part of the
// ledger suite (PLAN.md section 16). Not part of `npm test`, and it needs Docker and a network that
// is up. It only adds: a DAR, parties, a user without rights, and contracts. It writes nothing into
// the spec (adding to the spec is previewed only) and deletes nothing.
//
//   SANDTABLE_URL=http://127.0.0.1:<port> SANDTABLE_TOKEN=<session token> \
//   SANDTABLE_QUAL_DAR=/abs/path/app-1.0.0.dar \
//   node --test e2e/deploy/deploy.qual.ts
//
// With a template from that DAR, it also submits. "{{a}}" and "{{b}}" in the JSON are replaced by
// the two parties it allocates, on the first and second validator:
//
//   SANDTABLE_QUAL_TEMPLATE='#app:Main:Asset'
//   SANDTABLE_QUAL_CREATE='{"issuer": "{{a}}", "owner": "{{a}}", "name": "qual"}'
//   SANDTABLE_QUAL_CHOICE=Give SANDTABLE_QUAL_CHOICE_ARG='{"newOwner": "{{b}}"}'

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { before, describe, test } from "node:test";
import { coreRoutes, pathOf, TOKEN_HEADER, tokenHeaderValue, type NetworkSnapshot, type RouteDef } from "@sandtable/model";
import { deployRoutes, type AdoptResponse, type PartyListResponse, type SubmitResponse, type UploadDarResponse } from "@sandtable/feature-deploy/shared";

const env = {
  url: process.env.SANDTABLE_URL,
  token: process.env.SANDTABLE_TOKEN,
  dar: process.env.SANDTABLE_QUAL_DAR,
  template: process.env.SANDTABLE_QUAL_TEMPLATE,
  create: process.env.SANDTABLE_QUAL_CREATE,
  choice: process.env.SANDTABLE_QUAL_CHOICE,
  choiceArg: process.env.SANDTABLE_QUAL_CHOICE_ARG,
};
const ready = env.url !== undefined && env.token !== undefined && env.dar !== undefined;

async function call<Params, Body, Response>(
  route: RouteDef<Params, Body, Response>,
  input: { params?: Record<string, string>; body?: Body } = {},
): Promise<Response> {
  const response = await fetch(`${env.url}${pathOf(route, input.params)}`, {
    method: route.method,
    headers: { [TOKEN_HEADER]: tokenHeaderValue(env.token ?? ""), "Content-Type": "application/json" },
    body: input.body === undefined ? null : JSON.stringify(input.body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${route.method} ${route.path}: ${response.status} ${text}`);
  return JSON.parse(text) as Response;
}

function fill(template: string, parties: Record<string, string>): unknown {
  return JSON.parse(template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => parties[name] ?? `{{${name}}}`));
}

async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean, seconds = 60): Promise<T> {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

describe("deploy qualification", { skip: ready ? false : "set SANDTABLE_URL, SANDTABLE_TOKEN, and SANDTABLE_QUAL_DAR" }, () => {
  const run = Date.now().toString(36);
  const aliases = { a: `qa${run}a`, b: `qa${run}b` };
  const parties: Record<string, string> = {};
  let units: string[] = [];
  let sha256 = "";

  before(async () => {
    const network = await call<Record<string, never>, undefined, NetworkSnapshot>(coreRoutes.network);
    units = network.units.filter((unit) => unit.kind === "validator" && unit.status === "running").map((unit) => unit.id);
    assert.ok(units.length >= 2, `two running validators are needed, found ${units.join(", ") || "none"}`);
    units = units.slice(0, 2);
  });

  test("a DAR uploads to two validators and every package is vetted", async () => {
    const bytes = await readFile(env.dar ?? "");
    const result = await call<Record<string, never>, unknown, UploadDarResponse>(deployRoutes.uploadDar, {
      body: { on: units, content: { fileName: basename(env.dar ?? ""), base64: bytes.toString("base64") } },
    });
    sha256 = result.dar.sha256;
    for (const unit of result.units) {
      assert.equal(unit.outcome, "uploaded", JSON.stringify(unit));
      if (unit.outcome !== "uploaded") continue;
      assert.ok(unit.vetting !== null, unit.vettingUnknown ?? "vetting unknown");
    }
    const list = await eventually(
      () => call(deployRoutes.dars),
      (value) =>
        value.dars.some((row) => row.sha256 === sha256 && row.units.filter((cell) => units.includes(cell.unit)).every((cell) => cell.onNode === "yes")),
    );
    const row = list.dars.find((candidate) => candidate.sha256 === sha256);
    assert.ok(row, "the DAR is listed");
    for (const unit of units) assert.equal(row.units.find((cell) => cell.unit === unit)?.onNode, "yes", `${unit} lists the main package`);
  });

  test("uploading the same DAR again changes nothing", async () => {
    const bytes = await readFile(env.dar ?? "");
    const again = await call<Record<string, never>, unknown, UploadDarResponse>(deployRoutes.uploadDar, {
      body: { on: units, content: { fileName: basename(env.dar ?? ""), base64: bytes.toString("base64") } },
    });
    for (const unit of again.units) assert.ok(unit.outcome === "uploaded" && (unit.added === null || unit.added.length === 0), JSON.stringify(unit));
  });

  test("parties are allocated with their alias as hint, once", async () => {
    const [first, second] = units;
    for (const [key, unit] of [
      ["a", first],
      ["b", second],
    ] as const) {
      const made = await call(deployRoutes.allocateParty, { body: { alias: aliases[key], on: unit ?? "" } });
      assert.equal(made.created, true);
      assert.ok(made.party.id.startsWith(`${aliases[key]}::`), made.party.id);
      parties[key] = made.party.id;
      const again = await call(deployRoutes.allocateParty, { body: { alias: aliases[key], on: unit ?? "" } });
      assert.equal(again.created, false);
      assert.equal(again.party.id, made.party.id);
    }
    const list = await call<Record<string, never>, undefined, PartyListResponse>(deployRoutes.parties);
    const hosted = list.units.find((unit) => unit.unit === first);
    assert.ok(hosted?.status === "ok");
    const row = hosted.parties.find((party) => party.id === parties.a);
    assert.equal(row?.inSpec, false);
    assert.equal(row?.adoptable, true);
  });

  test("adding a party to the spec is previewed as one adopt-party change, and nothing is written", async () => {
    const preview = await call<Record<string, never>, unknown, AdoptResponse>(deployRoutes.adopt, {
      body: { kind: "party", id: parties.a, on: units[0], preview: true },
    });
    assert.deepEqual(preview.changes, [{ op: "adopt-party", party: { alias: aliases.a, on: units[0] } }]);
    assert.equal(preview.plan, null);
  });

  test("a create commits, and the same command id returns the same transaction", { skip: env.template === undefined || env.create === undefined }, async () => {
    const body = {
      on: units[0] ?? "",
      actAs: parties.a ?? "",
      templateId: env.template ?? "",
      arguments: fill(env.create ?? "{}", parties),
      commandId: `qa-${run}-create`,
    };
    const first = await call<Record<string, never>, unknown, SubmitResponse>(deployRoutes.submit, { body });
    assert.equal(first.outcome, "committed", JSON.stringify(first));
    const again = await call<Record<string, never>, unknown, SubmitResponse>(deployRoutes.submit, { body });
    assert.ok(first.outcome === "committed" && again.outcome === "committed");
    assert.equal(again.update.header.updateId, first.update.header.updateId);

    if (env.choice !== undefined) {
      const created = first.update.events.find((event) => event.kind === "created");
      assert.ok(created, "the create produced a contract");
      const exercised = await call<Record<string, never>, unknown, SubmitResponse>(deployRoutes.submit, {
        body: {
          on: units[0],
          actAs: parties.a,
          templateId: env.template,
          contractId: created.contractId,
          choice: env.choice,
          arguments: fill(env.choiceArg ?? "{}", parties),
        },
      });
      assert.equal(exercised.outcome, "committed", JSON.stringify(exercised));
    }
  });

  test("a user without rights is refused, and the refusal is the answer", { skip: env.template === undefined }, async () => {
    const user = `qa-${run}-nobody`;
    const created = await call(deployRoutes.createUser, { body: { id: user, on: units[0] ?? "" } });
    assert.deepEqual(created.user.rights, []);
    const refused = await call<Record<string, never>, unknown, SubmitResponse>(deployRoutes.submit, {
      body: { on: units[0], actAs: parties.a, userId: user, templateId: env.template, arguments: fill(env.create ?? "{}", parties) },
    });
    assert.equal(refused.outcome, "rejected", JSON.stringify(refused));
    assert.ok(refused.outcome === "rejected" && refused.reason === "unauthorized", JSON.stringify(refused));
  });

  test("arguments the template cannot take are rejected by the node with its reason", { skip: env.template === undefined }, async () => {
    const refused = await call<Record<string, never>, unknown, SubmitResponse>(deployRoutes.submit, {
      body: { on: units[0], actAs: parties.a, templateId: env.template, arguments: { notAField: true } },
    });
    assert.ok(refused.outcome === "rejected" && refused.message.length > 0, JSON.stringify(refused));
  });
});

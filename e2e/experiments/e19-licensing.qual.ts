// Experiment E19 (PLAN.md section 18, phase A0): "what CN Quickstart's licensing app needs in
// shared-secret mode". Phase A5 makes the licensing app Sandtable's advanced example, configured only
// in its own folder. This experiment checks the table of what it needs (NEEDS in e19-licensing.ts,
// read from Quickstart's repository at a recorded commit) against the qual-a0 network, and says per
// need: "provided", "provided differently: how", or "missing: what A5 must add".
//
// qual-a0 stands in for Quickstart's two validators: bank-a is the app provider's, bank-b the app
// user's. Questions, in order:
//   1. source             what was read, and, when SANDTABLE_QUAL_QUICKSTART names a local checkout
//                         of CN Quickstart, whether that checkout confirms every source line
//   2. endpoints          the endpoints it uses exist in /api/env and answer with Sandtable's tokens:
//                         gRPC Ledger API, JSON API, the validator's scan proxy, Scan's registry
//   3. parties-users      the onboarding path it uses works: ledger-api-user's primary party is the
//                         operator party, users created and granted rights in Quickstart's request
//                         shapes, a DAR uploaded with POST /v2/packages, tokens of the same shape
//   4. dars               the Splice packages the licensing DAR depends on are vetted on both validators
//   5. install-request    create-app-install-request's exact request body, as the user validator's
//                         wallet user, accepted by the pinned JSON Ledger API
//   6. table              every need with its verdict, and the list of what A5 must add
//
// Starts nothing and downloads nothing. Writes to the ledger: two users (e19-<run>-backend and
// e19-<run>-pqs on bank-a, with rights for issuer), an upload of the hello DAR bank-a already has,
// and up to two hello Tokens on bank-b. About 2 minutes once qual-a0 is up.
//
// Run alone with SANDTABLE_QUAL_STACK=splice-0.10.3 node --test e2e/experiments/e19-licensing.qual.ts,
// or with the others through npm run qualify -- experiments. Add SANDTABLE_QUAL_QUICKSTART=<checkout>
// to confirm the table against a local checkout; its path is never written into a finding.
//
// Sources: those in e19-licensing.ts; the token metadata and scan-proxy OpenAPI documents on
// docs.canton.network (GET /registry/metadata/v1/info -> { adminId, supportedApis },
// GET /v0/scan-proxy/dso-party-id -> { dso_party_id }); the ledger-api protos of the pinned stack
// (com.daml.ledger.api.v2.StateService/GetLedgerEnd and VersionService/GetLedgerApiVersion take empty
// requests).
//
// Assumes, for what nothing has checked yet:
//   - Each validator's wallet user (its unit id) can act as the validator's operator party, as
//     LocalNet's app-user can for its validator. If not, install-request records the refusal.
//   - Uploading a DAR the participant already has again changes nothing. The upload is of the hello
//     DAR, which bank-a was seeded with.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { openA0Network, A0_TEMPLATES, A0_UNITS, A0_USERS, type A0Network } from "./network.ts";
import { brief, couldNotAnswer, field, grpcEmptyCall, GRPC_STATUS, http, jwtShape, runId, stringField, type QuestionResult } from "./services-http.ts";
import { validatorBase, VALIDATOR_PATHS } from "./e17-wallet.ts";
import {
  CHECKS,
  confirmSources,
  countVerdicts,
  currentSubmit,
  missingList,
  missingPackages,
  NEEDS,
  QUICKSTART,
  quickstartCreateUser,
  quickstartGrantRights,
  quickstartSubmit,
  REQUIRED_SPLICE_PACKAGES,
  verdictOf,
  verdictText,
  vettedByUnit,
  type CheckId,
  type Observation,
  type Row,
  type Verdict,
} from "./e19-licensing.ts";

const EXPERIMENT = "E19";
const run = runId();
const PROVIDER = A0_UNITS.a;
const USER = A0_UNITS.b;
const LEDGER_END = "/com.daml.ledger.api.v2.StateService/GetLedgerEnd";

let net: A0Network;
const observations: Partial<Record<CheckId, Observation>> = {};

before(async () => {
  net = await openA0Network(EXPERIMENT);
});

after(async () => {
  await net?.close();
});

function question(id: string, asked: string, body: () => Promise<QuestionResult>): void {
  test(`${id}: ${asked}`, async () => {
    let result: QuestionResult;
    try {
      result = await body();
    } catch (error) {
      result = couldNotAnswer(error);
    }
    await net.record({ question: id, asked, answer: result.answer, resolved: result.resolved, evidence: result.evidence });
    assert.ok(result.resolved, result.answer);
  });
}

const jsonApi = (unit: string): string => net.endpoint(unit, "json-api").address.replace(/\/+$/, "");
const validator = (unit: string): string => validatorBase(net.endpoint(unit, "validator-api").address);
const admin = (unit: string): string => net.unit(unit).adminToken;

function observe(check: CheckId, ok: boolean | null, detail: string, evidence?: unknown, instead?: Verdict): Observation {
  const observation: Observation = { ok, detail, ...(evidence === undefined ? {} : { evidence }), ...(instead === undefined ? {} : { instead }) };
  observations[check] = observation;
  return observation;
}

// The rows a question decides, with their verdicts so far.
function rowsFor(checks: readonly CheckId[]): Row[] {
  return NEEDS.filter((need) => need.check !== null && checks.includes(need.check)).map((need) => verdictOf(need, observations));
}

function summary(rows: readonly Row[]): string {
  return rows.map((row) => `${row.id}: ${verdictText(row.verdict)}`).join("; ");
}

// ---- 1. source ------------------------------------------------------------------------------

question("source", "What was read from CN Quickstart, and does a local checkout confirm it?", async () => {
  const checkout = process.env[QUICKSTART.checkoutEnv]?.trim();
  const files = [...new Set(NEEDS.flatMap((need) => need.sources.map((source) => source.file)))].sort();
  if (!checkout) {
    return {
      resolved: true,
      answer:
        `The table has ${NEEDS.length} needs, read from ${QUICKSTART.repository} at commit ${QUICKSTART.commit} over the web, from ${files.length} files. ` +
        `No local checkout was named (${QUICKSTART.checkoutEnv}), so it was not confirmed against one.`,
      evidence: { commit: QUICKSTART.commit, files },
    };
  }
  const root = resolve(checkout);
  const confirmed = await confirmSources(async (file) => {
    try {
      return await readFile(join(root, file), "utf8");
    } catch {
      return null;
    }
  });
  const total = confirmed.confirmed + confirmed.mismatched.length;
  return {
    resolved: true,
    answer:
      `A local checkout of CN Quickstart confirms ${confirmed.confirmed} of ${total} source lines of the table${confirmed.absent.length > 0 ? `; ${confirmed.absent.length} files are not in it` : ""}. ` +
      `${confirmed.mismatched.length + confirmed.absent.length === 0 ? "The checkout agrees with the commit read." : "Where it differs, the checkout is at another commit or the table needs updating: see the evidence."}`,
    evidence: { commit: QUICKSTART.commit, mismatched: confirmed.mismatched, absent: confirmed.absent },
  };
});

// ---- 2. endpoints ---------------------------------------------------------------------------

question("endpoints", "Do the endpoints the licensing app uses exist in Sandtable's env and answer with Sandtable's tokens?", async () => {
  // JSON API on both validators, as ledger-api-user (Quickstart's onboarding token).
  const json: Record<string, number> = {};
  for (const unit of [PROVIDER, USER]) json[unit] = (await http(`${jsonApi(unit)}/v2/users/ledger-api-user`, { token: admin(unit) })).status;
  observe(
    CHECKS.jsonApi,
    Object.values(json).every((status) => status === 200),
    `GET /v2/users/ledger-api-user as ledger-api-user: ${JSON.stringify(json)}`,
  );

  // gRPC Ledger API of the provider, as a user acting for a seeded party (the backend's stand-in).
  const ledger = net.endpoint(PROVIDER, "ledger-api").address;
  const withToken = await grpcEmptyCall(ledger, LEDGER_END, await net.token(A0_USERS.issuer, PROVIDER));
  const without = await grpcEmptyCall(ledger, LEDGER_END, null);
  observe(
    CHECKS.grpcLedger,
    withToken.grpcStatus === GRPC_STATUS.ok,
    `GetLedgerEnd at ${ledger}: grpc-status ${withToken.grpcStatus ?? withToken.error} with issuer-app's token, ${without.grpcStatus ?? without.error} without one`,
  );

  // The user validator's scan proxy, as its wallet user (its unit id on Sandtable, app-user on LocalNet).
  const dso = await http(`${validator(USER)}${VALIDATOR_PATHS.dsoPartyId}`, { token: await net.token(USER, USER) });
  const dsoParty = stringField(dso.json, "dso_party_id");
  observe(
    CHECKS.scanProxy,
    dso.status === 200 && dsoParty !== null,
    `GET /api/validator${VALIDATOR_PATHS.dsoPartyId} on ${USER} as wallet user ${USER}: ${brief(dso, 120)}`,
  );

  // Scan's token standard registry, which the backend reaches as REGISTRY_BASE_URI.
  const scan = net.endpoint(A0_UNITS.sv, "scan-api").address.replace(/\/+$/, "");
  const info = await http(`${scan}/registry/metadata/v1/info`);
  const adminId = stringField(info.json, "adminId");
  observe(
    CHECKS.scanRegistry,
    info.status === 200 && adminId !== null,
    `GET /registry/metadata/v1/info on the SV's scan-api: ${info.status}, adminId ${adminId === null ? "missing" : adminId === dsoParty ? "is the DSO party" : "present"}`,
  );

  // Everything the backend and PQS take from the network, in /api/env.
  const wanted: [string, string][] = [
    [PROVIDER, "ledger-api"],
    [PROVIDER, "json-api"],
    [USER, "json-api"],
    [USER, "validator-api"],
    [A0_UNITS.sv, "scan-api"],
  ];
  const absent = wanted.filter(([unit, name]) => !net.unit(unit).endpoints.some((endpoint) => endpoint.name === name)).map(([unit, name]) => `${unit} ${name}`);
  observe(
    CHECKS.envValues,
    absent.length === 0 && net.env.audience.length > 0,
    absent.length === 0 ? `all ${wanted.length} endpoints and the audience are in /api/env` : `not in /api/env: ${absent.join(", ")}`,
  );

  const rows = rowsFor([CHECKS.jsonApi, CHECKS.grpcLedger, CHECKS.scanProxy, CHECKS.scanRegistry, CHECKS.envValues]);
  const ran = [CHECKS.jsonApi, CHECKS.grpcLedger, CHECKS.scanProxy, CHECKS.scanRegistry].map((check) => observations[check]);
  return {
    // A refusal is an answer; nothing answering at all is not.
    resolved: Object.values(json).every((status) => status !== 0),
    answer: `${ran.map((observation) => observation?.detail).join(". ")}. ${summary(rows.filter((row) => row.kind === "endpoint"))}.`,
    evidence: { observations: { ...observations }, rows },
  };
});

// ---- 3. parties-users -----------------------------------------------------------------------

question("parties-users", "Does the onboarding path the licensing app uses work on Sandtable's validators?", async () => {
  // APP_PROVIDER_PARTY and APP_USER_PARTY are ledger-api-user's primary party on each participant.
  const primary: Record<string, { primaryParty: string | null; operator: string | null }> = {};
  for (const unit of [PROVIDER, USER]) {
    const user = await http(`${jsonApi(unit)}/v2/users/ledger-api-user`, { token: admin(unit) });
    const operator = await http(`${validator(unit)}${VALIDATOR_PATHS.validatorUser}`);
    primary[unit] = { primaryParty: stringField(field(user.json, "user"), "primaryParty"), operator: stringField(operator.json, "party_id") };
  }
  const same = Object.values(primary).every((entry) => entry.primaryParty !== null && entry.primaryParty === entry.operator);
  observe(
    CHECKS.operatorPrimaryParty,
    same,
    same
      ? "ledger-api-user's primary party is the operator party on both validators"
      : `ledger-api-user's primary party vs the operator party: ${JSON.stringify(primary)}`,
  );

  // Quickstart deletes participant_admin on first run. Only read here.
  const participantAdmin = await http(`${jsonApi(PROVIDER)}/v2/users/participant_admin`, { token: admin(PROVIDER) });
  observe(
    CHECKS.participantAdmin,
    true,
    `participant_admin on ${PROVIDER}: ${participantAdmin.status === 200 ? "exists" : `answers ${participantAdmin.status}`}; Sandtable acts as ledger-api-user`,
  );

  // Users and rights in Quickstart's request shapes, then a token for each used on the gRPC API, and a
  // DAR upload with POST /v2/packages.
  const issuer = net.unit(PROVIDER).parties.issuer;
  if (issuer === undefined) throw new Error(`${PROVIDER} has no issuer party`);
  const steps: Record<string, unknown> = {};
  let allOk = true;
  for (const [suffix, rights] of [
    ["backend", ["ReadAs", "ActAs"]],
    ["pqs", ["ReadAs"]],
  ] as const) {
    const userId = `e19-${run}-${suffix}`;
    const created = await http(`${jsonApi(PROVIDER)}/v2/users`, { token: admin(PROVIDER), body: quickstartCreateUser(userId, userId, "") });
    const granted = await http(`${jsonApi(PROVIDER)}/v2/users/${userId}/rights`, {
      token: admin(PROVIDER),
      body: quickstartGrantRights(userId, issuer, rights),
    });
    const grpc = await grpcEmptyCall(net.endpoint(PROVIDER, "ledger-api").address, LEDGER_END, await net.token(userId, PROVIDER));
    steps[suffix] = { create: brief(created, 120), grant: brief(granted, 120), ledgerEnd: grpc.grpcStatus ?? grpc.error };
    allOk &&= created.status === 200 && granted.status === 200 && grpc.grpcStatus === GRPC_STATUS.ok;
  }
  // The DAR the hello example seeds, by the path its spec gives.
  const spec = JSON.parse(await readFile(join(net.exampleDir, "sandtable.json"), "utf8")) as { seed?: { dars?: { path: string }[] } };
  const darPath = spec.seed?.dars?.[0]?.path;
  if (darPath === undefined) throw new Error("the hello example's spec names no DAR");
  const dar = await readFile(resolve(net.exampleDir, darPath));
  const upload = await fetch(`${jsonApi(PROVIDER)}/v2/packages`, {
    method: "POST",
    headers: { authorization: `Bearer ${admin(PROVIDER)}`, "content-type": "application/octet-stream" },
    body: dar,
    signal: AbortSignal.timeout(120_000),
  }).then(
    async (response) => ({ status: response.status, text: await response.text() }),
    (error: unknown) => ({ status: 0, text: String(error) }),
  );
  steps.uploadDar = brief(upload, 120);
  allOk &&= upload.status === 200;
  observe(
    CHECKS.onboardingPath,
    allOk,
    allOk
      ? "users created and granted rights in Quickstart's shapes, their tokens accepted, and a DAR uploaded with POST /v2/packages"
      : `a step failed: ${JSON.stringify(steps)}`,
    steps,
  );

  // Tokens: the shape Quickstart's jwt-cli signs, {sub, aud} with HS256.
  const shape = jwtShape(await net.token(A0_USERS.issuer, PROVIDER));
  const tokenOk = shape !== null && shape.alg === "HS256" && shape.claims.join(",") === "aud,sub" && shape.aud === "https://canton.network.global";
  observe(
    CHECKS.jwtShape,
    tokenOk,
    `Sandtable's token: ${JSON.stringify(shape)}; Quickstart's: {"alg":"HS256","claims":["aud","sub"],"aud":"https://canton.network.global"}`,
  );

  const rows = rowsFor([CHECKS.operatorPrimaryParty, CHECKS.participantAdmin, CHECKS.onboardingPath, CHECKS.jwtShape]);
  return {
    resolved: true,
    answer: `${observations[CHECKS.operatorPrimaryParty]?.detail}. ${observations[CHECKS.onboardingPath]?.detail}. ${observations[CHECKS.jwtShape]?.detail}. ${summary(rows)}.`,
    evidence: { primary, steps, rows },
  };
});

// ---- 4. dars --------------------------------------------------------------------------------

question("dars", "Are the Splice packages the licensing DAR depends on vetted on both validators?", async () => {
  const list = await http(`${jsonApi(PROVIDER)}/v2/package-vetting/list`, { token: admin(PROVIDER), body: {}, timeoutMs: 60_000 });
  if (list.status !== 200) {
    observe(CHECKS.vetted, null, `POST /v2/package-vetting/list answered ${brief(list, 160)}`);
    return { resolved: false, answer: `The vetting list could not be read: ${brief(list, 200)}.` };
  }
  const vetted = vettedByUnit(list.json, [PROVIDER, USER]);
  const missing = Object.fromEntries(Object.entries(vetted).map(([unit, names]) => [unit, missingPackages(names)]));
  const ok = Object.values(missing).every((names) => names.length === 0);
  observe(
    CHECKS.vetted,
    ok,
    ok ? `all ${REQUIRED_SPLICE_PACKAGES.length} token API packages vetted on ${PROVIDER} and ${USER}` : `not vetted: ${JSON.stringify(missing)}`,
  );
  const versions = (unit: string, prefix: string): string[] => [...(vetted[unit] ?? [])].filter((key) => key.startsWith(prefix)).sort();
  return {
    resolved: true,
    answer:
      `${observations[CHECKS.vetted]?.detail}. ` +
      `For reference, ${PROVIDER} vets splice-amulet ${versions(PROVIDER, "splice-amulet@").join(", ") || "none"} and splice-wallet-payments ${versions(PROVIDER, "splice-wallet-payments@").join(", ") || "none"} (Quickstart's test DARs are 0.1.14; the app does not need them). ` +
      `${ok ? "So the licensing DAR can be uploaded to Sandtable's validators as it is." : "So A5 must vet the missing packages before the licensing DAR can be used."}`,
    evidence: { missing, standardApis: Object.fromEntries(Object.keys(vetted).map((unit) => [unit, versions(unit, "splice-api-token-")])) },
  };
});

// ---- 5. install-request ---------------------------------------------------------------------

question(
  "install-request",
  "Does the pinned JSON Ledger API accept create-app-install-request's exact request, as the user validator's wallet user?",
  async () => {
    const walletUser = USER;
    const operator = stringField((await http(`${validator(USER)}${VALIDATOR_PATHS.validatorUser}`)).json, "party_id");
    const bob = net.unit(USER).parties.bob;
    if (operator === null || bob === undefined) throw new Error(`${USER}'s operator party or bob is unknown`);
    const rights = await http(`${jsonApi(USER)}/v2/users/${walletUser}/rights`, { token: admin(USER) });
    const token = await net.token(walletUser, USER);
    // A hello Token stands in for AppInstallRequest, which needs the licensing DAR: signed by the user
    // validator's operator party, as the install request is by the app user's party.
    const createArguments = { issuer: operator, owner: bob, description: `E19 ${run}` };
    const legacy = await http(`${jsonApi(USER)}/v2/commands/submit-and-wait`, {
      token,
      body: quickstartSubmit({ templateId: A0_TEMPLATES.token, createArguments, applicationId: walletUser, commandId: `e19-${run}-legacy`, party: operator }),
      timeoutMs: 60_000,
    });
    const current = await http(`${jsonApi(USER)}/v2/commands/submit-and-wait`, {
      token,
      body: currentSubmit({
        templateId: A0_TEMPLATES.token,
        createArguments: { ...createArguments, description: `E19 ${run} current` },
        userId: walletUser,
        commandId: `e19-${run}-current`,
        party: operator,
      }),
      timeoutMs: 60_000,
    });
    observe(
      CHECKS.submitShape,
      legacy.status === 200,
      legacy.status === 200
        ? "Quickstart's body was accepted as it is"
        : `Quickstart's body answered ${brief(legacy, 200)}; the same command with userId and no domainId answered ${current.status}`,
      undefined,
      current.status === 200
        ? {
            status: "provided differently",
            how: "the pinned JSON Ledger API takes the command with userId and without domainId, so the example's install request must use those field names",
          }
        : undefined,
    );
    const need = NEEDS.find((entry) => entry.id === "app-install-request");
    if (need === undefined) throw new Error("the table has no app-install-request need");
    const row = verdictOf(need, observations);
    return {
      resolved: legacy.status !== 0,
      answer:
        `As wallet user ${walletUser} acting as ${USER}'s operator party, POST /v2/commands/submit-and-wait with Quickstart's fields (applicationId, workflowId, submissionId, domainId "", deduplicationPeriod Empty) answered ${legacy.status}, ` +
        `and with the pinned API's field names (userId, no domainId) ${current.status}. ` +
        `${legacy.status === 200 ? "So the install request works on Sandtable as Quickstart sends it." : current.status === 200 ? "So the example must send userId instead of applicationId and drop domainId on this stack." : "So the wallet user cannot submit for the operator party here; the example must submit as a user with that right."} ` +
        `Verdict: ${verdictText(row.verdict)}.`,
      evidence: { walletUserRights: brief(rights, 300), legacy: brief(legacy), current: brief(current) },
    };
  },
);

// ---- 6. table -------------------------------------------------------------------------------

question("table", "Per need of the licensing app: provided, provided differently, or missing?", async () => {
  // The wallet UI for the user's validator: the env lists none for a generated validator (E17).
  const hasUi = net.unit(USER).endpoints.some((endpoint) => endpoint.name === "web-ui");
  observe(CHECKS.walletUi, hasUi, hasUi ? `${USER} publishes a web-ui endpoint` : `${USER} publishes no web UI; only the SV's wallet UI is served (E17)`);
  const rows = NEEDS.map((need) => verdictOf(need, observations));
  const counts = countVerdicts(rows);
  const notChecked = rows.filter((row) => row.checked?.startsWith("not checked")).map((row) => row.id);
  return {
    resolved: notChecked.length === 0,
    answer:
      `Of ${rows.length} needs, ${counts.provided} are provided, ${counts["provided differently"]} are provided differently, and ${counts.missing} are missing. ` +
      `A5 must add: ${missingList(rows).join("; ")}.` +
      (notChecked.length > 0 ? ` Not checked live: ${notChecked.join(", ")}.` : ""),
    evidence: { counts, rows: rows.map((row) => ({ id: row.id, kind: row.kind, verdict: verdictText(row.verdict), checked: row.checked })) },
  };
});

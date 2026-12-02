// Experiment E17 (PLAN.md section 18, phase A0): "a wallet UI and wallet API per generated
// validator, and funding parties with Canton Coin". It decides how phase A5 gives apps that charge a
// wallet: which wallet API calls work with Sandtable's tokens, what onboarding a seeded user to a
// wallet takes, and whether a wallet UI per validator needs anything beyond a proxy.
//
// Runs on the shared qual-a0 network (network.ts): bank-a hosts alice (user alice-app), bank-b hosts
// bob (user bob-app). Questions, in order:
//
//   1. layout            what each generated validator runs and publishes for wallets today
//   2. seeded-user-status what the wallet API answers for alice-app and bob-app before onboarding
//   3. onboard           what onboarding a seeded user to a validator's wallet takes
//   4. tap               funding alice with Canton Coin (a DevNet tap) and reading the balance back
//   5. transfer-offer    a transfer offer from alice (bank-a) to bob (bank-b), accepted by bob
//   6. token-transfer    the same through the wallet's token-standard transfer endpoints
//   7. wallet-ui         a wallet UI for bank-a: through a proxy in front of the SV's wallet UI, and
//                        from the stack's wallet-web-ui image run as a throwaway container
//
// Starts: one throwaway container, st-qual-a0-e17-wallet-ui, from the stack's wallet-web-ui image,
// only if that image is local (the shared layout runs it for the SV, so it is whenever qual-a0 ran),
// with --pull never, about 20 MB of memory, removed at the end. Downloads nothing. Writes to the
// ledger: two onboarded wallet users, a tap of 1000 to alice, transfers of 10 and 5 to bob. About 5
// to 10 minutes once qual-a0 is up.
//
// Run alone with SANDTABLE_QUAL_STACK=splice-0.10.3 node --test e2e/experiments/e17-wallet.qual.ts,
// or with the others through npm run qualify -- experiments.
//
// Sources: the Splice OpenAPI documents and the wallet-web-ui image files at the pinned tag (listed in
// e17-wallet.ts); upstream's localnet/compose.yaml, conf/nginx/sv.conf, env/common.env and
// env/sv-auth-on.env from the stack's cache; units/validator/src/config.ts (each validator's wallet
// user is its unit id); layouts/shared/src/upstream.ts (the services the shared layout runs);
// docs/spike-findings.md F19 (E6 tapped and offered through bank-a's wallet user).
//
// Assumes, for what nothing has checked yet:
//   - the validator app answers its admin endpoints for a token whose subject is ledger-api-user, the
//     validator's `ledger-api-user` (units/validator/src/config.ts). If not, `onboard` records the
//     refusal and the questions after it cannot be asked.
//   - onboarding a user that already exists with the same primary party succeeds. If not, `onboard`
//     records the error, which is itself what A5 needs to know.
//   - a transfer offer is completed by the sender's wallet automation within three minutes of being
//     accepted. If not, the answer says how far it got.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { freePort } from "../harness/faults.ts";
import { openA0Network, A0_NETWORK, A0_UNITS, A0_USERS, type A0Network } from "./network.ts";
import { imageInfo, readStack, removeThrowaway, runThrowaway, servicesOfNetwork, stackImage, throwawayName, dockerServerVersion } from "./services-docker.ts";
import {
  brief,
  couldNotAnswer,
  field,
  getWithHost,
  http,
  poll,
  runId,
  seconds,
  startProxy,
  stringField,
  type HttpAnswer,
  type QuestionResult,
  type RunningProxy,
} from "./services-http.ts";
import {
  findByMarker,
  onboardUserRequest,
  parseBalance,
  parseContracts,
  parseOfferStatus,
  parseUserStatus,
  parseWalletConfig,
  tapRequest,
  tokenStandardTransferRequest,
  transferInstructionOutcome,
  transferOfferRequest,
  validatorBase,
  VALIDATOR_PATHS,
  WALLET_PATHS,
  WALLET_UI_HOST,
  WALLET_UI_PORT,
  walletConfigProblems,
  walletUiEnv,
  type Balance,
  type UserStatus,
} from "./e17-wallet.ts";

const EXPERIMENT = "E17";
const MINUTE = 60_000;
const run = runId();
const UI_CONTAINER = throwawayName(EXPERIMENT, "wallet-ui");

let net: A0Network;
const proxies: RunningProxy[] = [];
// What the questions after `onboard` need to know.
const state = { aliceWallet: false, bobWallet: false, aliceFunded: false };

before(async () => {
  net = await openA0Network(EXPERIMENT);
});

after(async () => {
  for (const proxy of proxies) await proxy.close();
  await removeThrowaway(UI_CONTAINER);
  await net?.close();
});

// One test per question: it records a finding whatever the answer is, and fails only when the
// question could not be answered.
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

// ---- The network's addresses and tokens ----------------------------------------------------------

const wallet = (unit: string): string => validatorBase(net.endpoint(unit, "validator-api").address);
const jsonApi = (unit: string): string => net.endpoint(unit, "json-api").address.replace(/\/+$/, "");
const adminToken = (unit: string): string => net.unit(unit).adminToken;
const party = (unit: string, alias: string): string => {
  const id = net.unit(unit).parties[alias];
  if (id === undefined) throw new Error(`${unit} has no party ${alias}`);
  return id;
};

async function statusOf(unit: string, token: string): Promise<{ answer: HttpAnswer; status: UserStatus | null }> {
  const answer = await http(`${wallet(unit)}${WALLET_PATHS.userStatus}`, { token });
  return { answer, status: answer.status === 200 ? parseUserStatus(answer.json) : null };
}

async function balanceOf(unit: string, token: string): Promise<Balance | null> {
  const answer = await http(`${wallet(unit)}${WALLET_PATHS.balance}`, { token });
  return answer.status === 200 ? parseBalance(answer.json) : null;
}

// A user's primary party and rights, read with the participant admin's token.
async function userOn(unit: string, user: string): Promise<{ primaryParty: string | null; rights: string[]; status: number }> {
  const read = await http(`${jsonApi(unit)}/v2/users/${encodeURIComponent(user)}`, { token: adminToken(unit) });
  const rights = await http(`${jsonApi(unit)}/v2/users/${encodeURIComponent(user)}/rights`, { token: adminToken(unit) });
  const list = field(rights.json, "rights");
  return {
    status: read.status,
    primaryParty: stringField(field(read.json, "user"), "primaryParty"),
    rights: Array.isArray(list) ? list.map((right) => JSON.stringify(field(right, "kind") ?? right)).sort() : [],
  };
}

// ---- 1. layout ------------------------------------------------------------------------------

question("layout", "What does each generated validator run and publish for wallets today, and is there a wallet UI per validator?", async () => {
  const endpoints = Object.fromEntries(net.env.units.map((unit) => [unit.id, unit.endpoints.map((endpoint) => endpoint.name)]));
  const operators: Record<string, { walletUser: string; userStatus: UserStatus | string; anonymousStatus: number; validatorUser: unknown }> = {};
  for (const unit of [A0_UNITS.a, A0_UNITS.b]) {
    // Each validator's wallet user is its unit id (validator-wallet-users.0 in units/validator/src/config.ts).
    const { answer, status } = await statusOf(unit, await net.token(unit, unit));
    const anonymous = await http(`${wallet(unit)}${WALLET_PATHS.userStatus}`);
    const info = await http(`${wallet(unit)}${VALIDATOR_PATHS.validatorUser}`);
    operators[unit] = {
      walletUser: unit,
      userStatus: status ?? brief(answer),
      anonymousStatus: anonymous.status,
      validatorUser: info.status === 200 ? { party: stringField(info.json, "party_id"), user: stringField(info.json, "user_name") } : brief(info),
    };
  }
  const webUi = net.endpoint(A0_UNITS.sv, "web-ui").address.replace(/\/+$/, "");
  const page = await getWithHost(`${webUi}/`, WALLET_UI_HOST);
  const config = await getWithHost(`${webUi}/config.js`, WALLET_UI_HOST);
  const svWalletConfig = config.status === 200 ? parseWalletConfig(config.text) : null;
  const services = (await dockerServerVersion()) === null ? null : await servicesOfNetwork(A0_NETWORK);
  const wallets = services?.filter((service) => service.includes("wallet")) ?? null;
  const validatorsWithUi = net.env.units
    .filter((unit) => unit.kind === "validator" && unit.endpoints.some((endpoint) => endpoint.name === "web-ui"))
    .map((unit) => unit.id);

  const statusA = operators[A0_UNITS.a]?.userStatus ?? "not asked";
  const answered = page.status !== 0 && Object.values(operators).every((entry) => entry.anonymousStatus !== 0);
  return {
    resolved: answered,
    answer:
      `Each generated validator serves the wallet API on its validator-api endpoint under /api/validator/v0/wallet, with one wallet user named after the unit for its operator party ` +
      `(bank-a's user-status as user "bank-a": ${typeof statusA === "string" ? statusA : `onboarded ${statusA.onboarded}, wallet installed ${statusA.walletInstalled}`}; without a token: ${operators[A0_UNITS.a]?.anonymousStatus ?? "?"}). ` +
      `The shared layout runs ${wallets === null ? "an unknown set of" : wallets.length} wallet UI service${wallets?.length === 1 ? "" : "s"} (${wallets?.join(", ") ?? "Docker did not answer"}), ` +
      `served by nginx on the SV's web-ui endpoint for Host ${WALLET_UI_HOST} (page ${page.status}, config.js ${config.status}), and it talks to the SV's own validator. ` +
      `${validatorsWithUi.length === 0 ? "No generated validator publishes a web UI endpoint." : `Validators with a web-ui endpoint: ${validatorsWithUi.join(", ")}.`} ` +
      `So A5 must give each validator its own wallet UI, or route one UI to each validator's API (question wallet-ui).`,
    evidence: { endpoints, operators, svWalletUi: { page: page.status, contentType: page.contentType, config: svWalletConfig }, wallets, services },
  };
});

// ---- 2. seeded-user-status ------------------------------------------------------------------

question(
  "seeded-user-status",
  "What does the wallet API answer for alice-app on bank-a and bob-app on bank-b, with Sandtable's tokens, before they are onboarded?",
  async () => {
    const alice = await statusOf(A0_UNITS.a, await net.token(A0_USERS.alice, A0_UNITS.a));
    const bob = await statusOf(A0_UNITS.b, await net.token(A0_USERS.bob, A0_UNITS.b));
    const say = (user: string, unit: string, seen: { answer: HttpAnswer; status: UserStatus | null }): string =>
      seen.status === null
        ? `${user} on ${unit}: ${brief(seen.answer, 160)}`
        : `${user} on ${unit}: 200, onboarded ${seen.status.onboarded}, wallet installed ${seen.status.walletInstalled}, party ${seen.status.partyId === party(unit, user === A0_USERS.alice ? "alice" : "bob") ? "is the seeded one" : seen.status.partyId}`;
    return {
      resolved: alice.answer.status !== 0 && bob.answer.status !== 0,
      answer:
        `${say(A0_USERS.alice, A0_UNITS.a, alice)}. ${say(A0_USERS.bob, A0_UNITS.b, bob)}. ` +
        `Sandtable's tokens are accepted by the wallet API when the answer is not 401 (an earlier run on the same network may have onboarded them already).`,
      evidence: {
        alice: { status: alice.answer.status, parsed: alice.status, body: brief(alice.answer) },
        bob: { status: bob.answer.status, parsed: bob.status, body: brief(bob.answer) },
      },
    };
  },
);

// ---- 3. onboard -----------------------------------------------------------------------------

interface Onboarding {
  unit: string;
  userId: string;
  // The onboarding call with the user's own token, and with the validator operator's.
  asUser: { status: number; body: string };
  asOperator: { status: number; body: string };
  partyKept: boolean;
  walletInstalledAfterMs: number | null;
  listedByValidator: boolean | null;
  ledgerUser: { before: Awaited<ReturnType<typeof userOn>>; after: Awaited<ReturnType<typeof userOn>>; changed: boolean };
  operatorRightsAdded: string[];
}

async function onboard(unit: string, userId: string, alias: string): Promise<Onboarding> {
  const partyId = party(unit, alias);
  const userToken = await net.token(userId, unit);
  const before = await userOn(unit, userId);
  const operatorBefore = await userOn(unit, "ledger-api-user");
  // The user's own token first, to learn whether onboarding needs the validator operator's.
  const asUser = await http(`${wallet(unit)}${VALIDATOR_PATHS.users}`, { token: userToken, body: onboardUserRequest(userId, partyId) });
  const asOperator = await http(`${wallet(unit)}${VALIDATOR_PATHS.users}`, {
    token: adminToken(unit),
    body: onboardUserRequest(userId, partyId),
    timeoutMs: 60_000,
  });
  const installed = await poll(
    async () => {
      const { status } = await statusOf(unit, userToken);
      return status?.walletInstalled ? status : undefined;
    },
    { timeoutMs: 2 * MINUTE, intervalMs: 2000 },
  );
  const listed = await http(`${wallet(unit)}${VALIDATOR_PATHS.users}`, { token: adminToken(unit) });
  const usernames = field(listed.json, "usernames");
  const after = await userOn(unit, userId);
  const operatorAfter = await userOn(unit, "ledger-api-user");
  return {
    unit,
    userId,
    asUser: { status: asUser.status, body: brief(asUser, 160) },
    asOperator: { status: asOperator.status, body: brief(asOperator, 200) },
    partyKept: stringField(asOperator.json, "party_id") === partyId,
    walletInstalledAfterMs: installed.value === undefined ? null : installed.ms,
    listedByValidator: Array.isArray(usernames) ? usernames.includes(userId) : null,
    ledgerUser: { before, after, changed: JSON.stringify(before) !== JSON.stringify(after) },
    operatorRightsAdded: operatorAfter.rights.filter((right) => !operatorBefore.rights.includes(right)),
  };
}

function describeOnboarding(entry: Onboarding): string {
  return (
    `${entry.userId} on ${entry.unit}: with its own token ${entry.asUser.status}, with ledger-api-user's ${entry.asOperator.status}` +
    `${entry.partyKept ? " keeping the seeded party" : ""}; wallet installed ${entry.walletInstalledAfterMs === null ? "not within 120 s" : `after ${seconds(entry.walletInstalledAfterMs)}`}; ` +
    `its primary party and rights ${entry.ledgerUser.changed ? "changed" : "unchanged"}; ${entry.operatorRightsAdded.length} rights added to ledger-api-user`
  );
}

question("onboard", "What does onboarding a seeded user to a validator's wallet take, and with which token?", async () => {
  const alice = await onboard(A0_UNITS.a, A0_USERS.alice, "alice");
  const bob = await onboard(A0_UNITS.b, A0_USERS.bob, "bob");
  state.aliceWallet = alice.walletInstalledAfterMs !== null;
  state.bobWallet = bob.walletInstalledAfterMs !== null;
  return {
    resolved: alice.asOperator.status !== 0 && bob.asOperator.status !== 0,
    answer:
      `Onboarding is one call to the validator app, POST /api/validator${VALIDATOR_PATHS.users} {name, party_id} (validator-internal onboardUser, an internal API). ` +
      `${describeOnboarding(alice)}. ${describeOnboarding(bob)}. ` +
      `${state.aliceWallet && state.bobWallet ? "So A5 can give a seeded user a wallet after the seed step, with the env's admin token for the user's validator and the seeded party, through an adapter function marked unstable." : "So A5 cannot rely on this call alone; see the evidence."}`,
    evidence: { alice, bob },
  };
});

// ---- 4. tap ---------------------------------------------------------------------------------

question("tap", "Can a party be funded with Canton Coin on this network (a tap), and is the balance read back?", async () => {
  if (!state.aliceWallet) return { resolved: false, answer: "Not asked: alice-app has no wallet on bank-a (question onboard)." };
  const token = await net.token(A0_USERS.alice, A0_UNITS.a);
  const before = await balanceOf(A0_UNITS.a, token);
  const tap = await http(`${wallet(A0_UNITS.a)}${WALLET_PATHS.tap}`, { token, body: tapRequest("1000.0", `e17-${run}-tap`), timeoutMs: 60_000 });
  const funded = await poll(
    async () => {
      const now = await balanceOf(A0_UNITS.a, token);
      return now !== null && before !== null && now.unlocked >= before.unlocked + 999 ? now : undefined;
    },
    { timeoutMs: 3 * MINUTE, intervalMs: 2000 },
  );
  state.aliceFunded = funded.value !== undefined;
  return {
    resolved: tap.status !== 0 && before !== null,
    answer:
      `POST /api/validator${WALLET_PATHS.tap} {amount: "1000.0"} as alice-app answered ${tap.status} in ${seconds(tap.ms)}. ` +
      `Alice's unlocked balance went from ${before?.unlocked ?? "unknown"} to ${funded.value?.unlocked ?? "no increase within 180 s"}${funded.value ? ` after ${seconds(funded.ms)}` : ""}. ` +
      `${state.aliceFunded ? "So A5 can fund a party with a tap through its user's wallet, once that user is onboarded; taps exist because the SV runs in DevNet mode." : "So funding by tap does not work as tried; see the evidence."}`,
    evidence: { tap: brief(tap), before, after: funded.value ?? null, lastError: funded.lastError },
  };
});

// ---- 5. transfer-offer ----------------------------------------------------------------------

question("transfer-offer", "Can alice (bank-a) pay bob (bank-b) with a transfer offer that bob accepts?", async () => {
  if (!state.aliceFunded || !state.bobWallet)
    return { resolved: false, answer: `Not asked: alice funded ${state.aliceFunded}, bob's wallet ${state.bobWallet} (questions tap and onboard).` };
  const aliceToken = await net.token(A0_USERS.alice, A0_UNITS.a);
  const bobToken = await net.token(A0_USERS.bob, A0_UNITS.b);
  const trackingId = `e17-${run}-offer`;
  const aliceBefore = await balanceOf(A0_UNITS.a, aliceToken);
  const bobBefore = await balanceOf(A0_UNITS.b, bobToken);
  const offer = await http(`${wallet(A0_UNITS.a)}${WALLET_PATHS.transferOffers}`, {
    token: aliceToken,
    body: transferOfferRequest({ receiver: party(A0_UNITS.b, "bob"), amount: "10.0", description: `E17 ${run}`, trackingId, nowMs: Date.now() }),
  });
  const seen = await poll(
    async () => {
      const list = await http(`${wallet(A0_UNITS.b)}${WALLET_PATHS.transferOffers}`, { token: bobToken });
      const found = findByMarker(parseContracts(list.json, "offers") ?? [], trackingId);
      return found ?? undefined;
    },
    { timeoutMs: 2 * MINUTE, intervalMs: 2000 },
  );
  const accept = seen.value ? await http(`${wallet(A0_UNITS.b)}${WALLET_PATHS.acceptOffer(seen.value.contractId)}`, { token: bobToken, method: "POST" }) : null;
  const completed = await poll(
    async () => {
      const status = parseOfferStatus((await http(`${wallet(A0_UNITS.a)}${WALLET_PATHS.offerStatus(trackingId)}`, { token: aliceToken, method: "POST" })).json);
      return status !== null && (status.status === "completed" || status.status === "failed") ? status : undefined;
    },
    { timeoutMs: accept?.status === 200 ? 3 * MINUTE : 0, intervalMs: 3000 },
  );
  const bobAfter = await poll(
    async () => {
      const now = await balanceOf(A0_UNITS.b, bobToken);
      return now !== null && bobBefore !== null && now.unlocked >= bobBefore.unlocked + 9.99 ? now : undefined;
    },
    { timeoutMs: completed.value?.status === "completed" ? MINUTE : 0, intervalMs: 2000 },
  );
  const aliceAfter = await balanceOf(A0_UNITS.a, aliceToken);
  const paid = aliceBefore !== null && aliceAfter !== null ? Number((aliceBefore.unlocked - aliceAfter.unlocked).toFixed(10)) : null;
  return {
    resolved: offer.status !== 0,
    answer:
      `Alice's offer (wallet-external POST ${WALLET_PATHS.transferOffers}) answered ${offer.status}; bob ${seen.value ? `saw it on bank-b after ${seconds(seen.ms)}` : "did not see it within 120 s"}` +
      `${accept ? ` and accepted it (${accept.status})` : ""}; the offer's status became ${completed.value?.status ?? "nothing final within 180 s"}. ` +
      `Bob's balance went from ${bobBefore?.unlocked ?? "unknown"} to ${bobAfter.value?.unlocked ?? "no increase"}, and alice paid ${paid ?? "unknown"} for 10 (the rest is fees). ` +
      `${bobAfter.value ? "So a payment across two generated validators works with Sandtable's tokens, through the receiver's own wallet." : "So the transfer did not complete as tried; see the evidence."}`,
    evidence: {
      offer: brief(offer),
      seenAfterMs: seen.value ? seen.ms : null,
      accept: accept ? brief(accept) : null,
      status: completed.value ?? null,
      aliceBefore,
      aliceAfter,
      bobBefore,
      bobAfter: bobAfter.value ?? null,
    },
  };
});

// ---- 6. token-transfer ----------------------------------------------------------------------

question("token-transfer", "Can alice pay bob through the wallet's token-standard transfer endpoints?", async () => {
  if (!state.aliceFunded || !state.bobWallet)
    return { resolved: false, answer: `Not asked: alice funded ${state.aliceFunded}, bob's wallet ${state.bobWallet}.` };
  const aliceToken = await net.token(A0_USERS.alice, A0_UNITS.a);
  const bobToken = await net.token(A0_USERS.bob, A0_UNITS.b);
  const marker = `E17 ${run} token`;
  const bobBefore = await balanceOf(A0_UNITS.b, bobToken);
  const created = await http(`${wallet(A0_UNITS.a)}${WALLET_PATHS.tokenStandardTransfers}`, {
    token: aliceToken,
    body: tokenStandardTransferRequest({
      receiver: party(A0_UNITS.b, "bob"),
      amount: "5.0",
      description: marker,
      trackingId: `e17-${run}-token`,
      nowMs: Date.now(),
    }),
    timeoutMs: 60_000,
  });
  const outcome = transferInstructionOutcome(created.json);
  const seen =
    outcome.outcome === "pending"
      ? await poll(
          async () => {
            const list = await http(`${wallet(A0_UNITS.b)}${WALLET_PATHS.tokenStandardTransfers}`, { token: bobToken });
            const contracts = parseContracts(list.json, "transfers") ?? [];
            return contracts.find((contract) => contract.contractId === outcome.instructionId) ?? findByMarker(contracts, marker) ?? undefined;
          },
          { timeoutMs: 2 * MINUTE, intervalMs: 2000 },
        )
      : { value: undefined, ms: 0, lastError: null };
  const accept = seen.value
    ? await http(`${wallet(A0_UNITS.b)}${WALLET_PATHS.acceptTokenStandardTransfer(seen.value.contractId)}`, {
        token: bobToken,
        method: "POST",
        timeoutMs: 60_000,
      })
    : null;
  const bobAfter = await poll(
    async () => {
      const now = await balanceOf(A0_UNITS.b, bobToken);
      return now !== null && bobBefore !== null && now.unlocked >= bobBefore.unlocked + 4.99 ? now : undefined;
    },
    { timeoutMs: accept?.status === 200 || outcome.outcome === "completed" ? 2 * MINUTE : 0, intervalMs: 2000 },
  );
  return {
    resolved: created.status !== 0,
    answer:
      `Creating the transfer (POST ${WALLET_PATHS.tokenStandardTransfers}) answered ${created.status} with outcome ${outcome.outcome}; ` +
      `${seen.value ? `bob saw the instruction on bank-b after ${seconds(seen.ms)} and accepting it answered ${accept?.status ?? "nothing"}` : "bob saw no instruction to accept"}. ` +
      `Bob's balance went from ${bobBefore?.unlocked ?? "unknown"} to ${bobAfter.value?.unlocked ?? "no increase"}. ` +
      `${bobAfter.value ? "So token-standard transfers work between generated validators too." : "So token-standard transfers did not complete as tried; see the evidence."}`,
    evidence: {
      created: brief(created),
      outcome,
      seenAfterMs: seen.value ? seen.ms : null,
      accept: accept ? brief(accept) : null,
      bobBefore,
      bobAfter: bobAfter.value ?? null,
    },
  };
});

// ---- 7. wallet-ui ---------------------------------------------------------------------------

// What a wallet UI served at `origin` shows: its page, its config.js, and alice's status through its
// own /api/validator.
async function checkUi(origin: string, aliceToken: string): Promise<Record<string, unknown>> {
  const page = await http(`${origin}/`);
  const config = await http(`${origin}/config.js`);
  const parsed = config.status === 200 ? parseWalletConfig(config.text) : null;
  const status = await http(`${origin}/api/validator${WALLET_PATHS.userStatus}`, { token: aliceToken });
  const alice = status.status === 200 ? parseUserStatus(status.json) : null;
  return {
    page: page.status,
    isHtml: page.contentType.includes("html") && /<html/i.test(page.text),
    config: parsed,
    configProblems: parsed === null ? [`config.js answered ${config.status}`] : walletConfigProblems(parsed, net.env.audience),
    aliceThroughUi:
      alice === null ? brief(status, 160) : { partyIsAlice: alice.partyId === party(A0_UNITS.a, "alice"), walletInstalled: alice.walletInstalled },
  };
}

question(
  "wallet-ui",
  "What does a wallet UI for bank-a need: can the SV's wallet UI be reused through a proxy, and does the stack's wallet-web-ui image run for bank-a?",
  async () => {
    const aliceToken = await net.token(A0_USERS.alice, A0_UNITS.a);
    const validatorOrigin = new URL(net.endpoint(A0_UNITS.a, "validator-api").address).origin;
    const webUi = new URL(net.endpoint(A0_UNITS.sv, "web-ui").address).origin;

    // a. No new container: the SV's wallet UI files, through upstream's nginx with Host wallet.localhost,
    //    and bank-a's validator API on the same origin.
    const reuse = await startProxy([{ prefix: "/api/validator", target: validatorOrigin }], { prefix: "/", target: webUi, host: WALLET_UI_HOST });
    proxies.push(reuse);
    const reused = await checkUi(reuse.origin, aliceToken);

    // b. The stack's wallet-web-ui image as a throwaway container, only if it is local.
    const stack = await readStack(net.suite.ctx.root, net.suite.ctx.stack, [net.projectDir]);
    const image = stack.composeEnv === null ? null : stackImage(stack.composeEnv, "wallet-web-ui", stack.manifest.splice);
    const local = image === null ? null : await imageInfo(image);
    let own: Record<string, unknown> | null = null;
    if (image !== null && local?.local) {
      const port = await freePort();
      const started = await runThrowaway({
        name: UI_CONTAINER,
        experiment: EXPERIMENT,
        image,
        env: walletUiEnv(net.env.audience),
        publish: [{ hostPort: port, containerPort: WALLET_UI_PORT }],
        memoryMB: 128,
      });
      const containerOrigin = `http://127.0.0.1:${port}`;
      const up =
        started.code === 0
          ? await poll(async () => ((await http(`${containerOrigin}/config.js`)).status === 200 ? true : undefined), { timeoutMs: MINUTE, intervalMs: 1000 })
          : null;
      const proxy = await startProxy([{ prefix: "/api/validator", target: validatorOrigin }], { prefix: "/", target: containerOrigin });
      proxies.push(proxy);
      own = {
        image,
        sizeMB: local.sizeMB,
        started: started.code === 0 ? "yes" : started.stderr.slice(0, 300),
        readyAfterMs: up?.value ? up.ms : null,
        ...(up?.value ? await checkUi(proxy.origin, aliceToken) : {}),
      };
      await removeThrowaway(UI_CONTAINER);
    }

    // c. Whether the validator API would serve a UI on another origin (CORS), which decides whether a
    //    proxy is required.
    const preflight = await http(`${validatorOrigin}/api/validator${WALLET_PATHS.userStatus}`, {
      method: "OPTIONS",
      headers: { origin: reuse.origin, "access-control-request-method": "GET", "access-control-request-headers": "authorization" },
    });
    const cors = { status: preflight.status, allowOrigin: preflight.headers["access-control-allow-origin"] ?? null };

    const works = (check: Record<string, unknown> | null): boolean =>
      check !== null &&
      check.isHtml === true &&
      (check.configProblems as string[] | undefined)?.length === 0 &&
      (check.aliceThroughUi as { partyIsAlice?: boolean }).partyIsAlice === true;
    return {
      resolved: reused.page !== 0,
      answer:
        `Reusing the SV's wallet UI for bank-a through a loopback proxy (everything to the SV's web-ui with Host ${WALLET_UI_HOST}, /api/validator to bank-a's validator-api) ` +
        `${works(reused) ? "works: the page loads, config.js is already right for shared-secret mode, and alice's status comes back through it" : `does not fully work: ${JSON.stringify(reused.configProblems)}; alice ${JSON.stringify(reused.aliceThroughUi)}`}. ` +
        `${image === null ? "The stack's wallet-web-ui image could not be named (no cached compose.env)." : local?.local ? `The stack's image ${image} (${local.sizeMB ?? "?"} MB on disk) run with ${Object.keys(walletUiEnv("")).length} variables behind the same kind of proxy ${works(own) ? "works the same" : `did not fully work: ${JSON.stringify(own)}`}.` : `The stack's image ${image} is not local, so it was not run; it would need a pull of about 9 MB (spike F2).`} ` +
        `bank-a's validator API answers a cross-origin preflight with ${cors.status} and allow-origin ${cors.allowOrigin ?? "none"}, and the UI always calls /api/validator on its own origin (config.js). ` +
        (works(reused)
          ? "So A5 can serve a wallet UI per validator with no new container: a route on Sandtable's side that serves the SV's wallet UI files and sends /api/validator to the chosen validator."
          : works(own)
            ? "So A5 can serve a wallet UI per validator from the stack's image, one small container per validator behind a same-origin route."
            : "So neither way gave a working wallet UI for bank-a here; A5 must look at the evidence before choosing."),
      evidence: { reuse: { proxied: reuse.seen.length, ...reused }, ownContainer: own, image, imageLocal: local, cors },
    };
  },
);

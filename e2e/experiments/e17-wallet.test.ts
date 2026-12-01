import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decimal,
  findByMarker,
  onboardUserRequest,
  parseBalance,
  parseContracts,
  parseOfferStatus,
  parseUserStatus,
  parseWalletConfig,
  tapRequest,
  transferInstructionOutcome,
  transferOfferRequest,
  validatorBase,
  VALIDATOR_PATHS,
  WALLET_PATHS,
  walletConfigProblems,
  walletUiEnv,
} from "./e17-wallet.ts";

const AUDIENCE = "https://canton.network.global";

test("validatorBase appends /api/validator once", () => {
  assert.equal(validatorBase("http://127.0.0.1:36103"), "http://127.0.0.1:36103/api/validator");
  assert.equal(validatorBase("http://127.0.0.1:36103/"), "http://127.0.0.1:36103/api/validator");
  assert.equal(validatorBase("http://127.0.0.1:36103/api/validator"), "http://127.0.0.1:36103/api/validator");
});

test("paths follow the pinned OpenAPI documents and escape contract ids", () => {
  assert.equal(WALLET_PATHS.userStatus, "/v0/wallet/user-status");
  assert.equal(WALLET_PATHS.acceptOffer("00ab#1"), "/v0/wallet/transfer-offers/00ab%231/accept");
  assert.equal(WALLET_PATHS.offerStatus("e17-x-offer"), "/v0/wallet/transfer-offers/e17-x-offer/status");
  assert.equal(WALLET_PATHS.acceptTokenStandardTransfer("00cd"), "/v0/wallet/token-standard/transfers/00cd/accept");
  assert.equal(VALIDATOR_PATHS.users, "/v0/admin/users");
});

test("requests carry the field names the OpenAPI documents require", () => {
  assert.deepEqual(onboardUserRequest("alice-app", "alice::1220ab"), { name: "alice-app", party_id: "alice::1220ab" });
  assert.deepEqual(tapRequest("1000.0", "e17-x-tap"), { amount: "1000.0", command_id: "e17-x-tap" });
  const offer = transferOfferRequest({
    receiver: "bob::1220cd",
    amount: "10.0",
    description: "E17 x",
    trackingId: "e17-x-offer",
    nowMs: 1_000,
    validForMs: 2_000,
  });
  assert.deepEqual(offer, { receiver_party_id: "bob::1220cd", amount: "10.0", description: "E17 x", expires_at: 3_000_000, tracking_id: "e17-x-offer" });
});

test("parseUserStatus reads UserStatusResponse and refuses other shapes", () => {
  assert.deepEqual(parseUserStatus({ party_id: "alice::1220ab", user_onboarded: true, user_wallet_installed: false, has_featured_app_right: false }), {
    partyId: "alice::1220ab",
    onboarded: true,
    walletInstalled: false,
  });
  assert.equal(parseUserStatus({ party_id: "alice::1220ab" }), null);
  assert.equal(parseUserStatus({ error: "Not found" }), null);
  assert.equal(parseUserStatus(null), null);
});

test("parseBalance reads decimal strings", () => {
  assert.deepEqual(parseBalance({ round: 12, effective_unlocked_qty: "1000.0000000000", effective_locked_qty: "0.0", total_holding_fees: "0.0001" }), {
    round: 12,
    unlocked: 1000,
    locked: 0,
    holdingFees: 0.0001,
  });
  assert.equal(parseBalance({ round: 12, effective_unlocked_qty: "lots" }), null);
  assert.equal(decimal("-1.5"), -1.5);
  assert.equal(decimal("1e3"), null);
  assert.equal(decimal(undefined), null);
});

test("parseContracts and findByMarker find this run's offer among others", () => {
  const json = {
    offers: [
      { contract_id: "00a", template_id: "pkg:Splice.Wallet.TransferOffer:TransferOffer", payload: { trackingId: "e17-old-offer", receiver: "bob" } },
      { contract_id: "00b", template_id: "pkg:Splice.Wallet.TransferOffer:TransferOffer", payload: { trackingId: "e17-new-offer", receiver: "bob" } },
    ],
  };
  const contracts = parseContracts(json, "offers");
  assert.ok(contracts);
  assert.equal(findByMarker(contracts, "e17-new-offer")?.contractId, "00b");
  assert.equal(findByMarker(contracts, "e17-none"), null);
  assert.equal(parseContracts({ offers: [{ payload: {} }] }, "offers"), null);
  assert.equal(parseContracts({}, "offers"), null);
});

test("transferInstructionOutcome tells the untagged variants apart", () => {
  assert.deepEqual(transferInstructionOutcome({ output: { transfer_instruction_cid: "00ti" }, sender_change_cids: [], meta: {} }), {
    outcome: "pending",
    instructionId: "00ti",
  });
  assert.deepEqual(transferInstructionOutcome({ output: { receiver_holding_cids: ["00h"] }, sender_change_cids: ["00c"], meta: {} }), {
    outcome: "completed",
    instructionId: null,
  });
  assert.deepEqual(transferInstructionOutcome({ output: { dummy: {} }, sender_change_cids: [], meta: {} }), { outcome: "failed", instructionId: null });
  assert.deepEqual(transferInstructionOutcome({ error: "insufficient funds" }), { outcome: "unknown", instructionId: null });
});

test("parseOfferStatus reads the status discriminator", () => {
  assert.deepEqual(parseOfferStatus({ status: "completed", transaction_id: "t", contract_id: "c" }), { status: "completed", failureKind: null });
  assert.deepEqual(parseOfferStatus({ status: "failed", failure_kind: "expired" }), { status: "failed", failureKind: "expired" });
  assert.equal(parseOfferStatus({}), null);
});

// What the image's entrypoint writes from its config.js template in unsafe, HTTP mode (the template's
// lines, with the substitutions the entrypoint makes).
const UNSAFE_CONFIG = `const host = window.location.hostname;
window.splice_config = {
  auth: {
    algorithm: "hs-256-unsafe",
    secret: "unsafe",
    token_audience: "${AUDIENCE}",
    token_scope: "",
  },
  services: {
    validator: {
      url: "http://" + window.location.host + "/api/validator",
    },
  },
  pollInterval: "",
};`;

test("parseWalletConfig reads the auth mode, audience, and how the validator URL is built", () => {
  const config = parseWalletConfig(UNSAFE_CONFIG);
  assert.deepEqual(config, { algorithm: "hs-256-unsafe", audience: AUDIENCE, signingKeyInConfig: true, validatorScheme: "http", validatorFromPageHost: true });
  assert.deepEqual(walletConfigProblems(config, AUDIENCE), []);
});

test("walletConfigProblems names what an OAuth or HTTPS configuration lacks", () => {
  const oauth = parseWalletConfig(UNSAFE_CONFIG.replace('"hs-256-unsafe"', '"rs-256"').replace('secret: "unsafe",', "").replace('"http://"', '"https://"'));
  assert.deepEqual(walletConfigProblems(oauth, AUDIENCE), [
    "algorithm is rs-256, not hs-256-unsafe",
    "no signing secret",
    "validator URL scheme is https, not http",
  ]);
  assert.deepEqual(walletConfigProblems(parseWalletConfig(UNSAFE_CONFIG), "https://other"), [`token audience is ${AUDIENCE}, not https://other`]);
  const fixed = parseWalletConfig(UNSAFE_CONFIG.replace('"http://" + window.location.host + "/api/validator"', '"http://validator:5003/api/validator"'));
  assert.ok(walletConfigProblems(fixed, AUDIENCE).includes("validator URL is not built from the page's own host"));
});

test("walletUiEnv turns on unsafe mode over HTTP for the network's audience", () => {
  const env = walletUiEnv(AUDIENCE);
  assert.equal(env.SPLICE_APP_UI_UNSAFE, "true");
  assert.equal(env.SPLICE_APP_UI_UNSAFE_SECRET, "unsafe");
  assert.equal(env.SPLICE_APP_UI_HTTP_URL, "true");
  assert.equal(env.SPLICE_APP_UI_AUTH_AUDIENCE, AUDIENCE);
});

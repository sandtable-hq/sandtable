// What experiment E17 sends to the validator app's wallet API and how it reads the answers (PLAN.md
// section 18, phase A0: "a wallet UI and wallet API per generated validator, and funding parties with
// Canton Coin"). Plain functions, tested in e17-wallet.test.ts without Docker.
//
// Shapes come from the Splice OpenAPI documents at the pinned tag (0.10.3, repository
// canton-network/splice), read on GitHub:
//   apps/wallet/src/main/openapi/wallet-internal.yaml   user-status, tap, balance, accept a transfer
//                                                       offer, token-standard transfers
//   apps/wallet/src/main/openapi/wallet-external.yaml   create and list transfer offers, offer status
//   apps/validator/src/main/openapi/validator-internal.yaml
//                                                       POST /v0/admin/users (onboardUser, adminAuth:
//                                                       "the subject of the token must be ledger API
//                                                       user of the validator operator"),
//                                                       GET /v0/validator-user
// The wallet UI image's configuration: cluster/images/wallet-web-ui/config.js and
// docker-entrypoint.sh at the same tag. Its environment in LocalNet: localnet/env/common.env and
// sv-auth-on.env of the pinned upstream files.
//
// Every path here is under the validator app's /api/validator prefix. wallet-internal and
// validator-internal are internal APIs (they may change without notice); product code may use them
// only behind an adapter function marked unstable (AGENTS.md).

import { field, stringField } from "./services-http.ts";

export const VALIDATOR_PREFIX = "/api/validator";

export const WALLET_PATHS = {
  // wallet-internal userStatus.
  userStatus: "/v0/wallet/user-status",
  // wallet-internal tap: TapRequest { amount, command_id? } -> TapResponse { contract_id }.
  tap: "/v0/wallet/tap",
  // wallet-internal getBalance -> { round, effective_unlocked_qty, effective_locked_qty, total_holding_fees }.
  balance: "/v0/wallet/balance",
  // wallet-external createTransferOffer (POST) and listTransferOffers (GET).
  transferOffers: "/v0/wallet/transfer-offers",
  // wallet-internal acceptTransferOffer -> { accepted_offer_contract_id }.
  acceptOffer: (contractId: string): string => `/v0/wallet/transfer-offers/${encodeURIComponent(contractId)}/accept`,
  // wallet-external getTransferOfferStatus, POST with no body.
  offerStatus: (trackingId: string): string => `/v0/wallet/transfer-offers/${encodeURIComponent(trackingId)}/status`,
  // wallet-internal createTokenStandardTransfer (POST) and listTokenStandardTransfers (GET).
  tokenStandardTransfers: "/v0/wallet/token-standard/transfers",
  // wallet-internal acceptTokenStandardTransfer.
  acceptTokenStandardTransfer: (contractId: string): string => `/v0/wallet/token-standard/transfers/${encodeURIComponent(contractId)}/accept`,
} as const;

export const VALIDATOR_PATHS = {
  // validator-internal onboardUser (POST) and listUsers (GET), adminAuth.
  users: "/v0/admin/users",
  // validator-internal getValidatorUserInfo, no auth -> { party_id, user_name, featured }.
  validatorUser: "/v0/validator-user",
  // scan-proxy.yaml getDsoPartyId -> { dso_party_id }. CN Quickstart's onboarding calls it (E19).
  dsoPartyId: "/v0/scan-proxy/dso-party-id",
} as const;

// The validator app's API base for an endpoint address such as http://127.0.0.1:36103.
export function validatorBase(address: string): string {
  const trimmed = address.replace(/\/+$/, "");
  return trimmed.endsWith(VALIDATOR_PREFIX) ? trimmed : `${trimmed}${VALIDATOR_PREFIX}`;
}

// ---- Requests ---------------------------------------------------------------------------------

// OnboardUserRequest: `name` is required. "If no party_id is provided then a fresh party will be
// generated, using the 'name' as the Party Hint." So a seeded party is passed, to keep the user's
// party the one the spec gave it.
export function onboardUserRequest(name: string, partyId: string): { name: string; party_id: string } {
  return { name, party_id: partyId };
}

export function tapRequest(amount: string, commandId: string): { amount: string; command_id: string } {
  return { amount, command_id: commandId };
}

// CreateTransferOfferRequest. Every field is required; expires_at is in microseconds since the epoch.
export function transferOfferRequest(input: {
  receiver: string;
  amount: string;
  description: string;
  trackingId: string;
  nowMs: number;
  validForMs?: number;
}): {
  receiver_party_id: string;
  amount: string;
  description: string;
  expires_at: number;
  tracking_id: string;
} {
  return {
    receiver_party_id: input.receiver,
    amount: input.amount,
    description: input.description,
    expires_at: (input.nowMs + (input.validForMs ?? 3_600_000)) * 1000,
    tracking_id: input.trackingId,
  };
}

// CreateTokenStandardTransferRequest has the same fields.
export const tokenStandardTransferRequest = transferOfferRequest;

// ---- Answers ----------------------------------------------------------------------------------

export interface UserStatus {
  partyId: string;
  onboarded: boolean;
  walletInstalled: boolean;
}

// UserStatusResponse { party_id, user_onboarded, user_wallet_installed, has_featured_app_right }.
export function parseUserStatus(json: unknown): UserStatus | null {
  const partyId = stringField(json, "party_id");
  const onboarded = field(json, "user_onboarded");
  const installed = field(json, "user_wallet_installed");
  if (partyId === null || typeof onboarded !== "boolean" || typeof installed !== "boolean") return null;
  return { partyId, onboarded, walletInstalled: installed };
}

export interface Balance {
  round: number;
  unlocked: number;
  locked: number;
  holdingFees: number;
}

// GetBalanceResponse. Quantities are decimal strings.
export function parseBalance(json: unknown): Balance | null {
  const round = field(json, "round");
  const unlocked = decimal(field(json, "effective_unlocked_qty"));
  const locked = decimal(field(json, "effective_locked_qty"));
  const fees = decimal(field(json, "total_holding_fees"));
  if (typeof round !== "number" || unlocked === null || locked === null || fees === null) return null;
  return { round, unlocked, locked, holdingFees: fees };
}

export function decimal(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string" || !/^-?\d+(\.\d+)?$/.test(value.trim())) return null;
  return Number(value);
}

export interface WalletContract {
  contractId: string;
  templateId: string | null;
  payload: unknown;
}

// A list of common-external Contract { template_id, contract_id, payload, ... } under `key`, as
// ListTransferOffersResponse (`offers`) and ListTokenStandardTransfersResponse (`transfers`) have.
export function parseContracts(json: unknown, key: string): WalletContract[] | null {
  const items = field(json, key);
  if (!Array.isArray(items)) return null;
  const contracts: WalletContract[] = [];
  for (const item of items) {
    const contractId = stringField(item, "contract_id");
    if (contractId === null) return null;
    contracts.push({ contractId, templateId: stringField(item, "template_id"), payload: field(item, "payload") });
  }
  return contracts;
}

// The contract whose payload mentions a marker this run put in it: a tracking id or a description.
// The payloads' field names are left to the Daml models, so the marker is searched in the whole
// payload rather than in a named field.
export function findByMarker(contracts: readonly WalletContract[], marker: string): WalletContract | null {
  return contracts.find((contract) => JSON.stringify(contract.payload ?? null).includes(marker)) ?? null;
}

// TransferInstructionResultResponse { output, sender_change_cids, meta }: which output came. The
// variants have no tag and are told apart by their required field (wallet-internal:
// TransferInstructionPending has transfer_instruction_cid, TransferInstructionCompleted has
// receiver_holding_cids, TransferInstructionFailed has neither).
export function transferInstructionOutcome(json: unknown): { outcome: "pending" | "completed" | "failed" | "unknown"; instructionId: string | null } {
  const output = field(json, "output");
  if (output === null || typeof output !== "object" || !Array.isArray(field(json, "sender_change_cids"))) return { outcome: "unknown", instructionId: null };
  const pending = stringField(output, "transfer_instruction_cid");
  if (pending !== null) return { outcome: "pending", instructionId: pending };
  if (Array.isArray(field(output, "receiver_holding_cids"))) return { outcome: "completed", instructionId: null };
  return { outcome: "failed", instructionId: null };
}

// GetTransferOfferStatusResponse, discriminated by `status`: created, accepted, completed, or failed
// with a failure_kind (wallet-external).
export function parseOfferStatus(json: unknown): { status: string; failureKind: string | null } | null {
  const status = stringField(json, "status");
  return status === null ? null : { status, failureKind: stringField(json, "failure_kind") };
}

// ---- The wallet UI ----------------------------------------------------------------------------

// The variables upstream's wallet-web-ui entrypoint reads to write config.js in shared-secret
// ("unsafe") mode, with LocalNet's values (localnet/env/common.env and sv-auth-on.env). The UI then
// signs its own HS256 token with this secret for the user name typed at login.
export function walletUiEnv(audience: string): Record<string, string> {
  return {
    SPLICE_APP_UI_AUTH_AUDIENCE: audience,
    SPLICE_APP_UI_UNSAFE: "true",
    SPLICE_APP_UI_UNSAFE_SECRET: "unsafe",
    SPLICE_APP_UI_HTTP_URL: "true",
    SPLICE_APP_UI_NETWORK_NAME: "Splice",
    SPLICE_APP_UI_NETWORK_FAVICON_URL: "https://www.hyperledger.org/hubfs/hyperledgerfavicon.png",
    SPLICE_APP_UI_AMULET_NAME: "Amulet",
    SPLICE_APP_UI_AMULET_NAME_ACRONYM: "AMT",
    SPLICE_APP_UI_NAME_SERVICE_NAME: "Amulet Name Service",
    SPLICE_APP_UI_NAME_SERVICE_NAME_ACRONYM: "ANS",
  };
}

// The port the wallet UI image serves on: upstream's nginx configurations proxy to
// wallet-web-ui-*:8080 (localnet/conf/nginx/sv.conf).
export const WALLET_UI_PORT = 8080;

// The host name upstream's nginx serves the SV's wallet UI under (localnet/conf/nginx/sv.conf).
export const WALLET_UI_HOST = "wallet.localhost";

export interface WalletUiConfig {
  algorithm: string | null;
  audience: string | null;
  // Whether config.js carries a signing secret, which only unsafe mode writes.
  signingKeyInConfig: boolean;
  // The scheme the validator URL is built with, and whether it is built from the page's own host.
  validatorScheme: string | null;
  validatorFromPageHost: boolean;
}

// Reads what matters in the config.js the wallet UI image writes at start.
export function parseWalletConfig(js: string): WalletUiConfig {
  const value = (key: string): string | null => new RegExp(`\\b${key}\\s*:\\s*"([^"]*)"`).exec(js)?.[1] ?? null;
  const validator = /validator\s*:\s*\{\s*url\s*:\s*"(https?):\/\/"\s*\+\s*window\.location\.host\s*\+\s*"\/api\/validator"/.exec(js);
  const scheme = validator?.[1] ?? /validator\s*:\s*\{\s*url\s*:\s*"(https?):/.exec(js)?.[1] ?? null;
  return {
    algorithm: value("algorithm"),
    audience: value("token_audience"),
    signingKeyInConfig: /\bsecret\s*:\s*"[^"]+"/.test(js),
    validatorScheme: scheme,
    validatorFromPageHost: validator !== null,
  };
}

// Whether a config.js is what a wallet UI on Sandtable needs: shared-secret mode for the network's
// audience, over HTTP, talking to the validator on the page's own origin.
export function walletConfigProblems(config: WalletUiConfig, audience: string): string[] {
  const problems: string[] = [];
  if (config.algorithm !== "hs-256-unsafe") problems.push(`algorithm is ${config.algorithm ?? "missing"}, not hs-256-unsafe`);
  if (config.audience !== audience) problems.push(`token audience is ${config.audience ?? "missing"}, not ${audience}`);
  if (!config.signingKeyInConfig) problems.push("no signing secret");
  if (config.validatorScheme !== "http") problems.push(`validator URL scheme is ${config.validatorScheme ?? "missing"}, not http`);
  if (!config.validatorFromPageHost) problems.push("validator URL is not built from the page's own host");
  return problems;
}

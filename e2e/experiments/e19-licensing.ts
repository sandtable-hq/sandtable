// What CN Quickstart's licensing app needs from a network in shared-secret mode, as data, for
// experiment E19 (PLAN.md section 18, phase A0) and for phase A5, which makes it Sandtable's advanced
// example. Each need says how Quickstart provides it, where that was read, which live check on qual-a0
// decides it, and what reading Sandtable's code says before any run. Tested in e19-licensing.test.ts.
//
// Read on GitHub over the web (no clone), repository digital-asset/cn-quickstart, default branch
// main at commit 2cf01ceff42ce32d26c692170e3253a2bfd48f12 (2026-11-25): quickstart/.env, Makefile,
// compose.yaml, config/nginx/frontend.conf, backend/src/main/resources/application.yml and
// application-shared-secret.yml, docker/backend-service/env/app.env, docker/backend-service/onboarding/
// onboarding.sh and env/shared-secret.env, docker/create-app-install-request/run.sh,
// docker/register-app-user-tenant/shared-secret.sh, docker/modules/pqs/compose.yaml, compose.env,
// env/pqs.env, env/app-provider/on/shared-secret.env, onboarding/app-provider/env.sh and
// on/shared-secret.env, docker/modules/splice-onboarding/docker/utils.sh, app-provider.sh and
// app-user.sh, docker/modules/localnet/compose.yaml and env/*.env, daml/licensing/daml.yaml,
// daml/multi-package.yaml, the file list of daml/dars, frontend/src/api.ts and vite.config.ts.
// Sandtable's side: packages/model/src/env.ts and network.ts (the connection contract and endpoint
// names), units/validator/src/config.ts and ports.ts, units/sv/src/ports.ts, layouts/shared/src/
// upstream.ts and render.ts, features/apps (the app gateway), examples/hello/sandtable.json.

export const QUICKSTART = {
  repository: "https://github.com/digital-asset/cn-quickstart",
  commit: "2cf01ceff42ce32d26c692170e3253a2bfd48f12",
  // The environment variable naming a local checkout to confirm the table against. Its path is never
  // written into a finding.
  checkoutEnv: "SANDTABLE_QUAL_QUICKSTART",
} as const;

export type NeedKind = "service" | "endpoint" | "party" | "user" | "dar" | "env" | "auth" | "step";

// The live checks E19 runs on qual-a0. Each need names the one that decides it, if any.
export const CHECKS = {
  jsonApi: "json-api",
  grpcLedger: "grpc-ledger",
  scanProxy: "scan-proxy",
  scanRegistry: "scan-registry",
  operatorPrimaryParty: "operator-primary-party",
  participantAdmin: "participant-admin",
  onboardingPath: "onboarding-path",
  vetted: "vetted",
  submitShape: "submit-shape",
  jwtShape: "jwt-shape",
  walletUi: "wallet-ui",
  envValues: "env-values",
} as const;
export type CheckId = (typeof CHECKS)[keyof typeof CHECKS];

export type Verdict = { status: "provided"; note?: string } | { status: "provided differently"; how: string } | { status: "missing"; what: string };

export interface Need {
  id: string;
  kind: NeedKind;
  // What the licensing app needs, in a sentence.
  need: string;
  // Files at the commit above, relative to the repository root, and text each contains. A checkout
  // named by SANDTABLE_QUAL_QUICKSTART is checked against them.
  sources: readonly { file: string; contains: string }[];
  check: CheckId | null;
  // The verdict from reading Sandtable's code, before any run. A failed live check turns a
  // "provided" verdict into "missing".
  expected: Verdict;
}

const Q = "quickstart";

export const NEEDS: readonly Need[] = [
  // ---- Services ----
  {
    id: "backend-service",
    kind: "service",
    need: "The licensing backend: Spring Boot on eclipse-temurin:21-jdk running a locally built backend.tar, port 8080, Spring profile shared-secret",
    sources: [
      { file: `${Q}/compose.yaml`, contains: "backend-service" },
      { file: `${Q}/docker/backend-service/env/app.env`, contains: "SPRING_PROFILES_ACTIVE" },
    ],
    check: null,
    expected: {
      status: "missing",
      what: "running the example's own Compose services with the connection contract as their environment (A5's first item); Sandtable runs no app containers today",
    },
  },
  {
    id: "frontend",
    kind: "service",
    need: "The licensing UI: frontend/dist served by nginx on port 3000 for app-provider.localhost, with /api/ proxied to backend-service:8080 (prefix stripped) and /login/shared-secret to the backend's /login",
    sources: [{ file: `${Q}/config/nginx/frontend.conf`, contains: "backend-service" }],
    check: null,
    expected: {
      status: "provided differently",
      how: "the app gateway serves an app's static UI on its own loopback port (apps[].ui.dir); A5 must add a gateway route that sends a path prefix such as /api and /login to a service of the example's Compose file",
    },
  },
  {
    id: "pqs",
    kind: "service",
    need: "PQS for the provider participant (pqs-app-provider: `pipeline ledger postgres-document`), as a ReadAs user, writing to the database pqs-app-provider",
    sources: [
      { file: `${Q}/docker/modules/pqs/compose.yaml`, contains: "postgres-document" },
      { file: `${Q}/docker/modules/pqs/compose.env`, contains: "participant-query-store" },
    ],
    check: null,
    expected: {
      status: "missing",
      what: "PQS run from the example's Compose file with the image E18 names, the unit's ledger-api endpoint, and a token for a seeded read-only user",
    },
  },
  {
    id: "app-database",
    kind: "service",
    need: "A Postgres database for PQS that the backend also reads, created in LocalNet's shared Postgres (CREATE_DATABASE_pqs_app_provider)",
    sources: [{ file: `${Q}/docker/modules/pqs/compose.yaml`, contains: "CREATE_DATABASE_pqs_app_provider" }],
    check: null,
    expected: {
      status: "missing",
      what: "a Postgres for the app: the example's Compose file brings its own (Sandtable's shared Postgres holds only node databases and its definition never changes for apps)",
    },
  },
  {
    id: "keycloak",
    kind: "service",
    need: "No Keycloak: shared-secret mode leaves out the keycloak module and signs its own tokens",
    sources: [{ file: `${Q}/Makefile`, contains: "keycloak" }],
    check: null,
    expected: { status: "provided", note: "not needed; Sandtable's tokens are the same HS256 tokens" },
  },
  {
    id: "wallet-ui",
    kind: "service",
    need: "A wallet UI for the app user, http://wallet.localhost:${APP_USER_UI_PORT} (2000) in LocalNet, where the user accepts the allocation request that pays a license renewal; its URL is registered with the app user's tenant",
    sources: [{ file: `${Q}/docker/register-app-user-tenant/shared-secret.sh`, contains: "http://wallet.localhost:" }],
    check: CHECKS.walletUi,
    expected: {
      status: "missing",
      what: "a wallet UI for the user's validator (E17 shows how), and its URL in the connection contract so the tenant registration can pass it",
    },
  },
  // ---- One-shot steps ----
  {
    id: "splice-onboarding",
    kind: "step",
    need: "A one-shot onboarding container (alpine, jwt-cli, curl) that signs tokens, looks up parties, uploads the licensing DAR to both participants, creates the backend and PQS users with rights, and shares their tokens through a volume",
    sources: [{ file: `${Q}/docker/modules/splice-onboarding/docker/utils.sh`, contains: "hs256" }],
    check: CHECKS.onboardingPath,
    expected: {
      status: "provided differently",
      how: "Sandtable's seed creates users with rights and uploads DARs from the spec, and POST /api/tokens gives tokens; the example's spec declares the backend and PQS users, and its services read tokens from the connection contract instead of a shared volume",
    },
  },
  {
    id: "tenant-registration",
    kind: "step",
    need: "register-app-user-tenant: logs in to the backend as app-provider and posts /admin/tenant-registrations with the app user's party and wallet URL",
    sources: [{ file: `${Q}/compose.yaml`, contains: "register-app-user-tenant" }],
    check: null,
    expected: { status: "missing", what: "one-shot services of the example's Compose file, run after its long-running ones are up (or a guide step)" },
  },
  {
    id: "app-install-request",
    kind: "step",
    need: "create-app-install-request: the app user creates #quickstart-licensing:Licensing.AppInstall:AppInstallRequest with POST /v2/commands/submit-and-wait on the user participant, with applicationId (the wallet user's name), workflowId, submissionId, domainId \"\" and deduplicationPeriod Empty, as the user validator's wallet user",
    sources: [{ file: `${Q}/docker/create-app-install-request/run.sh`, contains: "submit-and-wait" }],
    check: CHECKS.submitShape,
    expected: { status: "provided", note: "the user validator's JSON API and a token for its user" },
  },
  {
    id: "participant-admin-deleted",
    kind: "step",
    need: "On its first run, onboarding deletes the user participant_admin on both participants",
    sources: [{ file: `${Q}/docker/modules/splice-onboarding/docker/app-provider.sh`, contains: "participant_admin" }],
    check: CHECKS.participantAdmin,
    expected: {
      status: "provided differently",
      how: "Sandtable acts as ledger-api-user, never participant_admin, so the deletion breaks nothing; A5's review step should still say that an example deletes a ledger user",
    },
  },
  // ---- Endpoints ----
  {
    id: "grpc-ledger-api",
    kind: "endpoint",
    need: "The provider participant's gRPC Ledger API (LEDGER_HOST canton, LEDGER_PORT 3901) for the backend's commands and for PQS",
    sources: [
      { file: `${Q}/docker/backend-service/env/app.env`, contains: "LEDGER_PORT" },
      { file: `${Q}/docker/modules/pqs/env/app-provider/on/shared-secret.env`, contains: "PQS_SOURCE_LEDGER_PORT" },
    ],
    check: CHECKS.grpcLedger,
    expected: {
      status: "provided",
      note: "the provider unit's ledger-api endpoint in /api/env; containers reach it through host.docker.internal (E16) or the network's Docker network",
    },
  },
  {
    id: "json-api",
    kind: "endpoint",
    need: "Both participants' JSON Ledger APIs (canton:3975 and canton:2975) for users, rights, parties and DAR uploads, and the user participant's for the install request",
    sources: [{ file: `${Q}/docker/modules/splice-onboarding/docker/app-user.sh`, contains: "get_user_party" }],
    check: CHECKS.jsonApi,
    expected: { status: "provided", note: "each validator's json-api endpoint in /api/env" },
  },
  {
    id: "validator-scan-proxy",
    kind: "endpoint",
    need: "The user validator's API (splice:2903) for the DSO party: GET /api/validator/v0/scan-proxy/dso-party-id, as the wallet user",
    sources: [{ file: `${Q}/docker/modules/splice-onboarding/docker/utils.sh`, contains: "/api/validator/v0/scan-proxy/dso-party-id" }],
    check: CHECKS.scanProxy,
    expected: { status: "provided", note: "each validator's validator-api endpoint in /api/env" },
  },
  {
    id: "scan-registry",
    kind: "endpoint",
    need: "The token standard registry of the SV's Scan, REGISTRY_BASE_URI http://splice:5012: /registry/metadata/v1/info and /registry/allocations/v1/{id}/choice-contexts/execute-transfer",
    sources: [{ file: `${Q}/docker/backend-service/env/app.env`, contains: "http://splice:5012" }],
    check: CHECKS.scanRegistry,
    expected: { status: "provided", note: "the sv unit's scan-api endpoint in /api/env, which serves /registry" },
  },
  {
    id: "pqs-database-endpoint",
    kind: "endpoint",
    need: "The backend reads PQS's database over JDBC (POSTGRES_HOST, POSTGRES_PORT, POSTGRES_DATABASE pqs-app-provider, POSTGRES_USERNAME, POSTGRES_PASSWORD)",
    sources: [{ file: `${Q}/docker/backend-service/env/app.env`, contains: "pqs-app-provider" }],
    check: null,
    expected: { status: "missing", what: "the same as app-database: a Postgres in the example's Compose file, which its own services reach by name" },
  },
  // ---- Parties and users ----
  {
    id: "provider-party",
    kind: "party",
    need: "APP_PROVIDER_PARTY: the primary party of ledger-api-user on the provider participant, which is the provider validator's operator party",
    sources: [{ file: `${Q}/docker/modules/splice-onboarding/docker/app-provider.sh`, contains: "get_user_party" }],
    check: CHECKS.operatorPrimaryParty,
    expected: {
      status: "provided differently",
      how: "the same lookup works when ledger-api-user's primary party is the operator party (checked live); an example ported to Sandtable would rather declare its provider party in its seed and read it from /api/env",
    },
  },
  {
    id: "user-party",
    kind: "party",
    need: "APP_USER_PARTY: the primary party of ledger-api-user on the user participant, the user validator's operator party",
    sources: [{ file: `${Q}/docker/modules/splice-onboarding/docker/app-user.sh`, contains: "get_user_party" }],
    check: CHECKS.operatorPrimaryParty,
    expected: { status: "provided differently", how: "as for the provider party, on the user's validator" },
  },
  {
    id: "dso-party",
    kind: "party",
    need: "DSO_PARTY from the user validator's scan proxy",
    sources: [{ file: `${Q}/docker/modules/splice-onboarding/docker/app-user.sh`, contains: "get_dso_party_id" }],
    check: CHECKS.scanProxy,
    expected: { status: "provided", note: "through validator-api; Sandtable's env does not list the DSO party itself" },
  },
  {
    id: "backend-user",
    kind: "user",
    need: "app-provider-backend on the provider participant with ActAs and ReadAs on the provider party, and a static HS256 token for it (APP_PROVIDER_BACKEND_USER_TOKEN)",
    sources: [
      { file: `${Q}/docker/backend-service/onboarding/env/shared-secret.env`, contains: "AUTH_APP_PROVIDER_BACKEND_USER_NAME=app-provider-backend" },
      { file: `${Q}/docker/backend-service/onboarding/onboarding.sh`, contains: "ActAs" },
    ],
    check: CHECKS.onboardingPath,
    expected: {
      status: "provided differently",
      how: "a user in the example's seed with actAs and readAs on its provider party, and its token from POST /api/tokens",
    },
  },
  {
    id: "pqs-user",
    kind: "user",
    need: "app-provider-pqs-user with ReadAs on the provider party, its token given to PQS as pipeline.oauth.accessToken",
    sources: [
      { file: `${Q}/docker/modules/pqs/onboarding/app-provider/on/shared-secret.env`, contains: "AUTH_APP_PROVIDER_PQS_USER_NAME=app-provider-pqs-user" },
      { file: `${Q}/docker/modules/pqs/onboarding/app-provider/env.sh`, contains: "pipeline.oauth.accessToken" },
    ],
    check: CHECKS.onboardingPath,
    expected: { status: "provided differently", how: "a seed user with readAs on the provider party, and its token from POST /api/tokens" },
  },
  {
    id: "wallet-user",
    kind: "user",
    need: "app-user, the user validator's wallet user (LocalNet's validator-wallet-users.0), whose token reads the scan proxy and submits the install request",
    sources: [{ file: `${Q}/docker/modules/splice-onboarding/docker/app-user.sh`, contains: "AUTH_APP_USER_WALLET_ADMIN_USER_NAME" }],
    check: CHECKS.scanProxy,
    expected: {
      status: "provided differently",
      how: "each Sandtable validator's wallet user is its unit id (bank-b), not app-user; the example takes the name from the connection contract, or onboards its own user to the wallet (E17)",
    },
  },
  {
    id: "login-users",
    kind: "user",
    need: "Backend login names app-provider and app-user, known to the backend only, with no password in shared-secret mode",
    sources: [{ file: `${Q}/backend/src/main/resources/application-shared-secret.yml`, contains: "app-provider" }],
    check: null,
    expected: { status: "provided", note: "the backend's own; nothing on the network" },
  },
  // ---- DARs ----
  {
    id: "licensing-dar",
    kind: "dar",
    need: "quickstart-licensing 0.0.1, built locally with Daml SDK 3.6.3 and not committed, uploaded to both participants with POST /v2/packages",
    sources: [{ file: `${Q}/daml/licensing/daml.yaml`, contains: "name: quickstart-licensing" }],
    check: CHECKS.onboardingPath,
    expected: {
      status: "provided differently",
      how: "the example commits its built DAR (or A4 builds it) and lists it in seed.dars for both validators; Sandtable uploads with /v2/dars and vets it",
    },
  },
  ...(["metadata", "holding", "allocation", "allocation-request"] as const).map((api): Need => ({
    id: `splice-api-token-${api}-v1`,
    kind: "dar",
    need: `splice-api-token-${api}-v1 1.0.0, a data-dependency of the licensing DAR, vetted on both participants`,
    sources: [{ file: `${Q}/daml/licensing/daml.yaml`, contains: `splice-api-token-${api}-v1-1.0.0.dar` }],
    check: CHECKS.vetted,
    expected: { status: "provided", note: "shipped and vetted by the stack's Splice apps" },
  })),
  {
    id: "test-only-dars",
    kind: "dar",
    need: "splice-amulet, splice-wallet and splice-wallet-payments 0.1.14 and four more API DARs in daml/dars, used only by the test packages of multi-package.yaml",
    sources: [{ file: `${Q}/daml/multi-package.yaml`, contains: "licensing" }],
    check: null,
    expected: { status: "provided", note: "not needed when the app runs" },
  },
  // ---- Environment ----
  {
    id: "backend-env",
    kind: "env",
    need: "LEDGER_HOST, LEDGER_PORT, REGISTRY_BASE_URI, POSTGRES_HOST/PORT/DATABASE/USERNAME/PASSWORD, SPRING_PROFILES_ACTIVE, APP_PROVIDER_PARTY and APP_PROVIDER_BACKEND_USER_TOKEN for the backend",
    sources: [{ file: `${Q}/docker/backend-service/env/app.env`, contains: "REGISTRY_BASE_URI" }],
    check: CHECKS.envValues,
    expected: {
      status: "provided differently",
      how: "every network value is in /api/env (endpoints, parties) or comes from POST /api/tokens, rendered into the example's env by A1's templates; host names become host.docker.internal; the Postgres values come from the example's own Compose file",
    },
  },
  {
    id: "pqs-env",
    kind: "env",
    need: "PQS_SOURCE_LEDGER_HOST, PQS_SOURCE_LEDGER_PORT, PQS_SOURCE_LEDGER_AUTH=OAuth, PQS_TARGET_POSTGRES_* and PQS_CONFIG with the token",
    sources: [{ file: `${Q}/docker/modules/pqs/env/app-provider/on/shared-secret.env`, contains: "PQS_SOURCE_LEDGER_AUTH=OAuth" }],
    check: CHECKS.envValues,
    expected: {
      status: "provided differently",
      how: "the same: from /api/env and POST /api/tokens, rendered into the PQS service's environment (E18 runs PQS this way)",
    },
  },
  {
    id: "ui-addresses",
    kind: "env",
    need: "Fixed addresses: APP_PROVIDER_UI_PORT 3000 and BACKEND_PORT 8080, host names app-provider.localhost and wallet.localhost:2000",
    sources: [{ file: `${Q}/config/nginx/frontend.conf`, contains: "app-provider.localhost" }],
    check: null,
    expected: {
      status: "provided differently",
      how: "Sandtable gives each app its own loopback port; the wallet URL the tenant registration passes must come from the wallet UI Sandtable serves, not a fixed host name",
    },
  },
  {
    id: "versions",
    kind: "env",
    need: "Quickstart pins Splice 0.9.4, Daml SDK 3.6.3 and PQS 3.6.2 (quickstart/.env and pqs/compose.env)",
    sources: [{ file: `${Q}/.env`, contains: "PQS_VERSION" }],
    check: null,
    expected: {
      status: "provided differently",
      how: "the stack is newer; the licensing DAR depends only on token API v1 1.0.0, which the stack ships, and PQS's tag follows the stack (E18). Running it on Sandtable's stack is a combination Quickstart has not tested",
    },
  },
  // ---- Auth ----
  {
    id: "hs256-tokens",
    kind: "auth",
    need: "HS256 tokens signed with the secret unsafe, claims sub and aud https://canton.network.global, no expiry",
    sources: [{ file: `${Q}/docker/modules/splice-onboarding/docker/utils.sh`, contains: "unsafe" }],
    check: CHECKS.jwtShape,
    expected: { status: "provided", note: "Sandtable's tokens have the same algorithm, claims and audience" },
  },
  {
    id: "participant-auth",
    kind: "auth",
    need: "Participants accept those tokens (unsafe-jwt-hmac-256 for the audience) with ledger-api-user as an admin user",
    sources: [{ file: `${Q}/docker/modules/localnet/conf/canton/app-provider/app-auth.conf`, contains: "unsafe-jwt-hmac-256" }],
    check: CHECKS.jsonApi,
    expected: { status: "provided", note: "units/validator/src/config.ts configures every generated participant the same way" },
  },
  {
    id: "validator-auth",
    kind: "auth",
    need: "Validator apps accept the same tokens (hs-256-unsafe) for their wallet and scan-proxy endpoints",
    sources: [{ file: `${Q}/docker/modules/localnet/conf/splice/app-user/app-auth.conf`, contains: "hs-256-unsafe" }],
    check: CHECKS.scanProxy,
    expected: { status: "provided", note: "units/validator/src/config.ts" },
  },
];

// ---- Verdicts ---------------------------------------------------------------------------------

export interface Observation {
  // True when the check passed, false when it failed, null when it could not be run.
  ok: boolean | null;
  detail: string;
  evidence?: unknown;
  // When a failed check still leaves a way to provide the need, the verdict that says how. Without
  // it, a failed check makes the need missing.
  instead?: Verdict;
}

export interface Row {
  id: string;
  kind: NeedKind;
  need: string;
  verdict: Verdict;
  check: CheckId | null;
  checked: string | null;
}

// The verdict for one need, from its expected verdict and its live check. A failed check on
// something expected to be provided makes it missing; one that could not run is said.
export function verdictOf(need: Need, observations: Partial<Record<CheckId, Observation>>): Row {
  const seen = need.check === null ? undefined : observations[need.check];
  let verdict: Verdict = need.expected;
  if (seen?.ok === false && need.expected.status !== "missing")
    verdict = seen.instead ?? { status: "missing", what: `${seen.detail} (live check ${need.check})` };
  const checked =
    need.check === null
      ? null
      : seen === undefined || seen.ok === null
        ? `not checked: ${seen?.detail ?? "the check did not run"}`
        : `${seen.ok ? "passed" : "failed"}: ${seen.detail}`;
  return { id: need.id, kind: need.kind, need: need.need, verdict, check: need.check, checked };
}

// "provided", "provided differently: how", or "missing: what", as the brief asks.
export function verdictText(verdict: Verdict): string {
  if (verdict.status === "provided") return verdict.note ? `provided (${verdict.note})` : "provided";
  if (verdict.status === "provided differently") return `provided differently: ${verdict.how}`;
  return `missing: ${verdict.what}`;
}

export function countVerdicts(rows: readonly Row[]): Record<Verdict["status"], number> {
  const counts = { provided: 0, "provided differently": 0, missing: 0 };
  for (const row of rows) counts[row.verdict.status] += 1;
  return counts;
}

// What A5 must add, one line per missing need.
export function missingList(rows: readonly Row[]): string[] {
  return rows.filter((row) => row.verdict.status === "missing").map((row) => `${row.id}: ${(row.verdict as { what: string }).what}`);
}

// Checks the table's sources against a local checkout. `read` returns a file's text, or null when it
// is not there. Answers counts and the mismatches, by file path inside the repository only.
export async function confirmSources(read: (file: string) => Promise<string | null>): Promise<{ confirmed: number; mismatched: string[]; absent: string[] }> {
  let confirmed = 0;
  const mismatched: string[] = [];
  const absent = new Set<string>();
  const seen = new Set<string>();
  for (const need of NEEDS) {
    for (const source of need.sources) {
      const key = `${source.file}#${source.contains}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const text = await read(source.file);
      if (text === null) absent.add(source.file);
      else if (text.includes(source.contains)) confirmed += 1;
      else mismatched.push(`${source.file} does not contain "${source.contains}"`);
    }
  }
  return { confirmed, mismatched, absent: [...absent].sort() };
}

// ---- Requests in Quickstart's shapes ------------------------------------------------------------

// The Splice packages the licensing DAR depends on (daml/licensing/daml.yaml data-dependencies).
export const REQUIRED_SPLICE_PACKAGES: readonly { name: string; version: string }[] = ["metadata", "holding", "allocation", "allocation-request"].map(
  (api) => ({
    name: `splice-api-token-${api}-v1`,
    version: "1.0.0",
  }),
);

// POST /v2/users as utils.sh create_user sends it.
export function quickstartCreateUser(userId: string, userName: string, primaryParty: string): Record<string, unknown> {
  return {
    user: { id: userId, isDeactivated: false, primaryParty, identityProviderId: "", metadata: { resourceVersion: "", annotations: { username: userName } } },
    rights: [],
  };
}

// POST /v2/users/<id>/rights as utils.sh grant_rights sends it, for "ActAs" and "ReadAs".
export function quickstartGrantRights(userId: string, party: string, rights: readonly ("ActAs" | "ReadAs")[]): Record<string, unknown> {
  const wire = { ActAs: "CanActAs", ReadAs: "CanReadAs" } as const;
  return { userId, identityProviderId: "", rights: rights.map((right) => ({ kind: { [wire[right]]: { value: { party } } } })) };
}

// POST /v2/commands/submit-and-wait with every field create-app-install-request's run.sh sends
// (applicationId, workflowId, submissionId, domainId "", deduplicationPeriod Empty, empty
// disclosedContracts and packageIdSelectionPreference), for any create command.
export function quickstartSubmit(input: {
  templateId: string;
  createArguments: Record<string, unknown>;
  applicationId: string;
  commandId: string;
  party: string;
}): Record<string, unknown> {
  return {
    commands: [{ CreateCommand: { templateId: input.templateId, createArguments: input.createArguments } }],
    workflowId: "create-app-install-request",
    applicationId: input.applicationId,
    commandId: input.commandId,
    deduplicationPeriod: { Empty: {} },
    actAs: [input.party],
    readAs: [input.party],
    submissionId: "create-app-install-request",
    disclosedContracts: [],
    domainId: "",
    packageIdSelectionPreference: [],
  };
}

// The same command with the pinned JSON Ledger API's field names (JsCommands: userId, no domainId).
export function currentSubmit(input: {
  templateId: string;
  createArguments: Record<string, unknown>;
  userId: string;
  commandId: string;
  party: string;
}): Record<string, unknown> {
  return {
    commands: [{ CreateCommand: { templateId: input.templateId, createArguments: input.createArguments } }],
    userId: input.userId,
    commandId: input.commandId,
    actAs: [input.party],
    readAs: [input.party],
  };
}

// Names and versions each participant vets, from POST /v2/package-vetting/list, keyed by the unit a
// participant id starts with ("bank-a::1220..." is bank-a).
export function vettedByUnit(json: unknown, units: readonly string[]): Record<string, Set<string>> {
  const result: Record<string, Set<string>> = Object.fromEntries(units.map((unit) => [unit, new Set<string>()]));
  const entries = (json as { vettedPackages?: unknown } | null)?.vettedPackages;
  if (!Array.isArray(entries)) return result;
  for (const entry of entries as { participantId?: unknown; packages?: unknown }[]) {
    const unit = units.find((id) => typeof entry.participantId === "string" && entry.participantId.startsWith(`${id}::`));
    if (unit === undefined || !Array.isArray(entry.packages)) continue;
    for (const item of entry.packages as { packageName?: unknown; packageVersion?: unknown }[]) {
      if (typeof item.packageName === "string") result[unit]?.add(`${item.packageName}@${typeof item.packageVersion === "string" ? item.packageVersion : "?"}`);
    }
  }
  return result;
}

export function missingPackages(vetted: ReadonlySet<string>, required = REQUIRED_SPLICE_PACKAGES): string[] {
  return required.map((pkg) => `${pkg.name}@${pkg.version}`).filter((key) => !vetted.has(key));
}

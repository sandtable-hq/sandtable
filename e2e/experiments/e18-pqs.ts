// What experiment E18 knows about the Participant Query Store before it runs, and the plain logic it
// runs with (PLAN.md section 18, phase A0: "PQS on a shared-layout participant: image, license, token
// auth"). Tested in e18-pqs.test.ts without Docker.
//
// Sources, read before any live run (2026-12-01):
//   docs.canton.network/sdks-tools/development-tools/pqs           image reference, Compatibility
//     ("PQS 3.6 supports Canton 3.5 and 3.6"), standalone setup, the exhaustive Helm values
//   docs.canton.network/sdks-tools/development-tools/pqs/configure  configuration sources (HOCON
//     --config, command line, -D, environment), --pipeline-filter-parties, --pipeline-ledger-start
//   docs.canton.network/sdks-tools/development-tools/pqs/operate    "Ledger authentication": OAuth
//     client credentials, or a static token with --pipeline-oauth-accesstoken; PQS authenticates as a
//     Ledger API user; custom Daml claims tokens are not supported; health on 127.0.0.1:8080
//   docs.canton.network/global-synchronizer/release-notes/canton-releases/3-6-1  Scribe renamed PQS;
//     PQS_ environment variables (PQS_TARGET_POSTGRES_HOST); Postgres credentials now mandatory
//   docs.canton.network/global-synchronizer/release-notes/canton-releases/3-7-0  "No changes to the
//     Participant Query Store in this release"
//   docs.canton.network/appdev/reference/pqs-sql-reference         active/creates(name), names
//     `<package>:<module>:<template>`
//   The registry, read without credentials (docker manifest inspect and docker buildx imagetools
//     inspect with an empty DOCKER_CONFIG, nothing pulled): tag 3.7.4 exists for linux/amd64 (308.7 MB
//     compressed) and linux/arm64 (304.3 MB); 3.7.3, 3.7.0 and 3.6.2 exist too. The 3.7.4 image runs
//     `java -jar pqs.jar` as user 1001, labels version 3.7.4, created 2026-11-24, and carries no license
//     label and no license variable.
//   CN Quickstart at commit 2cf01ceff42ce32d26c692170e3253a2bfd48f12: docker/modules/pqs/compose.yaml,
//     compose.env (PQS_VERSION 3.6.2, for its Splice 0.9.4), env/pqs.env, env/app-provider/on/
//     shared-secret.env (PQS_SOURCE_LEDGER_AUTH=OAuth, PQS_CONFIG), onboarding/app-provider/env.sh
//     (a user app-provider-pqs-user with ReadAs on the provider party, and its token written as
//     pipeline.oauth.accessToken), README.md and terms.md.
//
// What the docs do not settle: the license PQS is distributed under. The current pages name no terms
// and no key; older "Enterprise" overview pages listed PQS as enterprise-only (a web search result;
// those pages now redirect to docs.canton.network and say nothing of it). Quickstart's README says its
// features work without a Daml Enterprise license, and its terms.md is a Digital Asset license for
// "the Software" for evaluation and education that does not say which binaries it covers.

export const PQS_REPOSITORY = "europe-docker.pkg.dev/da-images/public/docker/participant-query-store";

// Environment variables the experiment reads.
export const PQS_ENV = {
  // 1 lets the experiment pull the PQS image when it is not local. The runbook asks first.
  pull: "SANDTABLE_QUAL_PQS_PULL",
  // Another image reference, to try a different tag.
  image: "SANDTABLE_QUAL_PQS_IMAGE",
  // How PQS reaches bank-a's Ledger API: "network" (default) joins qual-a0's Docker network and uses
  // the Canton host's container name; "host" goes through host.docker.internal and the published port.
  via: "SANDTABLE_QUAL_PQS_VIA",
} as const;

// The PQS image for a stack: PQS is released with Canton, one tag per Canton release, and each minor
// supports the Canton minor it was built with and the one before (the Compatibility table). So the
// stack's Canton version is the tag.
export function pqsImage(cantonVersion: string, override?: string): string {
  const chosen = override?.trim();
  if (chosen) return chosen;
  if (!/^\d+\.\d+\.\d+$/.test(cantonVersion)) throw new Error(`"${cantonVersion}" is not a Canton version`);
  return `${PQS_REPOSITORY}:${cantonVersion}`;
}

// Sizes read from the registry for the 3.7.4 tag, for the runbook to say before it asks to pull.
export const PQS_COMPRESSED_MB = { "linux/arm64": 304, "linux/amd64": 309 } as const;

// Facts the docs settle, each with where it was read. E18 records them with the live results.
export const PQS_DOC_FACTS = {
  image: {
    fact: `${PQS_REPOSITORY}:<version>, also shipped as pqs.jar in the Daml SDK (dpm install). Tags follow Canton releases; 3.7.4 exists for linux/amd64 and linux/arm64`,
    source: "docs.canton.network/sdks-tools/development-tools/pqs (Docker Image, Compatibility) and the registry's manifests",
  },
  pullable: {
    fact: "The repository is da-images/public: its manifests and image configuration were read with no credentials at all (an empty DOCKER_CONFIG)",
    source: "docker manifest inspect and docker buildx imagetools inspect on 2026-12-01, nothing pulled",
  },
  compatibility: {
    fact: "PQS supports the current and the previous Canton minor version (PQS 3.6 supports Canton 3.5 and 3.6), Java 17 and 21, PostgreSQL 14 to 18",
    source: "docs.canton.network/sdks-tools/development-tools/pqs (Compatibility)",
  },
  auth: {
    fact: "With --source-ledger-auth OAuth, PQS uses OAuth 2.0 client credentials, or a static access token given with --pipeline-oauth-accesstoken (not refreshed). It connects as a Ledger API user named by the token; custom Daml claims tokens are not supported. Without auth it connects to a ledger with none",
    source: "docs.canton.network/sdks-tools/development-tools/pqs/operate (Ledger authentication, Static access token)",
  },
  sharedSecret: {
    fact: "CN Quickstart in shared-secret mode creates app-provider-pqs-user with ReadAs on the provider party, signs an HS256 token for it with the secret unsafe, and gives PQS PQS_SOURCE_LEDGER_AUTH=OAuth plus a HOCON file with pipeline.oauth.accessToken",
    source: "cn-quickstart@2cf01ce docker/modules/pqs/env/app-provider/on/shared-secret.env and onboarding/app-provider/env.sh",
  },
  configuration: {
    fact: "Configured by HOCON (--config, PQS_CONFIG), command line, -D properties, or PQS_ variables: the participant (--source-ledger-host/-port), its own Postgres (--target-postgres-host/-port/-database/-username/-password, credentials mandatory since 3.6.1), which parties (--pipeline-filter-parties, default all the user may read) and templates (--pipeline-filter-contracts), and where to start (--pipeline-ledger-start). Run as `pipeline ledger postgres-document`. It fetches packages from the participant itself",
    source: "docs.canton.network/sdks-tools/development-tools/pqs/configure, pqs/operate, canton-releases/3-6-1",
  },
  license: {
    fact: "No page states PQS's license terms, and no configuration or image variable takes a license key. The current docs ship it in the Daml SDK and a public registry; older Enterprise overview pages listed it as enterprise-only",
    source: "docs.canton.network PQS pages; the 3.7.4 image's configuration; cn-quickstart@2cf01ce README.md and terms.md",
  },
} as const;

// ---- Running it ---------------------------------------------------------------------------------

export const PQS_SECRET_ENV = ["PQS_PIPELINE_OAUTH_ACCESSTOKEN", "PQS_TARGET_POSTGRES_PASSWORD"] as const;
export const POSTGRES_SECRET_ENV = ["POSTGRES_PASSWORD"] as const;

// The PQS command: read the ledger, write Postgres documents (the docs, and Quickstart's compose.yaml).
export const PQS_COMMAND = ["pipeline", "ledger", "postgres-document"] as const;

export interface PqsTarget {
  ledgerHost: string;
  ledgerPort: number;
  // PQS's own Postgres. With PQS in the Postgres container's network namespace it is 127.0.0.1:5432.
  dbHost: string;
  dbPort: number;
  database: string;
  dbUser: string;
}

// PQS's variables that hold no secret. The token and the Postgres password go by name only
// (PQS_SECRET_ENV). Variable names follow the PQS_ convention of the 3.6.1 release notes:
// --target-postgres-username is PQS_TARGET_POSTGRES_USERNAME.
export function pqsEnv(target: PqsTarget): Record<string, string> {
  return {
    PQS_SOURCE_LEDGER_HOST: target.ledgerHost,
    PQS_SOURCE_LEDGER_PORT: String(target.ledgerPort),
    PQS_SOURCE_LEDGER_AUTH: "OAuth",
    PQS_TARGET_POSTGRES_HOST: target.dbHost,
    PQS_TARGET_POSTGRES_PORT: String(target.dbPort),
    PQS_TARGET_POSTGRES_DATABASE: target.database,
    PQS_TARGET_POSTGRES_USERNAME: target.dbUser,
    // From the start of the participant's ledger, so contracts made before PQS started are read too.
    PQS_PIPELINE_LEDGER_START: "Oldest",
    // A small heap for a small ledger. The image's JAVA_TOOL_OPTIONS (its telemetry agent) stays.
    _JAVA_OPTIONS: "-Xmx512m",
  };
}

export function postgresEnv(database: string, user: string): Record<string, string> {
  return { POSTGRES_DB: database, POSTGRES_USER: user };
}

// ---- Reading what PQS wrote ---------------------------------------------------------------------

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;
const QUALIFIED_NAME = /^[A-Za-z0-9_.-]+:[A-Za-z0-9_.]+:[A-Za-z0-9_]+$/;

// The schema PQS put its SQL API in: where the function `creates` is.
export function schemaOfCreatesSql(): string {
  return "select n.nspname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where p.proname = 'creates' order by 1 limit 1";
}

// Contract ids PQS has for a template, created or archived, through its SQL API.
export function contractIdsSql(schema: string, qualifiedName: string): string {
  if (!IDENTIFIER.test(schema)) throw new Error(`"${schema}" is not a plain schema name`);
  if (!QUALIFIED_NAME.test(qualifiedName)) throw new Error(`"${qualifiedName}" is not <package>:<module>:<template>`);
  return `set search_path to ${schema}, public; select contract_id from creates('${qualifiedName}')`;
}

// The psql command that runs one query inside the Postgres container and prints bare rows.
export function psqlCommand(user: string, database: string, sql: string): string[] {
  return ["psql", "-U", user, "-d", database, "-At", "-v", "ON_ERROR_STOP=1", "-c", sql];
}

// psql -At output: one value per line. `set` prints "SET" first, which is not a row.
export function psqlRows(output: string): string[] {
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && line !== "SET");
}

// What PQS's log says, in a few words, for a finding. Lines are redacted by the caller.
export function readPqsLog(log: string): { authFailed: boolean; licenseLines: string[]; errorLines: string[] } {
  const lines = log.split("\n");
  return {
    authFailed: lines.some((line) => /UNAUTHENTICATED|PERMISSION_DENIED|invalid token|401 Unauthorized/i.test(line)),
    licenseLines: lines.filter((line) => /licen[cs]e/i.test(line)).slice(0, 5),
    errorLines: lines.filter((line) => /\b(ERROR|FATAL|Exception)\b/.test(line)).slice(0, 8),
  };
}

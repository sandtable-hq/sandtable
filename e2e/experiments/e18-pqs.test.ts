import assert from "node:assert/strict";
import { test } from "node:test";
import { compressedSizes, runArgs } from "./services-docker.ts";
import {
  contractIdsSql,
  PQS_COMMAND,
  PQS_DOC_FACTS,
  PQS_REPOSITORY,
  PQS_SECRET_ENV,
  pqsEnv,
  pqsImage,
  psqlCommand,
  psqlRows,
  readPqsLog,
  schemaOfCreatesSql,
} from "./e18-pqs.ts";

test("pqsImage tags the public repository with the stack's Canton version, unless overridden", () => {
  assert.equal(pqsImage("9.8.7"), `${PQS_REPOSITORY}:9.8.7`);
  assert.equal(pqsImage("9.8.7", " registry.example/pqs:1.0.0 "), "registry.example/pqs:1.0.0");
  assert.equal(pqsImage("9.8.7", ""), `${PQS_REPOSITORY}:9.8.7`);
  assert.throws(() => pqsImage("latest"));
  assert.ok(PQS_REPOSITORY.includes("/public/"), "the repository the docs name is the public one");
});

test("pqsEnv authenticates with a token passed by name, reads from the oldest offset, and holds no secret", () => {
  const env = pqsEnv({ ledgerHost: "st-qual-a0-canton", ledgerPort: 36101, dbHost: "127.0.0.1", dbPort: 5432, database: "pqs", dbUser: "pqs" });
  assert.equal(env.PQS_SOURCE_LEDGER_AUTH, "OAuth");
  assert.equal(env.PQS_SOURCE_LEDGER_PORT, "36101");
  assert.equal(env.PQS_PIPELINE_LEDGER_START, "Oldest");
  for (const name of PQS_SECRET_ENV) assert.equal(env[name], undefined, `${name} is passed by name only`);
  assert.ok(!Object.keys(env).some((name) => /TOKEN|PASSWORD/.test(name)));
  // The docker arguments carry the secrets' names, never their values.
  const args = runArgs({
    name: "st-qual-a0-e18-pqs",
    experiment: "E18",
    image: "x",
    env,
    secretEnv: PQS_SECRET_ENV,
    network: "container:st-qual-a0-e18-pqs-db",
    command: PQS_COMMAND,
  });
  assert.ok(args.includes("PQS_PIPELINE_OAUTH_ACCESSTOKEN"));
  assert.ok(args.includes("PQS_TARGET_POSTGRES_PASSWORD"));
  assert.deepEqual(args.slice(-3), ["pipeline", "ledger", "postgres-document"]);
});

test("SQL is built only from plain names", () => {
  assert.match(schemaOfCreatesSql(), /proname = 'creates'/);
  assert.equal(
    contractIdsSql("public", "sandtable-hello:Hello:Token"),
    "set search_path to public, public; select contract_id from creates('sandtable-hello:Hello:Token')",
  );
  assert.throws(() => contractIdsSql("public; drop table x", "a:B:C"));
  assert.throws(() => contractIdsSql("public", "a:B:C'); drop table x; --"));
  assert.throws(() => contractIdsSql("public", "Hello:Token"));
  assert.deepEqual(psqlCommand("pqs", "pqs", "select 1"), ["psql", "-U", "pqs", "-d", "pqs", "-At", "-v", "ON_ERROR_STOP=1", "-c", "select 1"]);
});

test("psqlRows drops blank lines and the SET of search_path", () => {
  assert.deepEqual(psqlRows("SET\n00abc\n00def\n\n"), ["00abc", "00def"]);
  assert.deepEqual(psqlRows(""), []);
});

test("readPqsLog notices authentication failures, license lines, and errors", () => {
  const log = ["INFO starting pipeline", "ERROR io.grpc.StatusRuntimeException: UNAUTHENTICATED: invalid token", "WARN license check skipped"].join("\n");
  assert.deepEqual(readPqsLog(log), {
    authFailed: true,
    licenseLines: ["WARN license check skipped"],
    errorLines: ["ERROR io.grpc.StatusRuntimeException: UNAUTHENTICATED: invalid token"],
  });
  assert.deepEqual(readPqsLog("INFO ready"), { authFailed: false, licenseLines: [], errorLines: [] });
});

test("compressedSizes sums the layers per platform of a verbose manifest list", () => {
  const verbose = [
    { Descriptor: { platform: { os: "linux", architecture: "arm64" } }, OCIManifest: { layers: [{ size: 300e6 }, { size: 4.3e6 }] } },
    { Descriptor: { platform: { os: "linux", architecture: "amd64" } }, SchemaV2Manifest: { layers: [{ size: 308.7e6 }] } },
    { Descriptor: { platform: { os: "unknown", architecture: "unknown" } }, OCIManifest: { layers: [{ size: 1 }] } },
  ];
  assert.deepEqual(compressedSizes(verbose), { "linux/arm64": 304, "linux/amd64": 309 });
  assert.deepEqual(compressedSizes(null), {});
});

test("every documented fact names where it was read", () => {
  for (const [name, entry] of Object.entries(PQS_DOC_FACTS)) {
    assert.ok(entry.fact.length > 20, `${name} states a fact`);
    assert.ok(entry.source.length > 10, `${name} names a source`);
  }
});

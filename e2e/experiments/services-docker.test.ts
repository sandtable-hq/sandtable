import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StackManifestSchema } from "@sandtable/model";
import { stackCacheDir } from "@sandtable/runtime";
import { composeEnvDefault, isThrowawayName, readStack, runArgs, stackImage, stackPostgresImage, throwawayName } from "./services-docker.ts";

test("throwaway names belong to one experiment of the qual-a0 network", () => {
  assert.equal(throwawayName("E18", "pqs"), "st-qual-a0-e18-pqs");
  assert.ok(isThrowawayName("st-qual-a0-e17-wallet-ui"));
  assert.ok(!isThrowawayName("st-qual-a0-canton"));
  assert.ok(!isThrowawayName("postgres"));
  assert.throws(() => throwawayName("pqs", "db"));
  assert.throws(() => throwawayName("E18", "Db"));
});

test("runArgs: --rm, --pull never, labels, loopback ports, and secrets by name only", () => {
  const args = runArgs({
    name: "st-qual-a0-e18-pqs",
    experiment: "E18",
    image: "registry.example/pqs:1.2.3",
    env: { PQS_SOURCE_LEDGER_HOST: "canton" },
    secretEnv: ["PQS_PIPELINE_OAUTH_ACCESSTOKEN"],
    publish: [{ hostPort: 40001, containerPort: 8080 }],
    network: "st-qual-a0",
    memoryMB: 1024,
    command: ["pipeline", "ledger", "postgres-document"],
  });
  assert.deepEqual(args, [
    "run",
    "--rm",
    "--detach",
    "--pull",
    "never",
    "--name",
    "st-qual-a0-e18-pqs",
    "--label",
    "sandtable.qual=a0",
    "--label",
    "sandtable.experiment=E18",
    "--memory",
    "1024m",
    "--network",
    "st-qual-a0",
    "--publish",
    "127.0.0.1:40001:8080",
    "--env",
    "PQS_SOURCE_LEDGER_HOST=canton",
    "--env",
    "PQS_PIPELINE_OAUTH_ACCESSTOKEN",
    "registry.example/pqs:1.2.3",
    "pipeline",
    "ledger",
    "postgres-document",
  ]);
});

test("runArgs refuses other names, another experiment's name, and a secret with its value", () => {
  assert.throws(() => runArgs({ name: "pqs", experiment: "E18", image: "x" }), /not a throwaway container name/);
  assert.throws(() => runArgs({ name: "st-qual-a0-e17-pqs", experiment: "E18", image: "x" }), /does not belong to E18/);
  assert.throws(() => runArgs({ name: "st-qual-a0-e18-pqs", experiment: "E18", image: "x", env: { TOKEN: "v" }, secretEnv: ["TOKEN"] }), /secret/);
});

// Lines in the form upstream's localnet/compose.env uses, with made-up values.
const COMPOSE_ENV = `## Variables for substitution
IMAGE_REPO=\${IMAGE_REPO:-registry.example/splice/docker/} # Publicly released images

POSTGRES_VERSION=\${POSTGRES_VERSION:-99.1-test@sha256:0123}
DOCKER_NETWORK=\${DOCKER_NETWORK:-localnet}
PLAIN="quoted value"
`;

test("composeEnvDefault reads NAME=${NAME:-default}, plain values, and drops trailing comments", () => {
  assert.equal(composeEnvDefault(COMPOSE_ENV, "IMAGE_REPO"), "registry.example/splice/docker/");
  assert.equal(composeEnvDefault(COMPOSE_ENV, "DOCKER_NETWORK"), "localnet");
  assert.equal(composeEnvDefault(COMPOSE_ENV, "PLAIN"), "quoted value");
  assert.equal(composeEnvDefault(COMPOSE_ENV, "MISSING"), null);
});

test("the stack's images are named the way upstream's compose.yaml names them", () => {
  assert.equal(stackImage(COMPOSE_ENV, "wallet-web-ui", "9.9.9"), "registry.example/splice/docker/wallet-web-ui:9.9.9");
  assert.equal(stackPostgresImage(COMPOSE_ENV), "postgres:99.1-test@sha256:0123");
  assert.equal(stackImage("", "wallet-web-ui", "9.9.9"), null);
});

test("readStack finds upstream's compose.env in the network's own folder first, then the repository's", async () => {
  const repo = join(import.meta.dirname, "..", "..");
  const stackId = "splice-0.10.3";
  const manifest = StackManifestSchema.parse(JSON.parse(await readFile(join(repo, "stacks", `${stackId}.json`), "utf8")));
  const project = await mkdtemp(join(tmpdir(), "st-readstack-"));
  try {
    const cached = join(stackCacheDir(manifest, join(project, ".sandtable", "cache", "upstream")), "localnet");
    await mkdir(cached, { recursive: true });
    await writeFile(join(cached, "compose.env"), "POSTGRES_VERSION=18-test\n");
    assert.equal((await readStack(repo, stackId, [project])).composeEnv, "POSTGRES_VERSION=18-test\n");
    assert.notEqual((await readStack(repo, stackId, [join(project, "missing")])).composeEnv, "POSTGRES_VERSION=18-test\n");
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

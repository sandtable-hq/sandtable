// Experiment E11: how much does a validator cost when nodes share Java processes?
//
// Upstream LocalNet runs every participant in one `canton` process and every Splice app in
// one `splice` process. This experiment uses that layout unmodified for the SV and one
// validator, then adds more validators to the same two processes through the config
// include slot upstream reserves for its `app-user` role, and measures memory.
//
// Each added validator is a real Canton participant and a real Splice validator app.
// Nothing is simulated. They only stop having a Java process each.
//
//   node e2e/spike/e11-packed.ts --extra 0     SV and one validator, as upstream ships it
//   node e2e/spike/e11-packed.ts --extra 5     the same plus five more validators
//   node e2e/spike/e11-packed.ts --stop        stop it, keeping data
//   node e2e/spike/e11-packed.ts --down        remove it and its data

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { resultsDir, upstreamDir, workDir } from "./lib/paths.ts";
import { http, sleep } from "./lib/probe.ts";
import { run, runOk } from "./lib/sh.ts";
import { ensureUpstream, readManifest } from "./lib/stack.ts";
import { toYaml, type YamlValue } from "./lib/yaml.ts";

const { values } = parseArgs({
  options: {
    extra: { type: "string", default: "0" },
    stop: { type: "boolean", default: false },
    down: { type: "boolean", default: false },
    "canton-heap": { type: "string" },
    "splice-heap": { type: "string" },
    // Database connections per added node. Upstream gives every node a pool of 32.
    "participant-pool": { type: "string" },
    "validator-pool": { type: "string" },
    stack: { type: "string", default: "splice-0.10.3" },
  },
});

const stack = await readManifest(values.stack);
await ensureUpstream(stack);
const localnet = join(upstreamDir(stack.id), "localnet");
const gen = join(workDir, "spike", "packed");
const project = "wb-packed";
const audience = "https://canton.network.global";
const extra = Number(values.extra);

// Variables upstream's compose.env expects to find in the environment.
const env = {
  LOCALNET_DIR: localnet,
  IMAGE_TAG: stack.splice,
  DOCKER_NETWORK: project,
  SV_PROFILE: "on",
  APP_PROVIDER_PROFILE: "on",
  // The app-user role is off. Its include slot is where the added validators go.
  APP_USER_PROFILE: "off",
  // The host already has something on 5432.
  DB_PORT: "25432",
  // Upstream derives this from the network name. A hint must be <organization>-<function>-<number>,
  // so a network name with a hyphen in it produces an invalid one.
  PARTY_HINT: "wbpacked-localparty-1",
};

const composeArgs = [
  "compose",
  "-p",
  project,
  "--project-directory",
  localnet,
  "--env-file",
  join(localnet, "compose.env"),
  "--env-file",
  join(localnet, "env", "common.env"),
  "-f",
  join(localnet, "compose.yaml"),
  "-f",
  join(localnet, "resource-constraints.yaml"),
  "-f",
  join(gen, "overlay.yaml"),
  "--profile",
  "sv",
  "--profile",
  "app-provider",
];

interface Extra {
  name: string;
  ledger: number;
  admin: number;
  validatorApi: number;
  json: number;
  health: number;
  grpcHealth: number;
}

// Ports inside the shared containers, one block of 100 per added validator, from 6100.
function extraValidator(index: number): Extra {
  const base = (60 + index) * 100;
  return { name: `val${index}`, ledger: base + 1, admin: base + 2, validatorApi: base + 3, json: base + 75, health: base, grpcHealth: base + 61 };
}
const extras = Array.from({ length: extra }, (_, index) => extraValidator(index + 1));

// One added validator is these few lines in each process, modeled on upstream's app-user files.
function cantonConf(list: Extra[]): string {
  return list
    .map(
      (v) => `canton.participants.${v.name} = \${_participant} {
  storage.config.properties.databaseName = "participant-${v.name}"
${values["participant-pool"] ? `  storage.parameters.max-connections = ${values["participant-pool"]}\n` : ""}  monitoring {
    http-health-server.port = ${v.health}
    grpc-health-server.port = ${v.grpcHealth}
  }
  http-ledger-api.port = ${v.json}
  admin-api.port = ${v.admin}
  ledger-api.port = ${v.ledger}
}
`,
    )
    .join("\n");
}

function cantonAuthConf(list: Extra[]): string {
  return list
    .map(
      (v) => `canton.participants.${v.name} {
  ledger-api {
    auth-services = [{
      type = unsafe-jwt-hmac-256
      target-audience = "${audience}"
      secret = "unsafe"
    }]
    user-management-service.additional-admin-user-id = "ledger-api-user"
  }
}
`,
    )
    .join("\n");
}

function spliceConf(list: Extra[], secrets: Record<string, string>): string {
  return list
    .map(
      (v) => `canton.validator-apps.${v.name}-validator_backend = \${_validator_backend} {
  onboarding.secret = ${JSON.stringify(secrets[v.name] ?? "")}
  storage.config.properties.databaseName = "validator-${v.name}"
${values["validator-pool"] ? `  storage.parameters.max-connections = ${values["validator-pool"]}\n` : ""}  admin-api.port = ${v.validatorApi}
  participant-client {
    admin-api.client-config.port = ${v.admin}
    ledger-api.client-config.port = ${v.ledger}
  }
  validator-party-hint = "wb-${v.name}-1"
  canton-identifier-config.participant = "${v.name}"
  domains.global.buy-extra-traffic {
    min-topup-interval = \${MIN_TRAFFIC_TOPUP_INTERVAL}
    target-throughput = \${TARGET_TRAFFIC_THROUGHPUT}
  }
}
`,
    )
    .join("\n");
}

function spliceAuthConf(list: Extra[]): string {
  return list
    .map(
      (v) => `canton.validator-apps.${v.name}-validator_backend {
  participant-client = {
    ledger-api.auth-config = {
      type = "self-signed"
      user = "ledger-api-user"
      audience = "${audience}"
      secret = "unsafe"
    }
    admin-api.auth-config.type = "none"
  }
  auth = {
    algorithm = "hs-256-unsafe"
    audience = "${audience}"
    secret = "unsafe"
  }
  ledger-api-user = "ledger-api-user"
  validator-wallet-users.0 = "${v.name}"
}
`,
    )
    .join("\n");
}

function javaOptions(heapMiB: string): string {
  return `-XX:-UseCompressedOops -Xms512m -Xmx${heapMiB}m -XX:-UseBASE64Intrinsics`;
}

async function writeGenerated(list: Extra[], secrets: Record<string, string>): Promise<void> {
  await mkdir(join(gen, "canton"), { recursive: true });
  await mkdir(join(gen, "splice"), { recursive: true });
  await writeFile(join(gen, "canton", "app.conf"), cantonConf(list));
  await writeFile(join(gen, "canton", "app-auth.conf"), cantonAuthConf(list));
  await writeFile(join(gen, "splice", "app.conf"), spliceConf(list, secrets), { mode: 0o644 });
  await writeFile(join(gen, "splice", "app-auth.conf"), spliceAuthConf(list));

  const publish = (port: number): string => `127.0.0.1:${port}:${port}`;
  const databases: Record<string, YamlValue> = {};
  list.forEach((v, index) => {
    databases[`CREATE_DATABASE_${30 + 2 * index}`] = `participant-${v.name}`;
    databases[`CREATE_DATABASE_${31 + 2 * index}`] = `validator-${v.name}`;
  });
  const canton: Record<string, YamlValue> = { restart: "no", ports: list.flatMap((v) => [publish(v.ledger), publish(v.admin), publish(v.json)]) };
  // Scan and the SV app are published so the script can ask for onboarding secrets.
  const splice: Record<string, YamlValue> = { restart: "no", ports: ["127.0.0.1:25012:5012", "127.0.0.1:25014:5014", ...list.map((v) => publish(v.validatorApi))] };
  if (list.length > 0) {
    canton.volumes = [`${join(gen, "canton")}:/app/app-user/on:ro`];
    splice.volumes = [`${join(gen, "splice")}:/app/app-user/on:ro`];
  }
  if (values["canton-heap"]) canton.environment = { _JAVA_OPTIONS: javaOptions(values["canton-heap"]) };
  if (values["splice-heap"]) splice.environment = { _JAVA_OPTIONS: javaOptions(values["splice-heap"]) };
  const services: Record<string, YamlValue> = { canton, splice, nginx: { restart: "no" } };
  if (list.length > 0) services.postgres = { environment: databases };
  await writeFile(join(gen, "overlay.yaml"), toYaml({ services }));
}

async function compose(args: string[], live = false) {
  return run("docker", [...composeArgs, ...args], { env, live });
}

const secretsFile = join(gen, "secrets.json");
async function loadSecrets(): Promise<Record<string, string>> {
  try {
    return JSON.parse(await readFile(secretsFile, "utf8")) as Record<string, string>;
  } catch {
    return {};
  }
}

if (values.stop || values.down) {
  await writeGenerated(extras, await loadSecrets());
  const result = await compose(values.down ? ["down", "-v", "--remove-orphans"] : ["stop"], true);
  process.exit(result.code);
}

// The one-container-per-component units cannot run at the same time: not enough memory.
for (const other of ["wb-spike-val-a", "wb-spike-global"]) {
  await run("docker", ["compose", "-p", other, "stop"]);
}

const ready = async (port: number, path: string): Promise<boolean> => (await http(`http://127.0.0.1:${port}${path}`)).status === 200;

async function waitReady(label: string, checks: (() => Promise<boolean>)[], timeoutMs: number): Promise<number> {
  const started = Date.now();
  let lastLog = 0;
  for (;;) {
    const results = await Promise.all(checks.map((check) => check()));
    const elapsed = Date.now() - started;
    if (results.every(Boolean)) return Math.round(elapsed / 1000);
    const exited = (await runOk("docker", ["ps", "-a", "--filter", `label=com.docker.compose.project=${project}`, "--filter", "status=exited", "--format", "{{.Names}} {{.Status}}"]))
      .split("\n")
      .filter((line) => line && !line.includes("Exited (0)"));
    if (exited.length > 0) throw new Error(`${label}: containers exited: ${exited.join("; ")}`);
    if (elapsed > timeoutMs) throw new Error(`${label}: not ready after ${Math.round(elapsed / 1000)}s (${results.filter(Boolean).length} of ${results.length} checks pass)`);
    if (elapsed - lastLog >= 30000) {
      console.log(`  waiting for ${label}: ${Math.round(elapsed / 1000)}s, ${results.filter(Boolean).length} of ${results.length} ready`);
      lastLog = elapsed;
    }
    await sleep(5000);
  }
}

const baseChecks = [
  () => ready(25012, "/api/scan/readyz"),
  () => ready(25014, "/api/sv/readyz"),
  () => ready(4903, "/api/validator/readyz"),
  () => ready(3903, "/api/validator/readyz"),
];

// Phase A: SV and one validator exactly as upstream ships them. The SV has to be up before
// it can hand out onboarding secrets for the validators that are added next.
const secrets = await loadSecrets();
const missing = extras.filter((v) => secrets[v.name] === undefined);
const timings: Record<string, number> = {};
if (missing.length > 0 || extras.length === 0) {
  const known = extras.filter((v) => secrets[v.name] !== undefined);
  await writeGenerated(known, secrets);
  const up = await compose(["up", "-d", "--remove-orphans"], true);
  if (up.code !== 0) throw new Error("compose up failed");
  timings.baseReadySeconds = await waitReady("the SV and the first validator", baseChecks, 15 * 60 * 1000);
  console.log(`SV and first validator ready after ${timings.baseReadySeconds}s`);
  for (const v of missing) {
    const probe = await http("http://127.0.0.1:25014/api/sv/v0/devnet/onboard/validator/prepare", { method: "POST" });
    if (probe.status !== 200) throw new Error(`no onboarding secret for ${v.name}: ${probe.status} ${probe.body}`);
    secrets[v.name] = probe.body.trim();
  }
  await writeFile(secretsFile, JSON.stringify(secrets) + "\n", { mode: 0o600 });
}

// Phase B: the added validators. Both shared processes restart to pick up the new config.
if (extras.length > 0) {
  await writeGenerated(extras, secrets);
  const up = await compose(["up", "-d", "--remove-orphans"], true);
  if (up.code !== 0) throw new Error("compose up failed");
  timings.allReadySeconds = await waitReady(
    `all ${extras.length + 1} validators`,
    [...baseChecks, ...extras.map((v) => () => ready(v.validatorApi, "/api/validator/readyz"))],
    20 * 60 * 1000,
  );
  console.log(`SV and ${extras.length + 1} validators ready after ${timings.allReadySeconds}s`);
}

console.log("settling for 90s before measuring memory");
await sleep(90000);

async function jvm(container: string): Promise<Record<string, number>> {
  const script =
    'pid=$(jcmd -l 2>/dev/null | grep -v -i jcmd | head -1 | cut -d" " -f1); jcmd $pid GC.run >/dev/null 2>&1; jcmd $pid GC.heap_info 2>&1; grep -E "VmRSS|Threads" /proc/$pid/status';
  const out = (await run("docker", ["exec", container, "sh", "-c", script])).stdout;
  const number = (pattern: RegExp): number => Math.round(Number(pattern.exec(out)?.[1] ?? NaN) / 1024);
  return {
    liveHeapMiB: number(/heap\s+total\s+\d+K,\s+used\s+(\d+)K/),
    heapCommittedMiB: number(/heap\s+total\s+(\d+)K/),
    metaspaceMiB: number(/Metaspace\s+used\s+(\d+)K/),
    residentMiB: number(/VmRSS:\s+(\d+)\s+kB/),
    threads: Number(/Threads:\s+(\d+)/.exec(out)?.[1] ?? NaN),
  };
}

const stats = (await runOk("docker", ["stats", "--no-stream", "--format", "{{.Name}}\t{{.MemUsage}}"]))
  .split("\n")
  .filter(Boolean)
  .map((line) => {
    const [name, usage] = line.split("\t");
    const used = /^([\d.]+)(B|KiB|MiB|GiB)/.exec(usage ?? "");
    const factor: Record<string, number> = { B: 1 / 1048576, KiB: 1 / 1024, MiB: 1, GiB: 1024 };
    return { name: name ?? "", memoryMiB: used ? Math.round(Number(used[1]) * (factor[used[2] ?? "MiB"] ?? 1)) : 0 };
  })
  .sort((a, b) => b.memoryMiB - a.memoryMiB);
const totalMiB = stats.reduce((sum, row) => sum + row.memoryMiB, 0);
for (const row of stats) console.log(`  ${String(row.memoryMiB).padStart(5)} MiB  ${row.name}`);
console.log(`total ${totalMiB} MiB for the SV and ${extras.length + 1} validators`);

const jvms = { canton: await jvm("canton"), splice: await jvm("splice") };
console.log(`  canton: ${JSON.stringify(jvms.canton)}`);
console.log(`  splice: ${JSON.stringify(jvms.splice)}`);

// Every added validator is a real one: it has its own participant id and is on the global synchronizer.
const identities = [];
for (const v of extras) {
  const token = await runOk("node", [
    "-e",
    `const c=require("node:crypto");const b=(o)=>Buffer.from(JSON.stringify(o)).toString("base64url");const h=b({alg:"HS256",typ:"JWT"})+"."+b({sub:"ledger-api-user",aud:"${audience}"});process.stdout.write(h+"."+c.createHmac("sha256","unsafe").update(h).digest("base64url"))`,
  ]);
  const headers = { Authorization: `Bearer ${token}` };
  const id = await http(`http://127.0.0.1:${v.json}/v2/parties/participant-id`, { headers });
  const sync = await http(`http://127.0.0.1:${v.json}/v2/state/connected-synchronizers`, { headers });
  identities.push({ name: v.name, participantId: id.body.slice(0, 80), onGlobal: sync.body.includes("global") });
}
for (const row of identities) console.log(`  ${row.name}: ${row.participantId} global=${row.onGlobal}`);

await mkdir(resultsDir, { recursive: true });
await writeFile(
  join(resultsDir, `e11-extra-${extras.length}.json`),
  JSON.stringify({ experiment: "E11 packed", at: new Date().toISOString(), validators: extras.length + 1, timings, totalMiB, containers: stats, jvms, identities }, null, 2) + "\n",
);

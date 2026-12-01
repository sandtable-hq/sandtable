// Records what the docker CLI prints for the commands the driver runs, into src/testdata/recorded/,
// so the parsers are tested against real output. Read-only: it lists, inspects, and measures, and
// never starts, stops, or changes anything.
//
//   node packages/runtime/scripts/record-testdata.ts --project wb-e12 [--image <ref>]... [--logs <container>]
//
// Paths under the home directory and the stack versions named in stacks/ are replaced, so the
// recordings hold no machine paths and no upstream version strings. Logs are recorded only for a
// container named with --logs, because a node's log can hold secrets: read them before committing.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { CONTAINER_INSPECT_FORMAT, IMAGE_INSPECT_FORMAT, PS_FORMAT } from "../src/parse.ts";
import { createProcessRunner, minimalEnv } from "../src/run.ts";

const { values } = parseArgs({
  options: {
    project: { type: "string" },
    image: { type: "string", multiple: true, default: [] },
    logs: { type: "string" },
  },
});
const project = values.project;
if (project === undefined) {
  console.error("usage: record-testdata.ts --project <compose project> [--image <ref>]... [--logs <container>]");
  process.exit(2);
}

const here = import.meta.dirname;
const out = join(here, "../src/testdata/recorded");
const repositoryRoot = resolve(here, "../../..");

// Every version string a stack manifest names, longest first.
const versions = readdirSync(join(repositoryRoot, "stacks"))
  .filter((file) => file.endsWith(".json") && !file.endsWith(".qualification.json"))
  .flatMap((file) => {
    const manifest = JSON.parse(readFileSync(join(repositoryRoot, "stacks", file), "utf8")) as Record<string, unknown>;
    const upstream = manifest["upstream"] as Record<string, unknown> | undefined;
    return [manifest["splice"], manifest["canton"], manifest["damlSdk"], upstream?.["tag"]].filter((value): value is string => typeof value === "string");
  })
  .sort((a, b) => b.length - a.length);

function sanitize(text: string): string {
  let clean = text.split(homedir()).join("/Users/dev").split(encodeURIComponent(homedir())).join(encodeURIComponent("/Users/dev"));
  for (const version of new Set(versions)) clean = clean.split(version).join("<stack-version>");
  return clean;
}

const run = createProcessRunner();
const env = minimalEnv();

async function record(name: string, args: string[]): Promise<string> {
  const result = await run(["docker", ...args], { env, timeoutMs: 120_000 });
  writeFileSync(join(out, `${name}.out`), sanitize(result.stdout));
  if (result.stderr !== "") writeFileSync(join(out, `${name}.err`), sanitize(result.stderr));
  console.log(`${name}: exit ${result.code}, ${result.stdout.length} bytes`);
  return result.stdout;
}

const filter = `label=com.docker.compose.project=${project}`;
await record("docker-version", ["version", "--format", "{{json .}}"]);
await record("docker-info", ["info", "--format", "{{json .}}"]);
await record("docker-compose-version-short", ["compose", "version", "--short"]);
const ps = await record("docker-ps", ["ps", "-a", "--filter", filter, "--format", PS_FORMAT]);
const ids = ps
  .split("\n")
  .filter((line) => line.trim() !== "")
  .map((line) => (JSON.parse(line) as { ID: string }).ID);
if (ids.length > 0) await record("docker-inspect", ["inspect", "--type", "container", "--format", CONTAINER_INSPECT_FORMAT, ...ids]);
const running = await run(["docker", "ps", "-q", "--filter", filter, "--filter", "status=running"], { env, timeoutMs: 120_000 });
const runningIds = running.stdout.split("\n").filter((line) => line.trim() !== "");
// Only this project's containers, networks, and volumes: the machine's other projects are the
// developer's own business and must not end up in a commit.
if (runningIds.length > 0) await record("docker-stats", ["stats", "--no-stream", "--format", "{{json .}}", ...runningIds]);
await record("docker-network-ls", ["network", "ls", "--filter", filter, "--format", "{{json .}}"]);
await record("docker-volume-ls", ["volume", "ls", "--filter", filter, "--format", "{{json .}}"]);
for (const [index, image] of values.image.entries())
  await record(`docker-image-inspect-${index + 1}`, ["image", "inspect", "--format", IMAGE_INSPECT_FORMAT, image]);
await record("docker-image-inspect-missing", ["image", "inspect", "--format", IMAGE_INSPECT_FORMAT, "sandtable-recording/not-pulled:none"]);
if (values.logs !== undefined) await record("docker-logs", ["logs", "--timestamps", "--tail", "20", values.logs]);

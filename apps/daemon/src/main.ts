// Runs the daemon for the network a spec describes.
//
//   node apps/daemon/src/main.ts [--spec <file> | --root <dir>] [--port <n>] [--dev-origin <origin>] [--offline] [--frozen]
//
// --spec names the spec file; its folder is the project directory. --root names the project
// directory, whose sandtable.json is the spec. Without either, the current directory. --port 0, the
// default, picks a free port. The session token is SANDTABLE_SESSION_TOKEN when that is set, and a
// new random one otherwise. The daemon prints a URL with the token in its fragment, and writes the
// port and token to .sandtable/<network>/daemon.json for the CLI.
//
// The stack's upstream files are kept in .sandtable/cache/upstream/<stack>/, fetched from the
// stack's release tag and checked against the manifest's checksums. --offline only checks them.
// --frozen refuses a plan whose seed DARs differ from the lock, instead of updating the lock.

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createNodeAccess, LOCALNET_AUDIENCE, signToken } from "@sandtable/canton-client";
import { install, staleWebBuild, staleWebBuildMessage } from "@sandtable/install";
import { sharedLayout } from "@sandtable/layout-shared";
import { ADMIN_USER, StackManifestSchema, type StackManifest, type UnitKind } from "@sandtable/model";
import { checkProtoFiles, checkStackFiles, createComposeDriver, ensureProtoFiles, ensureStackFiles, protoCacheDir, stackCacheDir } from "@sandtable/runtime";
import type { StackInput } from "@sandtable/services";
import { svKind } from "@sandtable/unit-sv";
import { validatorKind } from "@sandtable/unit-validator";
import { createDaemon } from "./daemon.ts";
import { discoverServerModules } from "./modules.ts";
import { sessionUrl } from "./security.ts";

const { values } = parseArgs({
  options: {
    spec: { type: "string" },
    root: { type: "string" },
    port: { type: "string", default: "0" },
    "dev-origin": { type: "string" },
    offline: { type: "boolean", default: false },
    frozen: { type: "boolean", default: false },
  },
});

const port = Number(values.port);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error(`--port must be a port number, not ${values.port}`);
  process.exit(2);
}

const spec = values.spec === undefined ? undefined : resolve(values.spec);
const root = spec !== undefined ? dirname(spec) : resolve(values.root ?? process.cwd());
const token = process.env["SANDTABLE_SESSION_TOKEN"] || undefined;
if (token !== undefined && token.length < 16) {
  console.error("SANDTABLE_SESSION_TOKEN must be at least 16 characters");
  process.exit(2);
}
// A project from before the project was named Sandtable keeps its state in .workbench/, which this
// version does not read. Said once at start, so a network made then is not mistaken for none.
if (existsSync(join(root, ".workbench")) && !existsSync(join(root, ".sandtable"))) {
  console.error(
    `${root} has a .workbench/ folder from before this project was named Sandtable. Sandtable keeps its state in .sandtable/ and does not read the old folder, so a network made then is not managed here. Its containers are named wb-<network>-*: stop it with the version that made it before you start one here.`,
  );
}
// A checkout's web build that is older than its sources shows screens as they were. Said once at start.
const staleWeb = await staleWebBuild(install).catch(() => null);
if (staleWeb !== null) console.error(staleWebBuildMessage(staleWeb));
const cacheRoot = join(root, ".sandtable", "cache", "upstream");
const protoRoot = join(root, ".sandtable", "cache", "protos");
// The stack loadStack read last: the Admin API's protos come from it.
let currentStack: StackManifest | null = null;

// The Admin API protos, copied out of the stack's local canton image on first use and verified
// against the manifest (a stopped temporary container, never a pull). --offline only checks them.
async function adminProtos(): Promise<string> {
  const manifest = currentStack;
  if (manifest === null) throw new Error("the stack is not loaded yet");
  const dir = protoCacheDir(manifest, protoRoot);
  if (values.offline) {
    const bad = (await checkProtoFiles(manifest, dir)).filter((file) => file.status === "missing" || file.status === "mismatch");
    if (bad.length > 0)
      throw new Error(`${bad.length} Admin API protos of ${manifest.id} are missing or changed in ${dir}. Start without --offline to copy them from the image`);
    return dir;
  }
  return (await ensureProtoFiles(manifest, protoRoot)).dir;
}

// The manifest from stacks/<id>.json, in the repository or the installed package (packages/install),
// and the upstream files it pins in the cache. A file that cannot be fetched now is reported, and the
// daemon starts anyway: applying a change needs the files, reading status does not.
async function loadStack(id: string): Promise<StackInput> {
  const path = join(install.stacks, `${id}.json`);
  const text = await readFile(path, "utf8");
  const manifest = StackManifestSchema.parse(JSON.parse(text));
  if (manifest.id !== id) throw new Error(`${path} describes stack ${manifest.id}, not ${id}`);
  currentStack = manifest;
  try {
    if (values.offline) {
      const missing = (await checkStackFiles(manifest, cacheRoot)).filter((file) => file.status !== "ok");
      if (missing.length > 0)
        console.error(
          `${missing.length} upstream files of ${id} are missing or changed in ${stackCacheDir(manifest, cacheRoot)}. Start without --offline to fetch them`,
        );
    } else {
      const result = await ensureStackFiles(manifest, cacheRoot);
      if (result.fetched.length + result.replaced.length > 0)
        console.error(`fetched ${result.fetched.length + result.replaced.length} upstream files of ${id}`);
    }
  } catch (error) {
    console.error(`the upstream files of ${id} are not all in place: ${error instanceof Error ? error.message : String(error)}`);
  }
  // The protos too, now rather than on the first Admin API call: the deploy feature's forms read
  // Daml-LF's protos from the same cache. A failure is reported, and the daemon starts anyway.
  if (manifest.protos !== undefined) {
    try {
      await adminProtos();
    } catch (error) {
      console.error(`the Admin API protos of ${id} are not in place: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { manifest, sha256: createHash("sha256").update(text).digest("hex") };
}

const driver = createComposeDriver();
const daemon = createDaemon({
  root,
  ...(spec !== undefined ? { spec } : {}),
  ...(token !== undefined ? { token } : {}),
  layout: sharedLayout,
  kinds: { sv: svKind as UnitKind, validator: validatorKind as UnitKind },
  driver,
  // Each unit's APIs are where its kind's port bindings put them for its port block.
  nodes: (lookup) =>
    createNodeAccess({
      endpoints: (unit) => lookup.endpoints(unit),
      svUnit: () => lookup.svUnit(),
      adminProtos,
      // Upstream names the SV's participant "sv"; every generated one is named after its unit.
      unitOfParticipant: (participantId) => {
        const name = participantId.split("::")[0] ?? "";
        if (name === "sv") return lookup.svUnit();
        return lookup.units().includes(name) ? name : null;
      },
    }),
  tokens: { audience: LOCALNET_AUDIENCE, token: (user) => signToken(user) },
  stack: loadStack,
  upstreamDir: (stack) => stackCacheDir(stack.manifest, cacheRoot),
  modules: await discoverServerModules(install.features, install.moduleExtension),
  devOrigin: values["dev-origin"] ?? null,
  network: { frozen: values.frozen },
  port,
  log: (message) => console.error(message),
});

let info;
try {
  info = await daemon.start();
} catch (error) {
  console.error(`the daemon did not start: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
console.log(`Sandtable, network ${info.network}. Env tokens are signed for ${ADMIN_USER}.`);
console.log(`  ${sessionUrl(info.port, info.token)}`);

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    daemon.stop().then(
      () => process.exit(0),
      (error: unknown) => {
        console.error(`the daemon did not stop cleanly: ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
      },
    );
  });
}

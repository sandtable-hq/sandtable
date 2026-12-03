// The spec: sandtable.json, and from PLAN.md v6 the app specs it lists (model spec-v2.ts). Read with
// the model's parsers, so every problem is kept with its file and path. The daemon edits each file as
// written, its raw JSON, so defaults the developer left out stay out.
//
// sandtable.json at sandtable/v2 names the synchronizer, lists app specs by path or by URL, and
// declares the nodes that belong to no app; the app specs are read from their paths, relative to
// sandtable.json, or from the checked copy of a download (`sandtable start` and `sandtable check` put
// it there). The files resolve into one NetworkSpec, in the model's v1 shape, plus the apps, which is
// what the rest of Sandtable runs. A file at sandtable/v1 is refused, with a message that says how to
// write it as v2 (model networkFileOf); `sandtable check` prints its v2 form.

import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import {
  NETWORK_API_VERSION,
  NETWORK_FILE,
  SPEC_API_VERSION,
  apiVersionOf,
  appRefName,
  downloadedPath,
  parseNetworkFile,
  resolveNetwork,
  revisionOf,
  type AppDef,
  type NetworkSpec,
  type Problem,
  type WorkflowSource,
} from "@sandtable/model";
import { PUBLIC_FILE_MODE, readTextIfExists, toJsonText, writeFileAtomic } from "./files.ts";

// One file a network is read from.
export interface SpecFile {
  // How problems and Sandtable name it: "sandtable.json", or an app spec by its path or URL as the
  // network spec writes it.
  name: string;
  // Where it is on disk, absolute: for an app spec named by URL, its checked copy.
  path: string;
  // Whether Sandtable may write it: never an app spec named by URL.
  writable: boolean;
  // The app it declares, or null for the network spec.
  app: string | null;
  // Its JSON as written: changes are applied to this, not to the resolved spec.
  raw: unknown;
}

export type SpecRead =
  | {
      ok: true;
      spec: NetworkSpec;
      // The apps, each with what its spec declared.
      apps: AppDef[];
      // The workflow specs the apps list, by path from sandtable.json. Not part of the revision: a
      // workflow spec never changes the network. readWorkflows reads them.
      workflows: WorkflowSource[];
      // The network spec's JSON as written.
      raw: unknown;
      // Every file read, the network spec first.
      files: SpecFile[];
      // Hash of the canonical resolved network: the spec and the apps. Whitespace, key order, and
      // defaults written out do not change it.
      revision: string;
    }
  | { ok: false; problems: Problem[]; raw: unknown; files: SpecFile[] };

function jsonOf(text: string, file: string): { ok: true; raw: unknown } | { ok: false; problem: Problem } {
  try {
    return { ok: true, raw: JSON.parse(text) as unknown };
  } catch (error) {
    return { ok: false, problem: { file, path: "", message: `not JSON: ${error instanceof Error ? error.message : String(error)}` } };
  }
}

// What a v1 spec is told (model networkFileOf gives its v2 form).
export const V1_REFUSED =
  "sandtable/v1 is no longer read. Write the network as sandtable/v2: the sv unit becomes `synchronizer`, the other units `validators`, each with its id, and the seed stays. `sandtable check` prints this file as v2";

// Resolves files as read or as a change would leave them: the network spec first, then its app specs
// by name. `dir` is the network spec's folder, for app specs the files do not hold yet; null reads
// nothing more.
export async function checkFiles(files: readonly SpecFile[], dir: string | null): Promise<SpecRead> {
  const network = files[0];
  if (network === undefined) throw new Error("checkFiles needs the network spec");
  if (apiVersionOf(network.raw) === SPEC_API_VERSION)
    return { ok: false, raw: network.raw, problems: [{ file: NETWORK_FILE, path: "apiVersion", message: V1_REFUSED }], files: [...files] };
  const head = parseNetworkFile(network.raw);
  if (!head.ok) return { ok: false, raw: network.raw, problems: head.problems, files: [...files] };
  const read: SpecFile[] = [{ ...network }];
  const problems: Problem[] = [];
  // Read at once, kept in the order the network spec lists them.
  const results = await Promise.all(
    head.value.apps.map(async (ref): Promise<{ ok: true; file: SpecFile } | { ok: false; problem: Problem }> => {
      const name = appRefName(ref);
      const known = files.find((file) => file.name === name);
      if (known !== undefined) return { ok: true, file: { ...known } };
      if (dir === null) return { ok: false, problem: { file: name, path: "", message: "the app spec is not read here" } };
      return readAppSpec(dir, ref);
    }),
  );
  const loaded = results.map((result) => {
    if (!result.ok) {
      problems.push(result.problem);
      return null;
    }
    read.push(result.file);
    return { input: result.file.raw };
  });
  const resolved = resolveNetwork(head.value, loaded);
  if (!resolved.ok || problems.length > 0)
    return { ok: false, raw: network.raw, problems: [...problems, ...(resolved.ok ? [] : resolved.problems)], files: read };
  for (const file of read) {
    if (file.app !== null || file.name === NETWORK_FILE) continue;
    const app = resolved.value.apps.find((item) => (item.source.kind === "url" ? item.source.url : item.source.path) === file.name);
    file.app = app?.id ?? null;
  }
  return {
    ok: true,
    spec: resolved.value.spec,
    apps: resolved.value.apps,
    workflows: resolved.value.workflows,
    raw: network.raw,
    files: read,
    revision: await revisionOf({ apiVersion: NETWORK_API_VERSION, spec: resolved.value.spec, apps: resolved.value.apps }),
  };
}

type AppRef = { path: string } | { url: string; sha256: string };

// An app spec from its path, relative to the network spec's folder, or from the checked copy of its
// download, whose sha256 is checked again here.
async function readAppSpec(dir: string, ref: AppRef): Promise<{ ok: true; file: SpecFile } | { ok: false; problem: Problem }> {
  const name = "url" in ref ? ref.url : ref.path;
  const path = "url" in ref ? join(dir, downloadedPath("app-spec", ref.sha256)) : resolve(dir, ref.path);
  let text: string | null;
  try {
    text = await readTextIfExists(path);
  } catch (error) {
    return { ok: false, problem: { file: name, path: "", message: `${path} cannot be read: ${error instanceof Error ? error.message : String(error)}` } };
  }
  if (text === null) {
    const message =
      "url" in ref ? "has not been downloaded yet: sandtable start and sandtable check download it and check its sha256" : `${path} does not exist`;
    return { ok: false, problem: { file: name, path: "", message } };
  }
  if ("url" in ref) {
    const actual = createHash("sha256").update(text, "utf8").digest("hex");
    if (actual !== ref.sha256)
      return { ok: false, problem: { file: name, path: "", message: `its copy at ${path} has sha256 ${actual}, but sandtable.json says ${ref.sha256}` } };
  }
  const parsed = jsonOf(text, name);
  if (!parsed.ok) return { ok: false, problem: parsed.problem };
  return { ok: true, file: { name, path, writable: !("url" in ref), app: null, raw: parsed.raw } };
}

// A missing file is reported as a problem, like any other reason the spec cannot be used.
export async function readSpec(path: string): Promise<SpecRead> {
  const text = await readTextIfExists(path);
  const network: SpecFile = { name: NETWORK_FILE, path, writable: true, app: null, raw: undefined };
  if (text === null) return { ok: false, raw: undefined, problems: [{ path: "", message: `${path} does not exist` }], files: [network] };
  const parsed = jsonOf(text, NETWORK_FILE);
  if (!parsed.ok) return { ok: false, raw: undefined, problems: [{ path: parsed.problem.path, message: parsed.problem.message }], files: [network] };
  return checkFiles([{ ...network, raw: parsed.raw }], dirname(path));
}

// Writes a spec file as the developer would: two-space indentation and a final newline.
export async function writeSpec(path: string, raw: unknown): Promise<void> {
  await writeFileAtomic(path, toJsonText(raw), PUBLIC_FILE_MODE);
}

// The sha256 of a file's text as read, for the lock's record of each app spec.
export function sha256OfText(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

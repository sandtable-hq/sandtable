// The demo's project folder: a spec with an sv unit and three validators, a seed with a party on each
// validator, users with rights, and a DAR, next to copies of the DARs the stack's fixtures hold. The
// fixtures' Daml-LF protos go into the proto cache, where the deploy feature reads DAR types.
//
// The stack is the newest one in stacks/ with DARs and protos under fixtures/<stack>/, so no
// version is named here.

import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDarReader } from "@sandtable/dar";
import { StackManifestSchema, type DarContents, type PackageRef, type StackManifest } from "@sandtable/model";

export const REPO_ROOT = join(import.meta.dirname, "..", "..", "..");

export const NETWORK = "demo";
export const SV = "global";
export const VALIDATORS = ["bank-a", "bank-b", "issuer"] as const;
// Party aliases and the validator that hosts each.
export const PARTIES = { alice: "bank-a", bob: "bank-b", carol: "issuer" } as const;

export interface FixtureDar {
  fileName: string;
  // Path in the project folder, relative to the spec, as the spec writes it.
  path: string;
  bytes: Uint8Array;
  contents: DarContents;
  // Every package in it, for the fake nodes to list once it is uploaded.
  packages: PackageRef[];
  // Whether its main package defines templates, so the command form has something to create.
  hasTemplates: boolean;
}

export interface DemoProject {
  dir: string;
  specPath: string;
  stack: { manifest: StackManifest; sha256: string };
  dars: FixtureDar[];
  // The DAR the seed uploads to every validator.
  seedDar: FixtureDar;
  // A DAR uploaded through the deploy feature after the network is up, so it shows as not in the spec.
  extraDar: FixtureDar | null;
}

async function exists(dir: string): Promise<boolean> {
  return (await readdir(dir).catch(() => null)) !== null;
}

// The newest stack whose fixtures have DARs and protos.
async function fixtureStack(): Promise<{ manifest: StackManifest; sha256: string; fixtures: string }> {
  const files = (await readdir(join(REPO_ROOT, "stacks"))).filter((name) => name.endsWith(".json") && !name.includes(".qualification.")).sort();
  for (const file of files.reverse()) {
    const text = await readFile(join(REPO_ROOT, "stacks", file), "utf8");
    const manifest = StackManifestSchema.parse(JSON.parse(text));
    const fixtures = join(REPO_ROOT, "fixtures", manifest.id);
    if ((await exists(join(fixtures, "dars"))) && (await exists(join(fixtures, "protos"))))
      return { manifest, sha256: createHash("sha256").update(text).digest("hex"), fixtures };
  }
  throw new Error("no stack in stacks/ has DARs and protos under fixtures/<stack>/");
}

// With `appUi`, the folder is copied into the project as ui/, and the spec declares an app that
// serves it, acting as alice-app on bank-a and bob-app on bank-b (phase A2). With `guide`, the file
// is copied in as GUIDE.md and the spec names it as its guide (phase A3).
export async function makeProject(options: { appUi?: string | null; guide?: string | null } = {}): Promise<DemoProject> {
  const stack = await fixtureStack();
  const dir = await mkdtemp(join(tmpdir(), "st-demo-"));
  await mkdir(join(dir, "dars"));
  // The deploy feature reads DAR types with the protos in the daemon's proto cache.
  await cp(join(stack.fixtures, "protos"), join(dir, ".sandtable", "cache", "protos", stack.manifest.id), { recursive: true });

  const reader = await createDarReader(join(stack.fixtures, "protos"));
  const dars: FixtureDar[] = [];
  for (const fileName of (await readdir(join(stack.fixtures, "dars"))).filter((name) => name.endsWith(".dar")).sort()) {
    const bytes = new Uint8Array(await readFile(join(stack.fixtures, "dars", fileName)));
    await writeFile(join(dir, "dars", fileName), bytes);
    const contents = reader.read(bytes);
    const packages: PackageRef[] = contents.archives.flatMap((archive) =>
      archive.status === "decoded"
        ? [{ packageId: archive.package.packageId, name: archive.package.name, version: archive.package.version }]
        : archive.packageId === null
          ? []
          : [{ packageId: archive.packageId, name: null, version: null }],
    );
    const main = contents.archives[0];
    const hasTemplates = main?.status === "decoded" && main.package.modules.some((module) => module.templates.length > 0);
    dars.push({ fileName, path: `./dars/${fileName}`, bytes, contents, packages, hasTemplates });
  }
  const seedDar = dars.find((dar) => dar.hasTemplates) ?? dars[0];
  if (seedDar === undefined) throw new Error(`fixtures/${stack.manifest.id}/dars holds no DAR`);
  const extraDar = dars.find((dar) => dar !== seedDar) ?? null;

  const spec = {
    apiVersion: "sandtable/v1",
    name: NETWORK,
    stack: stack.manifest.id,
    runtime: { layout: "shared", portBase: 20000 },
    units: [{ id: SV, kind: "sv" }, ...VALIDATORS.map((id) => ({ id, kind: "validator" }))],
    seed: {
      parties: Object.entries(PARTIES).map(([alias, on]) => ({ alias, on })),
      users: [
        { id: "alice-app", on: "bank-a", rights: [{ actAs: "alice" }], primaryParty: "alice" },
        // The node loses readAs after the seed, so the permissions screen shows a right the spec
        // declares and the node lacks.
        { id: "bob-app", on: "bank-b", rights: [{ actAs: "bob" }, { readAs: "bob" }], primaryParty: "bob" },
        { id: "carol-app", on: "issuer", rights: [{ actAs: "carol" }], primaryParty: "carol" },
        { id: "auditor", on: "issuer", rights: [{ readAs: "carol" }] },
      ],
      dars: [{ path: seedDar.path, on: [...VALIDATORS] }],
    },
    ...(options.appUi == null
      ? {}
      : { apps: [{ id: "hello", title: "Hello, Canton", ui: { dir: "ui" }, on: ["bank-a", "bank-b"], users: ["alice-app", "bob-app"] }] }),
    ...(options.guide == null ? {} : { guide: "GUIDE.md" }),
  };
  if (options.appUi != null) await cp(options.appUi, join(dir, "ui"), { recursive: true });
  if (options.guide != null) await cp(options.guide, join(dir, "GUIDE.md"));
  const specPath = join(dir, "sandtable.json");
  await writeFile(specPath, `${JSON.stringify(spec, null, 2)}\n`);
  return { dir, specPath, stack: { manifest: stack.manifest, sha256: stack.sha256 }, dars, seedDar, extraDar };
}

// A template of a DAR by its entity name, as "<package id>:<module>:<entity>".
export function templateIdIn(dar: FixtureDar, entity: string): string | null {
  for (const archive of dar.contents.archives) {
    if (archive.status !== "decoded") continue;
    for (const module of archive.package.modules) {
      if (module.templates.some((template) => template.name === entity)) return `${archive.package.packageId}:${module.name}:${entity}`;
    }
  }
  return null;
}

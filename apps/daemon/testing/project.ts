// The demo's project folder: a spec with an sv unit and three validators, a seed with a party on each
// validator, users with rights, and a DAR, next to copies of the DARs the stack's fixtures hold. The
// issuer, its party carol, and its users are an app, the share registry (PLAN.md v6), in an app spec
// of their own, registry.app.json; bank-a and bank-b, the traders' banks, belong to no app. The
// fixtures' Daml-LF protos go into the proto cache, where the deploy feature reads DAR types.
//
// The stack is the newest one in stacks/ with DARs and protos under fixtures/<stack>/, so no
// version is named here.

import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDarReader } from "@sandtable/dar";
import { StackManifestSchema, networkFileOf, type DarContents, type NetworkSpecInput, type PackageRef, type StackManifest } from "@sandtable/model";

export const REPO_ROOT = join(import.meta.dirname, "..", "..", "..");

export const NETWORK = "demo";
export const SV = "global";
export const VALIDATORS = ["bank-a", "bank-b", "issuer"] as const;
// Party aliases and the validator that hosts each.
export const PARTIES = { alice: "bank-a", bob: "bank-b", carol: "issuer" } as const;
// The demo's app: the validator that runs it, and its app spec's file and title.
export const REGISTRY = { app: "registry", title: "Share registry", validator: "issuer", file: "registry.app.json" } as const;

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
  // With `daml`: the DAR in the copied daml/ folder, which the seed also uploads and watch mode
  // rebuilds.
  damlDar: FixtureDar | null;
  // The packages in a DAR's bytes, read with the fixtures' protos, for the fake nodes to list.
  packagesOf(bytes: Uint8Array): PackageRef[];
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

function packagesIn(contents: DarContents): PackageRef[] {
  return contents.archives.flatMap((archive) =>
    archive.status === "decoded"
      ? [{ packageId: archive.package.packageId, name: archive.package.name, version: archive.package.version }]
      : archive.packageId === null
        ? []
        : [{ packageId: archive.packageId, name: null, version: null }],
  );
}

// With `daml`, a Daml project's folder, such as samples/hello/daml, is copied in as daml/, and the
// seed also uploads the DAR in it to bank-a and bank-b, so watch mode has a project to rebuild.
export async function makeProject(options: { daml?: string | null } = {}): Promise<DemoProject> {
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
    const packages = packagesIn(contents);
    const main = contents.archives[0];
    const hasTemplates = main?.status === "decoded" && main.package.modules.some((module) => module.templates.length > 0);
    dars.push({ fileName, path: `./dars/${fileName}`, bytes, contents, packages, hasTemplates });
  }
  const seedDar = dars.find((dar) => dar.hasTemplates) ?? dars[0];
  if (seedDar === undefined) throw new Error(`fixtures/${stack.manifest.id}/dars holds no DAR`);
  const extraDar = dars.find((dar) => dar !== seedDar) ?? null;

  let damlDar: FixtureDar | null = null;
  if (options.daml != null) {
    // The project's sources and its DAR, without dpm's build state.
    await cp(options.daml, join(dir, "daml"), { recursive: true, filter: (source) => !source.split(/[\\/]/).includes(".daml") });
    const fileName = (await readdir(join(dir, "daml"))).filter((name) => name.endsWith(".dar")).sort()[0];
    if (fileName === undefined) throw new Error(`${options.daml} holds no .dar file next to its daml.yaml: build it with dpm first`);
    const bytes = new Uint8Array(await readFile(join(dir, "daml", fileName)));
    const contents = reader.read(bytes);
    damlDar = { fileName, path: `./daml/${fileName}`, bytes, contents, packages: packagesIn(contents), hasTemplates: true };
  }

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
      dars: [{ path: seedDar.path, on: [...VALIDATORS] }, ...(damlDar === null ? [] : [{ path: damlDar.path, on: ["bank-a", "bank-b"] }])],
    },
  };
  // The registry's part goes to its app spec: its validator, and what the seed declares on it.
  const network = networkFileOf(spec as NetworkSpecInput) as Record<string, unknown> & { validators: { id: string }[] };
  const on = (target: string): boolean => target === REGISTRY.validator;
  const app = {
    apiVersion: "sandtable-app/v1",
    app: REGISTRY.app,
    title: REGISTRY.title,
    synchronizer: SV,
    validators: [{ id: REGISTRY.validator }],
    seed: {
      parties: spec.seed.parties.filter((party) => on(party.on)),
      users: spec.seed.users.filter((user) => on(user.on)),
      dars: spec.seed.dars.filter((dar) => dar.on.some(on)).map((dar) => ({ ...dar, on: dar.on.filter(on) })),
    },
  };
  const own = {
    ...network,
    apps: [{ path: REGISTRY.file }],
    validators: network.validators.filter((validator) => !on(validator.id)),
    seed: {
      parties: spec.seed.parties.filter((party) => !on(party.on)),
      users: spec.seed.users.filter((user) => !on(user.on)),
      dars: spec.seed.dars.map((dar) => ({ ...dar, on: dar.on.filter((target) => !on(target)) })).filter((dar) => dar.on.length > 0),
    },
  };
  const specPath = join(dir, "sandtable.json");
  await writeFile(join(dir, REGISTRY.file), `${JSON.stringify(app, null, 2)}\n`);
  await writeFile(specPath, `${JSON.stringify(own, null, 2)}\n`);
  const packagesOf = (bytes: Uint8Array): PackageRef[] => packagesIn(reader.read(bytes));
  return { dir, specPath, stack: { manifest: stack.manifest, sha256: stack.sha256 }, dars, seedDar, extraDar, damlDar, packagesOf };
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

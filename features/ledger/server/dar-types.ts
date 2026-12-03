// The types of a template's fields and choices, for decoding contracts (phase A3: contracts by
// template with fields decoded through the DAR types). Read with packages/dar from the DARs the
// spec's seed names, which are the DARs an example brings. Nothing is asked of a node.
//
// The Daml-LF .proto files packages/dar decodes with come from the stack's proto cache,
// .sandtable/cache/protos/<stack id>, next to the network's state folder, which the daemon fills
// from the stack's canton image. Until it has, and whenever a DAR cannot be read, the answer is
// "unknown" with the reason. A package that no readable DAR holds is "no-dar": its contracts are
// shown as the node returns them. DARs uploaded outside the spec are not read here.

import { readFile, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createDarReader, DarError, type DarReader } from "@sandtable/dar";
import { darFileOf, type DamlDataType, type DamlPackage, type DamlType, type DamlTypeName, type DarContents, type ServerContext } from "@sandtable/model";
import { splitTemplateId, typeKey, type TemplateTypesResponse } from "../shared/index.ts";
import { describe } from "./collector.ts";

export interface TemplateTypesOptions {
  // The folder holding the Daml-LF protos. Defaults to the stack's proto cache.
  protoDir?: (ctx: ServerContext) => Promise<string>;
  // How many read DARs are kept in memory. Defaults to 8.
  cacheSize?: number;
}

export interface TemplateTypesReader {
  types(ctx: ServerContext, templateId: string): Promise<TemplateTypesResponse>;
  // The decoded packages of every DAR the spec's seed names, or null when one cannot be read: for
  // the templates that implement a workflow's interfaces.
  packages(ctx: ServerContext): Promise<DamlPackage[] | null>;
}

export async function defaultProtoDir(ctx: ServerContext): Promise<string> {
  const spec = await ctx.network.spec();
  // The state folder is .sandtable/<network>; the daemon's proto cache is .sandtable/cache/protos.
  return join(dirname(ctx.paths.stateDir), "cache", "protos", spec.stack);
}

interface ReadDar {
  path: string;
  contents: DarContents;
}

// A read that cannot answer: "unknown", with the reason.
class Unknown extends Error {}

export function createTemplateTypes(options: TemplateTypesOptions = {}): TemplateTypesReader {
  const protoDir = options.protoDir ?? defaultProtoDir;
  const cacheSize = options.cacheSize ?? 8;
  const readers = new Map<string, Promise<DarReader>>();
  // Read DARs by path, size, and modification time, the most recently used last.
  const cache = new Map<string, DarContents>();

  async function readerFor(ctx: ServerContext): Promise<DarReader> {
    let dir: string;
    try {
      dir = await protoDir(ctx);
    } catch (error) {
      throw new Unknown(`The stack's proto cache could not be found: ${describe(error)}`);
    }
    let reader = readers.get(dir);
    if (reader === undefined) {
      reader = createDarReader(dir);
      readers.set(dir, reader);
      // A failed load is not kept: the cache may be filled by the next request.
      reader.catch(() => readers.delete(dir));
    }
    try {
      return await reader;
    } catch (error) {
      throw new Unknown(
        `The Daml-LF protos could not be loaded from ${dir}: ${describe(error)}. The daemon copies them from the stack's canton image the first time it uses the Admin API`,
      );
    }
  }

  async function read(path: string, reader: DarReader): Promise<DarContents> {
    const info = await stat(path);
    const key = `${path}|${info.size}|${info.mtimeMs}`;
    const cached = cache.get(key);
    if (cached !== undefined) {
      cache.delete(key);
      cache.set(key, cached);
      return cached;
    }
    const contents = reader.read(new Uint8Array(await readFile(path)));
    cache.set(key, contents);
    while (cache.size > cacheSize) {
      const [oldest] = cache.keys();
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    return contents;
  }

  async function types(ctx: ServerContext, templateId: string): Promise<TemplateTypesResponse> {
    const id = splitTemplateId(templateId);
    if (id === null) return { status: "no-dar", templateId, reason: `${templateId} is not a template id of the form <package>:<module>:<entity>.` };
    try {
      let spec;
      try {
        spec = await ctx.network.spec();
      } catch (error) {
        throw new Unknown(`The spec could not be read, so Sandtable does not know which DARs to read: ${describe(error)}`);
      }
      const paths = spec.seed.dars.map(darFileOf);
      if (paths.length === 0)
        return {
          status: "no-dar",
          templateId,
          reason: "The spec's seed names no DAR, so Sandtable has no types for this template. It is shown as the node returns it.",
        };
      const reader = await readerFor(ctx);
      const unreadable: string[] = [];
      const dars: ReadDar[] = [];
      for (const path of paths) {
        try {
          dars.push({ path, contents: await read(resolve(ctx.paths.specDir, path), reader) });
        } catch (error) {
          unreadable.push(`${path}: ${error instanceof DarError ? error.message : describe(error)}`);
        }
      }
      const found = findPackage(dars, id.package);
      if (found !== null) return templateTypes(templateId, found.dar, found.pkg, id.module, id.entity);
      if (unreadable.length > 0)
        throw new Unknown(`No readable DAR of the spec holds package ${id.package}, and ${unreadable.length} could not be read: ${unreadable.join("; ")}`);
      return {
        status: "no-dar",
        templateId,
        reason: `No DAR the spec's seed names holds package ${shortHash(id.package)}, so Sandtable has no types for it. Its contracts are shown as the node returns them. DARs uploaded outside the spec are not read here.`,
      };
    } catch (error) {
      if (error instanceof Unknown) return { status: "unknown", templateId, reason: error.message };
      throw error;
    }
  }

  async function packages(ctx: ServerContext): Promise<DamlPackage[] | null> {
    try {
      const spec = await ctx.network.spec();
      const reader = await readerFor(ctx);
      const all: DamlPackage[] = [];
      for (const path of spec.seed.dars.map(darFileOf)) all.push(...decoded(await read(resolve(ctx.paths.specDir, path), reader)));
      return all;
    } catch {
      return null;
    }
  }

  return { types, packages };
}

function decoded(contents: DarContents): DamlPackage[] {
  return contents.archives.flatMap((archive) => (archive.status === "decoded" ? [archive.package] : []));
}

// The package by id, or by name when the reference is "#<name>": the newest version of that name.
function findPackage(dars: readonly ReadDar[], ref: string): { dar: ReadDar; pkg: DamlPackage } | null {
  if (ref.startsWith("#")) {
    const name = ref.slice(1);
    const all = dars.flatMap((dar) =>
      decoded(dar.contents)
        .filter((pkg) => pkg.name === name)
        .map((pkg) => ({ dar, pkg })),
    );
    all.sort((a, b) => compareVersions(b.pkg.version, a.pkg.version));
    return all[0] ?? null;
  }
  for (const dar of dars) {
    const pkg = decoded(dar.contents).find((candidate) => candidate.packageId === ref.toLowerCase());
    if (pkg) return { dar, pkg };
  }
  return null;
}

function compareVersions(a: string | null, b: string | null): number {
  const parts = (v: string | null) => (v ?? "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

function templateTypes(templateId: string, dar: ReadDar, pkg: DamlPackage, module: string, entity: string): TemplateTypesResponse {
  const mod = pkg.modules.find((candidate) => candidate.name === module);
  const template = mod?.templates.find((candidate) => candidate.name === entity);
  if (mod === undefined || template === undefined)
    return { status: "no-dar", templateId, reason: `Package ${pkg.name ?? shortHash(pkg.packageId)} in ${dar.path} has no template ${module}:${entity}.` };

  const definitions = new Map<string, DamlDataType>();
  for (const candidate of decoded(dar.contents))
    for (const m of candidate.modules)
      for (const dataType of m.dataTypes) definitions.set(typeKey({ packageId: candidate.packageId, module: m.name, name: dataType.name }), dataType);

  // Every data type the fields, the key, and the choices reach.
  const roots: DamlTypeName[] = [{ packageId: pkg.packageId, module, name: entity }];
  for (const type of [...(template.key === null ? [] : [template.key]), ...template.choices.flatMap((choice) => [choice.argument, choice.result])])
    namesIn(type, roots);
  const dataTypes: Record<string, DamlDataType> = {};
  const pending = [...roots];
  while (pending.length > 0) {
    const name = pending.pop() as DamlTypeName;
    const key = typeKey(name);
    if (Object.hasOwn(dataTypes, key)) continue;
    const definition = definitions.get(key);
    if (definition === undefined) continue;
    dataTypes[key] = definition;
    if (definition.kind === "enum") continue;
    for (const field of definition.kind === "record" ? definition.fields : definition.constructors) namesIn(field.type, pending);
  }
  return {
    status: "read",
    templateId,
    package: { packageId: pkg.packageId, name: pkg.name, version: pkg.version },
    source: dar.path,
    module,
    name: entity,
    fields: template.fields,
    signatories: template.signatories,
    observers: template.observers,
    key: template.key,
    choices: template.choices,
    dataTypes,
  };
}

// Every type constructor a type mentions. What a contract id points to is not a value, so its
// definition is not needed.
function namesIn(type: DamlType, into: DamlTypeName[]): void {
  switch (type.kind) {
    case "con":
      into.push(type.name);
      for (const arg of type.args) namesIn(arg, into);
      return;
    case "list":
    case "optional":
    case "textMap":
      namesIn(type.of, into);
      return;
    case "genMap":
      namesIn(type.key, into);
      namesIn(type.value, into);
      return;
    default:
      return;
  }
}

function shortHash(id: string): string {
  return id.length > 16 ? `${id.slice(0, 12)}…` : id;
}

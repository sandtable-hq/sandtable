// The templates, choices, and types of a DAR, for the command form (PLAN.md section 18, M3: forms
// generated from DAR types). Read with packages/dar from DARs Sandtable already has: those in
// its DAR store, uploaded through it, and those the spec's seed names. Nothing is read from a node.
//
// The Daml-LF .proto files packages/dar decodes with come from the stack's proto cache,
// .sandtable/cache/protos/<stack id>, next to the network's state folder. The daemon fills it from
// the stack's canton image the first time it uses the Admin API. Until then, and whenever a DAR's
// file cannot be read, the answer is "unknown" with the reason, never an empty list.

import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { classifyDar, createDarReader, DarError, type DarReader } from "@sandtable/dar";
import type { DarContents, ServerContext } from "@sandtable/model";
import { packageIdsOf, typesView, type DamlTypesResponse, type DarSource } from "../shared/dar-types.ts";
import type { StoredDar } from "../shared/types.ts";
import { errorText, type DeployDeps, type DeployPaths } from "./context.ts";
import { sha256Of, type DarStore } from "./dar-store.ts";
import { notFound } from "./errors.ts";
import { indexSpecDars } from "./spec-dars.ts";

export interface DarTypesOptions {
  // The folder holding the Daml-LF protos. Defaults to the stack's proto cache.
  protoDir?: (ctx: ServerContext, paths: DeployPaths) => Promise<string>;
  // The bytes of a stored DAR. Defaults to <store dir>/<sha256>.dar.
  readStored?: (store: DarStore, sha256: string) => Promise<Uint8Array>;
  // How many read DARs are kept in memory. Defaults to 8.
  cacheSize?: number;
}

export async function defaultProtoDir(ctx: ServerContext, paths: DeployPaths): Promise<string> {
  const spec = await ctx.network.spec();
  // The state folder is .sandtable/<network>; the daemon's proto cache is .sandtable/cache/protos.
  return join(dirname(paths.stateDir), "cache", "protos", spec.stack);
}

async function readStoredFile(store: DarStore, sha256: string): Promise<Uint8Array> {
  return new Uint8Array(await readFile(join(store.dir, `${sha256}.dar`)));
}

interface Candidate {
  source: DarSource;
  // Package ids Sandtable already knows are in it, to try likely DARs first.
  known: string[];
  bytes: () => Promise<Uint8Array>;
}

// A read that failed: answered as "unknown", with the DAR it was about when there is one.
class Unknown extends Error {
  readonly source: DarSource | null;
  constructor(message: string, source: DarSource | null = null) {
    super(message);
    this.source = source;
  }
}

export interface DarTypes {
  darTypes(sha256: string, ctx: ServerContext): Promise<DamlTypesResponse>;
  packageTypes(packageId: string, ctx: ServerContext): Promise<DamlTypesResponse>;
}

export function createDarTypes(deps: DeployDeps, options: DarTypesOptions = {}): DarTypes {
  const protoDir = options.protoDir ?? defaultProtoDir;
  const readStored = options.readStored ?? readStoredFile;
  const cacheSize = options.cacheSize ?? 8;
  const readers = new Map<string, Promise<DarReader>>();
  // Read DARs by checksum, the most recently used last.
  const cache = new Map<string, DarContents>();

  function readerFor(dir: string): Promise<DarReader> {
    let reader = readers.get(dir);
    if (reader === undefined) {
      reader = createDarReader(dir);
      readers.set(dir, reader);
      // A failed load is not kept: the cache may be filled by the next request.
      reader.catch(() => readers.delete(dir));
    }
    return reader;
  }

  async function readerOf(ctx: ServerContext, paths: DeployPaths): Promise<DarReader> {
    const dir = await protoDir(ctx, paths);
    try {
      return await readerFor(dir);
    } catch (error) {
      throw new Unknown(
        `The Daml-LF protos could not be loaded from ${dir}: ${errorText(error)}. The daemon copies them from the stack's canton image the first time it uses the Admin API, such as when the topology view opens`,
      );
    }
  }

  async function contentsOf(candidate: Candidate, reader: DarReader): Promise<DarContents> {
    const { sha256, fileName } = candidate.source;
    const cached = cache.get(sha256);
    if (cached !== undefined) {
      cache.delete(sha256);
      cache.set(sha256, cached);
      return cached;
    }
    let bytes: Uint8Array;
    try {
      bytes = await candidate.bytes();
    } catch (error) {
      throw new Unknown(`${fileName} cannot be read: ${errorText(error)}`, candidate.source);
    }
    if (sha256Of(bytes) !== sha256) throw new Unknown(`${fileName} no longer matches its checksum ${sha256}`, candidate.source);
    let contents: DarContents;
    try {
      contents = reader.read(bytes);
    } catch (error) {
      if (error instanceof DarError) throw new Unknown(`${fileName}: ${error.message}`, candidate.source);
      throw error;
    }
    cache.set(sha256, contents);
    while (cache.size > cacheSize) {
      const [oldest] = cache.keys();
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    return contents;
  }

  // The stored DARs, then the spec's DARs that are not stored, each once.
  async function candidates(ctx: ServerContext, paths: DeployPaths): Promise<Candidate[]> {
    const store = deps.store(paths);
    let stored: StoredDar[];
    try {
      stored = await store.list();
    } catch (error) {
      throw new Unknown(`Sandtable's DAR store could not be read: ${errorText(error)}`);
    }
    const list: Candidate[] = stored.map((dar) => ({
      source: { sha256: dar.sha256, fileName: dar.fileName, origin: "store" },
      known: [...(dar.mainPackage === null ? [] : [dar.mainPackage.packageId]), ...dar.packages.map((ref) => ref.packageId)],
      bytes: () => readStored(store, dar.sha256),
    }));
    const seen = new Set(list.map((candidate) => candidate.source.sha256));
    const spec = await ctx.network.spec();
    for (const entry of (await indexSpecDars(spec, paths.specDir, () => ctx.network.lock())).dars) {
      if (entry.sha256 === null || seen.has(entry.sha256)) continue;
      seen.add(entry.sha256);
      const file = resolve(paths.specDir, entry.path);
      list.push({
        source: { sha256: entry.sha256, fileName: entry.path, origin: "spec" },
        known: entry.mainPackageId === null ? [] : [entry.mainPackageId],
        bytes: async () => new Uint8Array(await readFile(file)),
      });
    }
    return list;
  }

  function answer(contents: DarContents, packageId: string, source: DarSource): DamlTypesResponse {
    const archive = contents.archives.find((candidate) => (candidate.status === "decoded" ? candidate.package.packageId : candidate.packageId) === packageId);
    if (archive !== undefined && archive.status !== "decoded")
      return { status: "unknown", source, reason: `${source.fileName} holds package ${packageId}, but it could not be read: ${archive.reason}` };
    const outcome = classifyDar(contents);
    const view = typesView(contents, packageId, source, { status: outcome.status, reasons: outcome.reasons });
    if (view === null) return { status: "unknown", source, reason: `${source.fileName} does not hold package ${packageId}` };
    return { status: "read", ...view };
  }

  async function guarded(run: () => Promise<DamlTypesResponse>): Promise<DamlTypesResponse> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof Unknown) return { status: "unknown", source: error.source, reason: error.message };
      throw error;
    }
  }

  return {
    async darTypes(sha256, ctx) {
      const paths = await deps.paths(ctx);
      return guarded(async () => {
        const all = await candidates(ctx, paths);
        const candidate = all.find((entry) => entry.source.sha256 === sha256);
        if (candidate === undefined) throw notFound(`Sandtable has no DAR with checksum ${sha256}: upload it, or name it in the spec`);
        const contents = await contentsOf(candidate, await readerOf(ctx, paths));
        const main = contents.mainPackageId ?? packageIdsOf(contents)[0];
        if (main === undefined) return { status: "unknown", source: candidate.source, reason: `${candidate.source.fileName} holds no Daml-LF package` };
        return answer(contents, main, candidate.source);
      });
    },

    async packageTypes(packageId, ctx) {
      const paths = await deps.paths(ctx);
      return guarded(async () => {
        const all = await candidates(ctx, paths);
        const reader = await readerOf(ctx, paths);
        // DARs known to hold the package first, then the rest, which have to be read to tell.
        const ordered = [...all.filter((entry) => entry.known.includes(packageId)), ...all.filter((entry) => !entry.known.includes(packageId))];
        const unreadable: string[] = [];
        for (const candidate of ordered) {
          let contents: DarContents;
          try {
            contents = await contentsOf(candidate, reader);
          } catch (error) {
            if (!(error instanceof Unknown)) throw error;
            unreadable.push(error.message);
            continue;
          }
          if (packageIdsOf(contents).includes(packageId)) return answer(contents, packageId, candidate.source);
        }
        // Absent only when every DAR could be read. Otherwise the package may be in one that could not.
        if (unreadable.length > 0)
          throw new Unknown(`No readable DAR holds package ${packageId}, and ${unreadable.length} could not be read: ${unreadable.join("; ")}`);
        throw notFound(
          `No DAR Sandtable stored or the spec names holds package ${packageId}. Upload its DAR through Sandtable to get a form, or type the template id and the JSON arguments`,
        );
      });
    },
  };
}

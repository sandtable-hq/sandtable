// DAR upload and the DAR list (PLAN.md sections 7.5 and 7.6). An upload is safe: it adds packages
// and interrupts nothing. It follows probe, act, probe on every validator: list the packages, upload
// with vetting, list the packages and the vetting again. The bytes are kept in the DAR store by
// checksum, and nothing is written into the spec: "add to spec" does that, on request.

import { readFile, realpath, stat } from "node:fs/promises";
import { basename, extname, resolve } from "node:path";
import type { PackageRef, ServerContext } from "@sandtable/model";
import { base64Problem, decodedSize, formatBytes } from "../shared/bytes.ts";
import { flagOf, listOf, type UploadDarRequest } from "../shared/requests.ts";
import { DEPLOY_TOPICS } from "../shared/routes.ts";
import {
  MAX_DAR_BYTES,
  type DarListResponse,
  type DarOnUnit,
  type DarRow,
  type DarUnitOutcome,
  type MainPackage,
  type OnNode,
  type StoredDar,
  type UnitPackagesResponse,
  type UploadDarResponse,
  type VettingOutcome,
} from "../shared/types.ts";
import { adminLedger, errorText, requireUnit, requireValidator, validatorsOf, type DeployDeps, type DeployPaths } from "./context.ts";
import { describeError, invalid, unknownReason } from "./errors.ts";
import { indexSpecDars, samePath, specPathFor, specRelativePath, type SpecDar } from "./spec-dars.ts";

interface DarBytes {
  bytes: Uint8Array;
  fileName: string;
  source: StoredDar["source"];
}

async function readDarBytes(body: UploadDarRequest, paths: DeployPaths): Promise<DarBytes> {
  if (body.content !== undefined) {
    const { base64, fileName } = body.content;
    const problem = base64Problem(base64);
    if (problem !== null) throw invalid(problem);
    const size = decodedSize(base64);
    if (size > MAX_DAR_BYTES) throw invalid(`${fileName} is ${formatBytes(size)}. The largest DAR Sandtable takes is ${formatBytes(MAX_DAR_BYTES)}`);
    if (size === 0) throw invalid(`${fileName} is empty`);
    return { bytes: new Uint8Array(Buffer.from(base64, "base64")), fileName: basename(fileName), source: { kind: "upload" } };
  }
  if (body.path === undefined) throw invalid("give either path or content");
  // The daemon reads this file for a client, so it reads only DARs: the real path, after symlinks,
  // must end in .dar and the file must be a zip archive. Any other file on the machine is refused.
  // The path as given (resolved, not real) stays the DAR's source, so it matches the spec's paths.
  const file = resolve(paths.specDir, body.path);
  const real = await realpath(file).catch((error: unknown) => {
    throw invalid(`${body.path} cannot be read: ${errorText(error)}`);
  });
  if (extname(real).toLowerCase() !== ".dar") throw invalid(`${body.path} is not a .dar file`);
  const info = await stat(real).catch((error: unknown) => {
    throw invalid(`${body.path} cannot be read: ${errorText(error)}`);
  });
  if (!info.isFile()) throw invalid(`${body.path} is not a file`);
  if (info.size > MAX_DAR_BYTES) throw invalid(`${body.path} is ${formatBytes(info.size)}. The largest DAR Sandtable takes is ${formatBytes(MAX_DAR_BYTES)}`);
  if (info.size === 0) throw invalid(`${body.path} is empty`);
  const bytes = new Uint8Array(await readFile(real));
  if (!isZip(bytes)) throw invalid(`${body.path} is not a DAR: a DAR is a zip archive`);
  return { bytes, fileName: basename(file), source: { kind: "path", path: file } };
}

// A zip archive starts with a local file header, "PK\x03\x04".
function isZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

// "app-1.0.0.dar" -> { name: "app", version: "1.0.0" }, as dpm names its output.
export function nameAndVersionOf(fileName: string): { name: string; version: string } | null {
  const match = /^(.+)-(\d+(?:\.\d+)*(?:[-+][0-9A-Za-z.+-]*)?)\.dar$/i.exec(fileName);
  return match?.[1] && match[2] ? { name: match[1], version: match[2] } : null;
}

// The DAR's main package from what the nodes list. See MainPackageBasis in shared/types.ts.
export function findMainPackage(fileName: string, listed: readonly PackageRef[][], added: readonly PackageRef[][]): MainPackage | null {
  const wanted = nameAndVersionOf(fileName);
  if (wanted !== null) {
    const ids = new Map<string, PackageRef>();
    for (const refs of listed) for (const ref of refs) if (ref.name === wanted.name && ref.version === wanted.version) ids.set(ref.packageId, ref);
    const [only] = ids.values();
    if (ids.size === 1 && only) return { ...only, basis: "file-name" };
  }
  // A node that had every dependency gains only the main package. Another node may have gained the
  // dependencies too, so its list must contain that package as well.
  const singles = new Map<string, PackageRef>();
  for (const refs of added) {
    const [first] = refs;
    if (refs.length === 1 && first) singles.set(first.packageId, first);
  }
  const [single] = singles.values();
  if (singles.size !== 1 || !single) return null;
  const consistent = added.every((refs) => refs.length === 0 || refs.some((ref) => ref.packageId === single.packageId));
  return consistent ? { ...single, basis: "only-new-package" } : null;
}

function mergePackages(...lists: readonly PackageRef[][]): PackageRef[] {
  const byId = new Map<string, PackageRef>();
  for (const list of lists) for (const ref of list) if (!byId.has(ref.packageId)) byId.set(ref.packageId, ref);
  return [...byId.values()].sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "") || a.packageId.localeCompare(b.packageId));
}

interface UploadAttempt {
  unit: string;
  before: PackageRef[] | null;
  after: PackageRef[] | null;
  failure: DarUnitOutcome | null;
}

async function uploadTo(
  ctx: ServerContext,
  unit: string,
  bytes: Uint8Array,
  vetAllPackages: boolean,
  synchronizerId: string | undefined,
): Promise<UploadAttempt> {
  const ledger = adminLedger(ctx, unit);
  // Probe. A failed listing does not stop the upload, it only means "added" cannot be told.
  const before = await ledger.packages().catch(() => null);
  try {
    await ledger.uploadDar(bytes, synchronizerId === undefined ? { vetAllPackages } : { vetAllPackages, synchronizerId });
  } catch (error) {
    const described = describeError(error);
    const mayHaveUploaded = described.reason === "unreachable" || described.reason === "protocol" || described.reason === "error";
    return { unit, before, after: null, failure: { unit, outcome: "failed", ...described, mayHaveUploaded } };
  }
  const after = await ledger.packages().catch(() => null);
  return { unit, before, after, failure: null };
}

async function vettingOn(
  ctx: ServerContext,
  unit: string,
  packageIds: ReadonlySet<string>,
): Promise<{ vetting: VettingOutcome[] | null; unknown: string | null }> {
  if (packageIds.size === 0) {
    return { vetting: null, unknown: "No package of this DAR is known: the node already had all of them, and the file name does not name its main package" };
  }
  const ledger = adminLedger(ctx, unit);
  try {
    const [participantId, entries] = await Promise.all([ledger.participantId(), ledger.vetting()]);
    const vetting = entries
      .filter((entry) => entry.participantId === participantId)
      .map((entry) => {
        const vetted = new Set(entry.packages.map((ref) => ref.packageId));
        return { synchronizerId: entry.synchronizerId, vetted: [...packageIds].filter((id) => vetted.has(id)).length, of: packageIds.size };
      })
      .sort((a, b) => a.synchronizerId.localeCompare(b.synchronizerId));
    return { vetting, unknown: null };
  } catch (error) {
    return { vetting: null, unknown: unknownReason(error) };
  }
}

export interface UploadOptions {
  // The DAR's main package, when the caller read it from the DAR itself, as watch mode does. It wins
  // over what the nodes' listings suggest: a DAR watch mode built keeps the file name the spec gives
  // it, which may name an earlier version.
  mainPackage?: MainPackage;
}

export async function uploadDar(body: UploadDarRequest, ctx: ServerContext, deps: DeployDeps, options: UploadOptions = {}): Promise<UploadDarResponse> {
  const spec = await ctx.network.spec();
  const units = listOf(body.on);
  if (units.length === 0) throw invalid("name at least one validator to upload to");
  for (const unit of units) requireValidator(spec, unit);
  const vetAllPackages = flagOf(body.vetAllPackages, true);
  const paths = await deps.paths(ctx);
  const store = deps.store(paths);
  const dar = await readDarBytes(body, paths);

  const { sha256, file } = await store.put(dar.bytes);
  const earlier = await store.get(sha256);
  const attempts = await Promise.all(units.map((unit) => uploadTo(ctx, unit, dar.bytes, vetAllPackages, body.synchronizerId)));

  const added = attempts.map((attempt) => (attempt.before !== null && attempt.after !== null ? diff(attempt.after, attempt.before) : null));
  const knownAdded = added.filter((refs): refs is PackageRef[] => refs !== null);
  const listed = attempts.flatMap((attempt) => (attempt.after === null ? [] : [attempt.after]));
  const mainPackage = options.mainPackage ?? earlier?.mainPackage ?? findMainPackage(dar.fileName, listed, knownAdded);
  const packages = mergePackages(earlier?.packages ?? [], ...knownAdded);
  const known = new Set([...(mainPackage ? [mainPackage.packageId] : []), ...packages.map((ref) => ref.packageId)]);

  const outcomes = await Promise.all(
    attempts.map(async (attempt, index): Promise<DarUnitOutcome> => {
      if (attempt.failure !== null) return attempt.failure;
      const { vetting, unknown } = await vettingOn(ctx, attempt.unit, known);
      return {
        unit: attempt.unit,
        outcome: "uploaded",
        added: added[index] ?? null,
        packageCount: attempt.after?.length ?? null,
        vetting,
        vettingUnknown: unknown,
      };
    }),
  );

  const now = deps.now().toISOString();
  const sourcePath = dar.source.kind === "path" ? specPathFor(paths.specDir, dar.source.path) : null;
  const storedPath = specRelativePath(paths.specDir, file);
  const succeeded = outcomes.filter((outcome) => outcome.outcome === "uploaded").map((outcome) => outcome.unit);
  const record: StoredDar = {
    sha256,
    size: dar.bytes.length,
    fileName: dar.fileName,
    source: dar.source,
    storedPath,
    specPath: sourcePath ?? earlier?.specPath ?? storedPath,
    firstUploadedAt: earlier?.firstUploadedAt ?? now,
    lastUploadedAt: now,
    uploadedTo: [...new Set([...(earlier?.uploadedTo ?? []), ...succeeded])].sort(),
    mainPackage,
    packages,
  };
  await store.save(record);

  const specDars = await indexSpecDars(spec, paths.specDir, () => ctx.network.lock());
  const inSpecOn = specEntriesFor(record, specDars.dars, paths.specDir).flatMap((entry) => entry.on);
  ctx.events.publish(DEPLOY_TOPICS.dars, { sha256, units });
  ctx.log(`deploy: uploaded ${dar.fileName} (${sha256.slice(0, 12)}) to ${succeeded.join(", ") || "no validator"}`);
  return { dar: record, vetAllPackages, units: outcomes, inSpecOn: [...new Set(inSpecOn)].sort() };
}

function diff(after: readonly PackageRef[], before: readonly PackageRef[]): PackageRef[] {
  const had = new Set(before.map((ref) => ref.packageId));
  return after.filter((ref) => !had.has(ref.packageId));
}

// Spec entries that name a stored DAR: by checksum, or by path when the file cannot be hashed.
function specEntriesFor(record: StoredDar, specDars: readonly SpecDar[], specDir: string): SpecDar[] {
  return specDars.filter((entry) => (entry.sha256 !== null ? entry.sha256 === record.sha256 : samePath(specDir, entry.path, record.specPath)));
}

type PackageRead = { ok: true; ids: Set<string> } | { ok: false; reason: string };

function onNodeOf(read: PackageRead | undefined, mainPackageId: string | null, packages: readonly PackageRef[]): { onNode: OnNode; reason: string | null } {
  if (read === undefined || !read.ok) return { onNode: "unknown", reason: read?.ok === false ? read.reason : "not read" };
  if (mainPackageId !== null) return { onNode: read.ids.has(mainPackageId) ? "yes" : "no", reason: null };
  if (packages.length === 0) return { onNode: "unknown", reason: "the DAR's packages are not known" };
  const present = packages.filter((ref) => read.ids.has(ref.packageId)).length;
  if (present === packages.length) return { onNode: "yes", reason: null };
  if (present === 0) return { onNode: "no", reason: null };
  return { onNode: "unknown", reason: `the node lists ${present} of the ${packages.length} packages known to be in it` };
}

export async function listDars(ctx: ServerContext, deps: DeployDeps): Promise<DarListResponse> {
  const spec = await ctx.network.spec();
  const paths = await deps.paths(ctx);
  const validators = validatorsOf(spec);
  const notes: string[] = [];

  const [stored, specDars, reads] = await Promise.all([
    deps
      .store(paths)
      .list()
      .catch((error: unknown) => {
        notes.push(`Sandtable's DAR store could not be read: ${errorText(error)}`);
        return [] as StoredDar[];
      }),
    indexSpecDars(spec, paths.specDir, () => ctx.network.lock()),
    Promise.all(
      validators.map(async (unit): Promise<[string, PackageRead]> => {
        try {
          const refs = await adminLedger(ctx, unit).packages();
          return [unit, { ok: true, ids: new Set(refs.map((ref) => ref.packageId)) }];
        } catch (error) {
          return [unit, { ok: false, reason: unknownReason(error) }];
        }
      }),
    ),
  ]);
  notes.push(...specDars.notes);
  const packageReads = new Map(reads);

  const rows = new Map<string, DarRow>();
  const used = new Set<SpecDar>();
  for (const record of stored) {
    const entries = specEntriesFor(record, specDars.dars, paths.specDir);
    entries.forEach((entry) => used.add(entry));
    const lockMain = entries.find((entry) => entry.mainPackageId !== null)?.mainPackageId ?? null;
    const mainPackage = record.mainPackage ?? (lockMain === null ? null : { packageId: lockMain, name: null, version: null, basis: "lock" as const });
    rows.set(record.sha256, {
      key: record.sha256,
      sha256: record.sha256,
      fileName: record.fileName,
      mainPackage,
      stored: record,
      specEntries: entries.map((entry) => ({ path: entry.path, on: entry.on })),
      units: [],
    });
  }
  for (const entry of specDars.dars) {
    if (used.has(entry)) continue;
    const key = entry.sha256 ?? `path:${entry.path}`;
    const row = rows.get(key);
    if (row) {
      row.specEntries.push({ path: entry.path, on: entry.on });
      continue;
    }
    rows.set(key, {
      key,
      sha256: entry.sha256,
      fileName: basename(entry.path),
      mainPackage: entry.mainPackageId === null ? null : { packageId: entry.mainPackageId, name: null, version: null, basis: "lock" },
      stored: null,
      specEntries: [{ path: entry.path, on: entry.on }],
      units: [],
    });
  }

  for (const row of rows.values()) {
    row.units = validators.map((unit): DarOnUnit => {
      const inSpec = row.specEntries.some((entry) => entry.on.includes(unit));
      const { onNode, reason } = onNodeOf(packageReads.get(unit), row.mainPackage?.packageId ?? null, row.stored?.packages ?? []);
      return { unit, inSpec, onNode, reason };
    });
  }
  const dars = [...rows.values()].sort((a, b) => a.fileName.localeCompare(b.fileName) || a.key.localeCompare(b.key));
  return { dars, validators, notes };
}

export async function unitPackages(unit: string, ctx: ServerContext): Promise<UnitPackagesResponse> {
  requireUnit(await ctx.network.spec(), unit);
  const packages = await adminLedger(ctx, unit).packages();
  return { unit, packages: mergePackages(packages) };
}

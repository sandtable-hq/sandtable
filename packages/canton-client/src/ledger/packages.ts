// DARs, packages, and vetting. JSON Ledger API, PackageManagementService and PackageService.

import type { PackageRef, VettingEntry } from "@sandtable/model";
import { allPages } from "../paging.ts";
import { list, nextPageToken, object, optionalString, parseBody, string, strings, type WireObject } from "../wire.ts";
import { ledgerCall, type LedgerContext } from "./context.ts";

// POST /v2/dars?vetAllPackages=<bool>[&synchronizerId=<id>], the DAR's bytes as the body -> {}.
// With vetting on and the participant connected to several synchronizers, the synchronizer must be
// named.
export function uploadDar(ctx: LedgerContext, dar: Uint8Array, options: { vetAllPackages: boolean; synchronizerId?: string }): Promise<void> {
  const query: [string, string][] = [["vetAllPackages", String(options.vetAllPackages)]];
  if (options.synchronizerId !== undefined) query.push(["synchronizerId", options.synchronizerId]);
  return ledgerCall(
    ctx,
    { method: "POST", path: "/v2/dars", query, body: { bytes: dar, contentType: "application/octet-stream" }, timeoutMs: ctx.longTimeoutMs },
    {
      decode: (response) => {
        object(parseBody(response), response.what);
      },
    },
  );
}

// GET /v2/packages -> { packageIds }. The Ledger API lists only ids. Names and versions come from the
// vetting list, which carries them for every package uploaded to this participant, so a package
// that no participant vets has neither.
export async function packages(ctx: LedgerContext): Promise<PackageRef[]> {
  const ids = await ledgerCall(
    ctx,
    { method: "GET", path: "/v2/packages" },
    { decode: (response) => strings(object(parseBody(response), response.what), "packageIds", response.what) },
  );
  if (ids.length === 0) return [];
  const named = new Map<string, PackageRef>();
  for (const entry of await vettedPackages(ctx, { packageMetadataFilter: { packageIds: ids } })) {
    for (const ref of entry.packages) if (ref.name !== null && !named.has(ref.packageId)) named.set(ref.packageId, ref);
  }
  return ids.map((packageId) => named.get(packageId) ?? { packageId, name: null, version: null });
}

// POST /v2/package-vetting/list {} -> { vettedPackages: [{ participantId, synchronizerId, packages }], nextPageToken }.
// Any participant answers for every participant on the synchronizers it is connected to, departed
// ones included (spike, F19).
export function vetting(ctx: LedgerContext): Promise<VettingEntry[]> {
  return vettedPackages(ctx, {});
}

function vettedPackages(ctx: LedgerContext, filter: Record<string, unknown>): Promise<VettingEntry[]> {
  return allPages("POST /v2/package-vetting/list", (pageToken) =>
    ledgerCall(
      ctx,
      { method: "POST", path: "/v2/package-vetting/list", body: { json: pageToken === null ? filter : { ...filter, pageToken } } },
      {
        decode: (response) => {
          const where = response.what;
          const body = object(parseBody(response), where);
          const items = list(body, "vettedPackages", where).map((entry) => vettingEntryOf(ctx, object(entry, where), where));
          return { items, next: nextPageToken(body, "nextPageToken", where) };
        },
      },
    ),
  );
}

function vettingEntryOf(ctx: LedgerContext, entry: WireObject, where: string): VettingEntry {
  const participantId = string(entry, "participantId", where);
  return {
    participantId,
    unit: ctx.unitOfParticipant(participantId),
    synchronizerId: string(entry, "synchronizerId", where),
    packages: list(entry, "packages", where).map((value) => {
      const vetted = object(value, where);
      return {
        packageId: string(vetted, "packageId", where),
        name: optionalString(vetted, "packageName", where),
        version: optionalString(vetted, "packageVersion", where),
      };
    }),
  };
}

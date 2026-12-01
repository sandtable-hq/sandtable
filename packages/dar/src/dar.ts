// Reads a DAR: a zip archive with META-INF/MANIFEST.MF and one .dalf file per Daml-LF package, the
// main package and every package it depends on. Each .dalf is a daml_lf.Archive: a hash function, the
// hash, and the payload it hashes, a daml_lf.ArchivePayload holding a Daml-LF 1 or Daml-LF 2 package.
// The package id is the hash, checked here against the payload.
//
// Daml-LF 2 packages are described in full (lf2.ts). A Daml-LF 1 package is reported as unsupported
// with its package id and version, and the rest of the DAR is still read: this reader decodes
// Daml-LF 2 only, and does not load daml_lf1.proto. Every archive in the DARs of the stack's images is
// Daml-LF 2.1 or 2.3. Expressions are not decoded, except to read a template's signatories and
// observers.

import { createHash } from "node:crypto";
import type { DamlArchive, DarContents } from "@sandtable/model";
import { describeLf2Package, type PartyReader } from "./lf2.ts";
import { parseManifest, type DarManifest } from "./manifest.ts";
import { createPartyReader } from "./parties.ts";
import { bytes, int, oneof, ProtoDecoder, str, type DecodedMessage, type ProtoSchema } from "./protobuf.ts";
import { ARCHIVE, ARCHIVE_PAYLOAD, LF2_EXPR, LF2_PACKAGE, loadDamlLfSchema } from "./schema.ts";
import { ZipArchive, type ZipOptions } from "./zip.ts";

export const MANIFEST = "META-INF/MANIFEST.MF";

// daml_lf.HashFunction.SHA256.
const SHA256 = 0;

export class DarError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DarError";
  }
}

export interface DarReader {
  // Throws DarError when the bytes are not a zip archive. Anything wrong inside is reported in the
  // answer: problems with the DAR, and archives that failed or are unsupported.
  read(dar: Uint8Array): DarContents;
  // One .dalf file on its own.
  readArchive(dalf: Uint8Array, name: string): DamlArchive;
}

export interface DarReaderOptions extends ZipOptions {
  // Read signatories and observers from the templates' expressions. Defaults to true.
  parties?: boolean;
}

// A reader with the Daml-LF protos from a folder: a stack's proto cache, or any folder that holds
// com/digitalasset/daml/lf/archive/ itself or in one of its folders.
export async function createDarReader(protoDir: string, options: DarReaderOptions = {}): Promise<DarReader> {
  return darReaderFor(await loadDamlLfSchema(protoDir), options);
}

export function darReaderFor(schema: ProtoSchema, options: DarReaderOptions = {}): DarReader {
  // Expressions are kept as bytes: describing a package needs none of them, and they are most of it.
  const decoder = new ProtoDecoder(schema, { lazy: new Set([LF2_EXPR]) });
  const parties: PartyReader = options.parties === false ? noParties : createPartyReader(new ProtoDecoder(schema));

  function readArchive(dalf: Uint8Array, name: string): DamlArchive {
    let archive: DecodedMessage;
    try {
      archive = decoder.decode(ARCHIVE, dalf);
    } catch (error) {
      return { status: "failed", dalf: name, packageId: null, reason: `not a Daml-LF archive: ${message(error)}` };
    }
    const hash = str(archive, "hash");
    const packageId = /^[0-9a-f]{64}$/.test(hash) ? hash : null;
    const hashFunction = int(archive, "hash_function");
    if (hashFunction !== SHA256)
      return { status: "failed", dalf: name, packageId, reason: `the archive uses hash function ${hashFunction}, which this reader does not know` };
    const payload = bytes(archive, "payload");
    const actual = createHash("sha256").update(payload).digest("hex");
    if (actual !== hash)
      return { status: "failed", dalf: name, packageId, reason: `the payload's SHA-256 is ${actual}, not the archive's hash ${hash || "(empty)"}` };

    let decoded: DecodedMessage;
    try {
      decoded = decoder.decode(ARCHIVE_PAYLOAD, payload);
    } catch (error) {
      return { status: "failed", dalf: name, packageId: hash, reason: `the archive payload does not decode: ${message(error)}` };
    }
    const minor = str(decoded, "minor");
    switch (oneof(decoded, "Sum")) {
      case "daml_lf_1":
        return {
          status: "unsupported",
          dalf: name,
          packageId: hash,
          lfVersion: `1.${minor}`,
          reason: "a Daml-LF 1 package, which this reader does not decode: it reads Daml-LF 2 only",
        };
      case "daml_lf_2": {
        const lfVersion = `2.${minor}`;
        try {
          // A field the pinned protos do not define is skipped. It may hold something this reader would
          // describe, so the package says so.
          const unknown = new Set<string>();
          const pkg = decoder.decode(LF2_PACKAGE, bytes(decoded, "daml_lf_2"), (type, number) => unknown.add(`${type} field ${number}`));
          const described = describeLf2Package({ packageId: hash, lfVersion, pkg, parties });
          for (const field of unknown)
            described.problems.push({
              where: field,
              message: `the package uses ${field}, which the Daml-LF protos this reader loaded do not define. It was skipped`,
            });
          return { status: "decoded", dalf: name, package: described };
        } catch (error) {
          return { status: "failed", dalf: name, packageId: hash, reason: `the Daml-LF ${lfVersion} package does not decode: ${message(error)}` };
        }
      }
      default:
        return { status: "failed", dalf: name, packageId: hash, reason: "the archive payload holds no package of a Daml-LF version this reader knows" };
    }
  }

  function read(dar: Uint8Array): DarContents {
    let zip: ZipArchive;
    try {
      zip = new ZipArchive(dar, options);
    } catch (error) {
      throw new DarError(`not a DAR: ${message(error)}`);
    }
    const problems: string[] = [];
    let manifest: DarManifest | null = null;
    if (!zip.has(MANIFEST)) {
      problems.push(`the DAR has no ${MANIFEST}, so its main package is not known. Every .dalf file in it is read`);
    } else {
      try {
        manifest = parseManifest(new TextDecoder("utf-8", { fatal: true }).decode(zip.read(MANIFEST)));
      } catch (error) {
        problems.push(`${MANIFEST} cannot be read: ${message(error)}. Every .dalf file in the DAR is read`);
      }
    }
    if (manifest !== null && manifest.format !== null && manifest.format !== "daml-lf")
      problems.push(`the manifest says the format is ${manifest.format}, not daml-lf`);
    if (manifest !== null && manifest.mainDalf === null) problems.push("the manifest names no Main-Dalf, so the main package is not known");

    const listed =
      manifest !== null && manifest.dalfs.length > 0 ? manifest.dalfs : zip.entries.filter((entry) => entry.name.endsWith(".dalf")).map((entry) => entry.name);
    const mainDalf = manifest?.mainDalf ?? null;
    const names = mainDalf === null ? listed : [mainDalf, ...listed.filter((name) => name !== mainDalf)];
    const archives: DamlArchive[] = [];
    for (const name of [...new Set(names)]) {
      if (!zip.has(name)) {
        problems.push(`the manifest names ${name}, which the DAR does not hold`);
        continue;
      }
      let dalf: Uint8Array;
      try {
        dalf = zip.read(name);
      } catch (error) {
        archives.push({ status: "failed", dalf: name, packageId: null, reason: message(error) });
        continue;
      }
      archives.push(readArchive(dalf, name));
    }
    const main = mainDalf === null ? undefined : archives.find((archive) => archive.dalf === mainDalf);
    const mainPackageId = main === undefined ? null : main.status === "decoded" ? main.package.packageId : main.packageId;
    return { name: manifest?.name ?? null, sdkVersion: manifest?.sdkVersion ?? null, mainPackageId, archives, problems };
  }

  return { read, readArchive };
}

const noParties: PartyReader = {
  partyFields: () => ({ readable: false, reason: "not read: the reader was asked not to read expressions" }),
};

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

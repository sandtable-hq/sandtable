// What the lock records about a DAR (PLAN.md section 10.2): its sha256 and its main package id. A
// DAR is a zip archive whose META-INF/MANIFEST.MF names the main DALF, and a DALF's file name ends
// with its package id. Only the central directory and the manifest are read: the DALFs themselves
// are never decompressed or parsed.

import { createHash } from "node:crypto";
import { inflateRawSync } from "node:zlib";

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_FILE_HEADER = 0x02014b50;
const LOCAL_FILE_HEADER = 0x04034b50;
const MANIFEST = "META-INF/MANIFEST.MF";
const PACKAGE_ID = /-([0-9a-f]{64})\.dalf$/;

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

interface Entry {
  name: string;
  method: number;
  compressedSize: number;
  localOffset: number;
}

function centralDirectory(bytes: Buffer): Entry[] {
  // The end record is the last 22 bytes, unless the archive has a comment of up to 65535 bytes.
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at--) {
    if (bytes.readUInt32LE(at) === END_OF_CENTRAL_DIRECTORY) {
      end = at;
      break;
    }
  }
  if (end === -1) throw new Error("it is not a zip archive");
  const count = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  const entries: Entry[] = [];
  for (let index = 0; index < count; index++) {
    if (at + 46 > bytes.length || bytes.readUInt32LE(at) !== CENTRAL_FILE_HEADER) throw new Error("its central directory is damaged");
    const nameLength = bytes.readUInt16LE(at + 28);
    const extraLength = bytes.readUInt16LE(at + 30);
    const commentLength = bytes.readUInt16LE(at + 32);
    entries.push({
      name: bytes.toString("utf8", at + 46, at + 46 + nameLength),
      method: bytes.readUInt16LE(at + 10),
      compressedSize: bytes.readUInt32LE(at + 20),
      localOffset: bytes.readUInt32LE(at + 42),
    });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function contentOf(bytes: Buffer, entry: Entry): Buffer {
  const at = entry.localOffset;
  if (at + 30 > bytes.length || bytes.readUInt32LE(at) !== LOCAL_FILE_HEADER) throw new Error(`the entry ${entry.name} is damaged`);
  const start = at + 30 + bytes.readUInt16LE(at + 26) + bytes.readUInt16LE(at + 28);
  const data = bytes.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return data;
  if (entry.method === 8) return inflateRawSync(data);
  throw new Error(`the entry ${entry.name} uses compression method ${entry.method}`);
}

// A manifest's attributes. Lines longer than 72 bytes continue on the next line after one space.
function attributes(manifest: string): Map<string, string> {
  const lines: string[] = [];
  for (const line of manifest.split(/\r?\n/)) {
    if (line.startsWith(" ") && lines.length > 0) lines[lines.length - 1] += line.slice(1);
    else lines.push(line);
  }
  const found = new Map<string, string>();
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon > 0) found.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
  }
  return found;
}

// The main package id the DAR's manifest names. Throws, saying why, when the DAR does not tell.
export function mainPackageIdOf(dar: Uint8Array): string {
  const bytes = Buffer.from(dar.buffer, dar.byteOffset, dar.byteLength);
  const entries = centralDirectory(bytes);
  const manifest = entries.find((entry) => entry.name === MANIFEST);
  if (manifest === undefined) throw new Error(`it has no ${MANIFEST}`);
  const mainDalf = attributes(contentOf(bytes, manifest).toString("utf8")).get("Main-Dalf");
  if (mainDalf === undefined) throw new Error(`its manifest names no Main-Dalf`);
  const id = PACKAGE_ID.exec(mainDalf)?.[1];
  if (id === undefined) throw new Error(`its main DALF ${mainDalf} does not end with a package id`);
  return id;
}

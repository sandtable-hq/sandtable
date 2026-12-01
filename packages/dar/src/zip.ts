// Reads the files of a zip archive in memory, as a DAR is one. It reads the central directory at the
// end of the archive, then each entry's local header for where its data starts, and inflates
// deflated entries with node:zlib. Every entry is checked against its size and CRC-32 before it is
// returned. Nothing is written to disk.
//
// Supported: stored and deflated entries, data descriptors (the central directory's sizes are used),
// and archive comments. Not supported, and reported as such: ZIP64, encryption, archives split over
// several disks, and other compression methods.

import { crc32, inflateRawSync } from "node:zlib";

export interface ZipEntry {
  name: string;
  // 0 stored, 8 deflated.
  method: number;
  compressedSize: number;
  size: number;
  crc32: number;
  // Offset of the entry's local header.
  offset: number;
  // "Version made by": its high byte is the system that wrote the entry, 3 for Unix.
  madeBy: number;
  // The external file attributes. From Unix, the high 16 bits are the file's mode, which says
  // whether the entry is a regular file, a folder, or a symbolic link (unixModeOf).
  externalAttributes: number;
}

// The Unix mode an entry carries, file type included, or null when no Unix system wrote it.
export function unixModeOf(entry: Pick<ZipEntry, "madeBy" | "externalAttributes">): number | null {
  if (entry.madeBy >>> 8 !== 3) return null;
  return (entry.externalAttributes >>> 16) & 0xffff;
}

export interface ZipOptions {
  // The largest uncompressed entry that is read. Defaults to 256 MiB.
  maxEntrySize?: number;
}

export class ZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipError";
  }
}

const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const EOCD_SIZE = 22;
const MAX_COMMENT = 0xffff;

const STORED = 0;
const DEFLATED = 8;

const names = new TextDecoder("utf-8");

export class ZipArchive {
  readonly entries: readonly ZipEntry[];
  private readonly bytes: Uint8Array;
  private readonly view: DataView;
  private readonly maxEntrySize: number;
  private readonly byName: Map<string, ZipEntry>;

  constructor(bytes: Uint8Array, options: ZipOptions = {}) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.maxEntrySize = options.maxEntrySize ?? 256 * 1024 * 1024;
    this.entries = this.readCentralDirectory();
    this.byName = new Map(this.entries.map((entry) => [entry.name, entry]));
  }

  has(name: string): boolean {
    return this.byName.has(name);
  }

  // The uncompressed bytes of an entry, checked against its size and CRC-32.
  read(name: string): Uint8Array {
    const entry = this.byName.get(name);
    if (entry === undefined) throw new ZipError(`the archive has no entry ${name}`);
    return this.readEntry(entry);
  }

  readEntry(entry: ZipEntry): Uint8Array {
    if (entry.size > this.maxEntrySize)
      throw new ZipError(`${entry.name} is ${entry.size} bytes uncompressed, more than the ${this.maxEntrySize} this reader takes`);
    const at = entry.offset;
    if (at + 30 > this.bytes.length || this.view.getUint32(at, true) !== LOCAL) throw new ZipError(`${entry.name}: no local header at offset ${at}`);
    const nameLength = this.view.getUint16(at + 26, true);
    const extraLength = this.view.getUint16(at + 28, true);
    const start = at + 30 + nameLength + extraLength;
    const end = start + entry.compressedSize;
    if (end > this.bytes.length) throw new ZipError(`${entry.name}: its data runs past the end of the archive`);
    const raw = this.bytes.subarray(start, end);
    let data: Uint8Array;
    if (entry.method === STORED) {
      data = raw;
    } else if (entry.method === DEFLATED) {
      try {
        data = new Uint8Array(inflateRawSync(raw, { maxOutputLength: Math.max(entry.size, 1) }));
      } catch (error) {
        throw new ZipError(`${entry.name} does not inflate to its stated ${entry.size} bytes: ${error instanceof Error ? error.message : String(error)}`);
      }
    } else {
      throw new ZipError(`${entry.name} uses compression method ${entry.method}. Only stored (0) and deflated (8) entries are read`);
    }
    if (data.length !== entry.size) throw new ZipError(`${entry.name} is ${data.length} bytes, but the archive says ${entry.size}`);
    if (crc32(data) >>> 0 !== entry.crc32) throw new ZipError(`${entry.name} does not match its CRC-32: the archive is damaged`);
    return data;
  }

  private readCentralDirectory(): ZipEntry[] {
    const { bytes, view } = this;
    if (bytes.length < EOCD_SIZE) throw new ZipError("not a zip archive: too short");
    // The end of central directory record is the last thing in the file, before a comment of up to
    // 64 KiB.
    let eocd = -1;
    for (let at = bytes.length - EOCD_SIZE; at >= Math.max(0, bytes.length - EOCD_SIZE - MAX_COMMENT); at--) {
      if (view.getUint32(at, true) === EOCD && at + EOCD_SIZE + view.getUint16(at + 20, true) === bytes.length) {
        eocd = at;
        break;
      }
    }
    if (eocd === -1) throw new ZipError("not a zip archive: no end of central directory record");
    if (eocd >= 20 && view.getUint32(eocd - 20, true) === ZIP64_LOCATOR) throw new ZipError("ZIP64 archives are not supported");
    const disk = view.getUint16(eocd + 4, true);
    const centralDisk = view.getUint16(eocd + 6, true);
    const count = view.getUint16(eocd + 10, true);
    const size = view.getUint32(eocd + 12, true);
    const offset = view.getUint32(eocd + 16, true);
    if (disk !== 0 || centralDisk !== 0 || view.getUint16(eocd + 8, true) !== count) throw new ZipError("archives split over several disks are not supported");
    if (offset + size > eocd) throw new ZipError("the central directory runs past its end record: the archive is damaged");

    const entries: ZipEntry[] = [];
    let at = offset;
    for (let index = 0; index < count; index++) {
      if (at + 46 > eocd || view.getUint32(at, true) !== CENTRAL) throw new ZipError(`central directory entry ${index} is damaged`);
      const madeBy = view.getUint16(at + 4, true);
      const flags = view.getUint16(at + 8, true);
      const method = view.getUint16(at + 10, true);
      const crc = view.getUint32(at + 16, true);
      const compressedSize = view.getUint32(at + 20, true);
      const uncompressedSize = view.getUint32(at + 24, true);
      const nameLength = view.getUint16(at + 28, true);
      const extraLength = view.getUint16(at + 30, true);
      const commentLength = view.getUint16(at + 32, true);
      const externalAttributes = view.getUint32(at + 38, true);
      const localOffset = view.getUint32(at + 42, true);
      if (at + 46 + nameLength > eocd) throw new ZipError(`central directory entry ${index} is damaged`);
      const name = names.decode(bytes.subarray(at + 46, at + 46 + nameLength));
      if (flags & 1) throw new ZipError(`${name} is encrypted`);
      if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff)
        throw new ZipError("ZIP64 archives are not supported");
      entries.push({ name, method, compressedSize, size: uncompressedSize, crc32: crc, offset: localOffset, madeBy, externalAttributes });
      at += 46 + nameLength + extraLength + commentLength;
    }
    return entries;
  }
}

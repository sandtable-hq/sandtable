// A small DAR for tests: a zip archive with a META-INF/MANIFEST.MF that names its main DALF, as dpm
// writes them, and DALF entries whose bytes are placeholders. Enough for code that reads the
// manifest and checksums the file; a real participant would reject it.

import { crc32, deflateRawSync } from "node:zlib";

export interface FakeDarOptions {
  name: string;
  version: string;
  // 64 hex characters. The main DALF's file name ends with it.
  packageId: string;
  // Compress the manifest, as most zip writers do. Default true.
  deflate?: boolean;
  // Bytes that make two DARs of the same package differ, like a rebuild.
  build?: string;
}

interface ZipEntry {
  name: string;
  data: Uint8Array;
  deflate: boolean;
}

function zip(entries: ZipEntry[]): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const stored = entry.deflate ? deflateRawSync(entry.data) : Buffer.from(entry.data);
    const crc = crc32(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(entry.deflate ? 8 : 0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, stored);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(entry.deflate ? 8 : 0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(stored.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + stored.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, directory, end]));
}

export function fakeDar(options: FakeDarOptions): Uint8Array {
  const base = `${options.name}-${options.version}-${options.packageId}`;
  const mainDalf = `${base}/${base}.dalf`;
  // Manifest lines wrap at 72 bytes, continuing after a single space.
  const line = `Main-Dalf: ${mainDalf}`;
  const wrapped = [line.slice(0, 72), ...(line.slice(72).match(/.{1,71}/g) ?? []).map((part) => ` ${part}`)].join("\r\n");
  const manifest = ["Manifest-Version: 1.0", "Created-By: sandtable testkit", wrapped, `Name: ${options.name}`, `Version: ${options.version}`, "", ""].join(
    "\r\n",
  );
  return zip([
    { name: "META-INF/MANIFEST.MF", data: new TextEncoder().encode(manifest), deflate: options.deflate ?? true },
    {
      name: mainDalf,
      data: new TextEncoder().encode(`dalf of ${options.name} ${options.version}${options.build === undefined ? "" : ` ${options.build}`}`),
      deflate: false,
    },
  ]);
}

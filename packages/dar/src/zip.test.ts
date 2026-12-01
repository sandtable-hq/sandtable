import assert from "node:assert/strict";
import test from "node:test";
import { parseManifest } from "./manifest.ts";
import { concat, makeZip } from "./testing/wire.ts";
import { ZipArchive, ZipError, unixModeOf } from "./zip.ts";

const text = (value: string): Uint8Array => new TextEncoder().encode(value);
const big = text("Daml ".repeat(5000));

test("stored and deflated entries read back, with data descriptors and an archive comment", () => {
  const zip = new ZipArchive(
    makeZip(
      [
        { name: "a.txt", data: text("stored"), method: 0 },
        { name: "dir/b.dalf", data: big, method: 8 },
        { name: "c", data: big, method: 8, dataDescriptor: true },
        { name: "empty", data: new Uint8Array(0), method: 8 },
      ],
      "a comment",
    ),
  );
  assert.deepEqual(
    zip.entries.map((entry) => entry.name),
    ["a.txt", "dir/b.dalf", "c", "empty"],
  );
  assert.equal(new TextDecoder().decode(zip.read("a.txt")), "stored");
  assert.deepEqual(zip.read("dir/b.dalf"), big);
  assert.deepEqual(zip.read("c"), big);
  assert.equal(zip.read("empty").length, 0);
  assert.equal(zip.has("missing"), false);
  assert.throws(() => zip.read("missing"), /no entry missing/);
});

test("damage, unsupported features, and oversized entries are refused with a reason", () => {
  assert.throws(() => new ZipArchive(text("not a zip at all, just some text")), /no end of central directory/);
  assert.throws(() => new ZipArchive(new Uint8Array(4)), /too short/);

  const good = makeZip([{ name: "x", data: big, method: 8 }]);
  const corrupt = good.slice();
  corrupt[40] = (corrupt[40] ?? 0) ^ 0xff; // inside the deflated data
  assert.throws(() => new ZipArchive(corrupt).read("x"), ZipError);

  const stored = makeZip([{ name: "x", data: text("hello"), method: 0 }]);
  const flipped = stored.slice();
  flipped[31] = (flipped[31] ?? 0) ^ 1; // the stored bytes, after the 30-byte header and 1-byte name
  assert.throws(() => new ZipArchive(flipped).read("x"), /CRC-32/);

  assert.throws(() => new ZipArchive(makeZip([{ name: "x", data: text("a"), method: 12 }])).read("x"), /compression method 12/);
  assert.throws(() => new ZipArchive(makeZip([{ name: "x", data: text("a"), method: 0, flags: 1 }])), /encrypted/);
  assert.throws(() => new ZipArchive(makeZip([{ name: "x", data: big }]), { maxEntrySize: 100 }).read("x"), /more than the 100/);

  // A ZIP64 end-of-central-directory locator just before the end record.
  const zip64 = makeZip([{ name: "x", data: text("a"), method: 0 }]);
  const end = zip64.subarray(zip64.length - 22);
  const locator = new Uint8Array(20);
  new DataView(locator.buffer).setUint32(0, 0x07064b50, true);
  const withLocator = concat(zip64.subarray(0, zip64.length - 22), locator, end);
  assert.throws(() => new ZipArchive(withLocator), /ZIP64/);
});

test("a DAR manifest: continuation lines, CRLF, and the comma-separated archive list", () => {
  const manifest = parseManifest(
    [
      "Manifest-Version: 1.0",
      "Created-By: damlc",
      "Name: demo-1.0.0",
      "Sdk-Version: 3.4.0",
      "Main-Dalf: demo-1.0.0-ab/demo-1.0.0-",
      " ab.dalf",
      "Dalfs: demo-1.0.0-ab/demo-1.0.0-ab.dalf, demo-1.0.0-ab/daml-prim-c",
      " d.dalf,demo-1.0.0-ab/daml-stdlib-ef.dalf",
      "Format: daml-lf",
      "",
      "Name: per-entry section",
      "",
    ].join("\r\n"),
  );
  assert.equal(manifest.name, "demo-1.0.0");
  assert.equal(manifest.sdkVersion, "3.4.0");
  assert.equal(manifest.mainDalf, "demo-1.0.0-ab/demo-1.0.0-ab.dalf");
  assert.deepEqual(manifest.dalfs, ["demo-1.0.0-ab/demo-1.0.0-ab.dalf", "demo-1.0.0-ab/daml-prim-cd.dalf", "demo-1.0.0-ab/daml-stdlib-ef.dalf"]);
  assert.equal(manifest.format, "daml-lf");
  assert.equal(manifest.attributes.get("Created-By"), "damlc");

  const bare = parseManifest("Manifest-Version: 1.0\n");
  assert.equal(bare.name, null);
  assert.equal(bare.mainDalf, null);
  assert.deepEqual(bare.dalfs, []);
  assert.throws(() => parseManifest(" starts with a continuation"), /continuation/);
  assert.throws(() => parseManifest("no colon here"), /Name: value/);
});

test("an entry says which system wrote it and, from Unix, its mode, so a symbolic link can be told from a file", () => {
  const zip = new ZipArchive(
    makeZip([
      { name: "plain", data: text("a"), method: 0 },
      { name: "file", data: text("b"), method: 0, unixMode: 0o100644 },
      { name: "link", data: text("target"), method: 0, unixMode: 0o120777 },
    ]),
  );
  const [plain, file, link] = zip.entries;
  assert.ok(plain && file && link);
  assert.equal(unixModeOf(plain), null);
  assert.equal(unixModeOf(file), 0o100644);
  assert.equal((unixModeOf(link) ?? 0) & 0o170000, 0o120000);
});

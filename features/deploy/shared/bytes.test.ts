import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { base64Problem, bytesToBase64, decodedSize, formatBytes } from "./bytes.ts";

test("base64 matches Node's encoder for every padding case and across chunk boundaries", () => {
  for (const size of [0, 1, 2, 3, 4, 5, 12287, 12288, 12289, 40000]) {
    const bytes = new Uint8Array(randomBytes(size));
    const encoded = bytesToBase64(bytes);
    assert.equal(encoded, Buffer.from(bytes).toString("base64"), `size ${size}`);
    assert.equal(base64Problem(encoded), null);
    assert.equal(decodedSize(encoded), size);
  }
});

test("text that is not padded base64 is refused", () => {
  assert.match(base64Problem("abc") ?? "", /multiple of 4/);
  assert.match(base64Problem("ab!d") ?? "", /alphabet/);
  assert.match(base64Problem("a=bc") ?? "", /alphabet/);
});

test("sizes read the way people read them", () => {
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(2048), "2.0 KB");
  assert.equal(formatBytes(3 * 1024 * 1024), "3.0 MB");
});

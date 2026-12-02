// Checks on the samples in this folder, without Docker: each one's spec is valid, every file it names
// is here, and each DAR matches the sha256 its README records.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { isDarByPath } from "@sandtable/model";
import { readSpec } from "@sandtable/store";

const SAMPLES = join(import.meta.dirname, "..");

const samples = readdirSync(SAMPLES).filter((name) => existsSync(join(SAMPLES, name, "sandtable.json")));

test("the hello sample is here", () => {
  assert.deepEqual(samples, ["hello"]);
});

for (const sample of samples) {
  describe(`samples/${sample}`, () => {
    const dir = join(SAMPLES, sample);
    test("its network spec and app specs are valid", async () => {
      const read = await readSpec(join(dir, "sandtable.json"));
      assert.ok(read.ok, JSON.stringify(read));
    });

    test("every DAR it names is here, with the sha256 its README records", async () => {
      const read = await readSpec(join(dir, "sandtable.json"));
      assert.ok(read.ok);
      const readme = readFileSync(join(dir, "README.md"), "utf8");
      for (const dar of read.spec.seed.dars) {
        assert.ok(isDarByPath(dar), "a sample keeps its DARs in its folder");
        const file = join(dir, dar.path);
        assert.ok(existsSync(file), `${dar.path} is missing`);
        const sha256 = createHash("sha256").update(readFileSync(file)).digest("hex");
        assert.ok(readme.includes(sha256), `the README does not record ${dar.path}'s sha256, ${sha256}`);
      }
    });
  });
}

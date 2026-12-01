import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { EXPERIMENTS } from "./catalog.ts";

test("every experiment in the catalog has its file, a unique id, and declares what allows its downloads", () => {
  const ids = EXPERIMENTS.map((experiment) => experiment.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const experiment of EXPERIMENTS) {
    assert.match(experiment.id, /^E\d+$/);
    assert.ok(existsSync(join(import.meta.dirname, experiment.file)), `${experiment.id}: ${experiment.file} is missing`);
    assert.ok(experiment.file.startsWith(`${experiment.id.toLowerCase()}-`) && experiment.file.endsWith(".qual.ts"), experiment.file);
    for (const download of experiment.downloads) {
      if (download.allowedBy === undefined) continue;
      assert.ok(
        experiment.env.some((entry) => entry.name === download.allowedBy && !entry.required),
        `${experiment.id}: ${download.allowedBy} allows a download, so it is declared in env and not required`,
      );
    }
  }
});

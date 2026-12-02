// Checks on the examples in this folder, without Docker: each one's spec, the files it names, its
// apps against the rules of phase A2's contract, its DAR against the checksum its README records,
// and its UI's copy of the client module against the canonical one in the template.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { linksOf } from "@sandtable/markdown";
import { parseSpec, specProblems, UNIT_ID } from "@sandtable/model";
import { guideLinkProblems, parseGuide } from "../../features/apps/shared/guide.ts";

const EXAMPLES = join(import.meta.dirname, "..");
const ROOT = join(EXAMPLES, "..");
const CLIENT = join(EXAMPLES, "template", "ui", "sandtable.js");
const WALLET_CLIENT = join(EXAMPLES, "template", "ui", "wallet.js");

// A file named by URL, as a spec published on its own names it (phase A4).
interface Download {
  url: string;
  sha256: string;
}

interface App {
  id: string;
  title?: string;
  ui: { dir: string } | { archive: Download };
  on: string[];
  users: string[];
}

interface ExampleSpec {
  name: string;
  stack: string;
  units: { id: string; kind: string }[];
  seed: {
    parties: { alias: string; on: string }[];
    users: { id: string; on: string }[];
    dars: (({ path: string; sha256?: string } | Download) & { on: string[] })[];
  };
  apps?: App[];
  guide?: string | Download;
  [field: string]: unknown;
}

// The examples here keep every file in their folder. A file named by URL is checked by sandtable
// check, which downloads it (published.test.ts).
function localDars(spec: ExampleSpec): { path: string; sha256?: string; on: string[] }[] {
  return spec.seed.dars.flatMap((dar) => ("path" in dar ? [dar] : []));
}

function uiDirOf(app: App): string | null {
  return "dir" in app.ui ? app.ui.dir : null;
}

function guidePathOf(spec: ExampleSpec): string | null {
  return typeof spec.guide === "string" ? spec.guide : null;
}

const examples = readdirSync(EXAMPLES).filter((name) => existsSync(join(EXAMPLES, name, "sandtable.json")));

function specOf(example: string): ExampleSpec {
  return JSON.parse(readFileSync(join(EXAMPLES, example, "sandtable.json"), "utf8")) as ExampleSpec;
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((name) => join(dir, name))
    .filter((path) => statSync(path).isFile());
}

test("the template and hello are here", () => {
  assert.deepEqual(examples.sort(), ["hello", "template"]);
});

for (const example of examples) {
  describe(`examples/${example}`, () => {
    const dir = join(EXAMPLES, example);
    const spec = specOf(example);

    test("the spec is valid, its apps and guide included", () => {
      const result = parseSpec(spec);
      assert.ok(result.ok, JSON.stringify(result.ok ? null : result.problems));
      // The rules across fields too: app units are validators, and every app user is seeded on one.
      assert.deepEqual(specProblems(result.value), []);
      assert.equal(result.value.apps?.length, spec.apps?.length);
      assert.deepEqual(result.value.guide, spec.guide);
    });

    test("names a stack that exists", () => {
      assert.ok(existsSync(join(ROOT, "stacks", `${spec.stack}.json`)), `stacks/${spec.stack}.json`);
    });

    test("every file it names exists, with the sha256 its entry gives", () => {
      for (const dar of localDars(spec)) {
        assert.ok(existsSync(join(dir, dar.path)), dar.path);
        if (dar.sha256 !== undefined)
          assert.equal(
            createHash("sha256")
              .update(readFileSync(join(dir, dar.path)))
              .digest("hex"),
            dar.sha256,
            dar.path,
          );
      }
      const guide = guidePathOf(spec);
      assert.ok(guide !== null && existsSync(join(dir, guide)), `guide ${guide}`);
      for (const app of spec.apps ?? []) {
        const ui = uiDirOf(app);
        assert.ok(ui !== null && existsSync(join(dir, ui, "index.html")), `${ui}/index.html`);
      }
      assert.ok(existsSync(join(dir, "README.md")), "README.md");
    });

    test("its apps follow the contract: ids, units, and seeded users", () => {
      const apps = spec.apps ?? [];
      assert.equal(apps.length, 1);
      const validators = new Set(spec.units.filter((unit) => unit.kind === "validator").map((unit) => unit.id));
      for (const app of apps) {
        assert.match(app.id, UNIT_ID, `app id ${app.id}`);
        assert.ok(app.on.length > 0, "an app reaches at least one validator");
        for (const unit of app.on) assert.ok(validators.has(unit), `${unit} is a validator of the spec`);
        for (const user of app.users) {
          assert.ok(
            spec.seed.users.some((seeded) => seeded.id === user && app.on.includes(seeded.on)),
            `${user} is seeded on one of ${app.on.join(", ")}`,
          );
        }
      }
    });

    test("its UI loads nothing from elsewhere and copies the canonical client module", () => {
      for (const app of spec.apps ?? []) {
        const ui = join(dir, uiDirOf(app) ?? "ui");
        assert.equal(readFileSync(join(ui, "sandtable.js"), "utf8"), readFileSync(CLIENT, "utf8"), "ui/sandtable.js matches examples/template/ui/sandtable.js");
        // The wallet client is optional; an example that has it has the canonical copy.
        if (existsSync(join(ui, "wallet.js")))
          assert.equal(readFileSync(join(ui, "wallet.js"), "utf8"), readFileSync(WALLET_CLIENT, "utf8"), "ui/wallet.js matches examples/template/ui/wallet.js");
        for (const file of filesUnder(ui)) {
          const text = readFileSync(file, "utf8");
          assert.doesNotMatch(text, /(src|href)\s*=\s*["'](https?:)?\/\//, `${file} loads nothing from another origin`);
          assert.doesNotMatch(text, /\bimport\b[^;]*?from\s*["'](?![./])/, `${file} imports only relative files`);
        }
      }
    });

    test("its guide's sandtable: links lead to screens, apps, units, and parties it has", () => {
      const source = readFileSync(join(dir, guidePathOf(spec) ?? "GUIDE.md"), "utf8");
      const problems = guideLinkProblems(source, {
        units: spec.units.map((unit) => unit.id),
        apps: (spec.apps ?? []).map((app) => app.id),
        parties: spec.seed.parties.map((party) => party.alias),
      });
      assert.deepEqual(problems, []);
    });

    test("every step that acts in the app links to the transaction it made and the contracts it changed (phase A3's exit)", () => {
      const guide = parseGuide(readFileSync(join(dir, guidePathOf(spec) ?? "GUIDE.md"), "utf8"));
      const acting = guide.steps.filter((step) => /^\d+\./.test(step.title) && linksOf(step.blocks).some((href) => href.startsWith("sandtable:app/")));
      assert.ok(acting.length >= 2, "the guide has steps that act in the app");
      for (const step of acting) {
        const links = linksOf(step.blocks);
        assert.ok(
          links.some((href) => /^sandtable:\/ledger\/units\/[^/]+\/updates\/latest\?since=step$/.test(href)),
          `${step.title}: the transaction it made, as updates/latest?since=step`,
        );
        assert.ok(
          links.some((href) => /^sandtable:\/ledger\/units\/[^?]+\/contracts\?template=[A-Z][\w.]*:[A-Z]\w*$/.test(href)),
          `${step.title}: the contracts it changed, by template`,
        );
      }
    });

    test("its README records each DAR's sha256", () => {
      const readme = readFileSync(join(dir, "README.md"), "utf8");
      for (const dar of localDars(spec)) {
        const sha256 = createHash("sha256")
          .update(readFileSync(join(dir, dar.path)))
          .digest("hex");
        assert.ok(readme.includes(sha256), `README.md records the sha256 of ${dar.path}, ${sha256}`);
      }
    });

    test("its daml.yaml builds the DAR the spec seeds", () => {
      const yaml = readFileSync(join(dir, "daml", "daml.yaml"), "utf8");
      const name = /^name:\s*(\S+)/m.exec(yaml)?.[1];
      const version = /^version:\s*(\S+)/m.exec(yaml)?.[1];
      assert.ok(name && version, "daml.yaml has a name and a version");
      assert.deepEqual(
        localDars(spec).map((dar) => dar.path),
        [`./daml/${name}-${version}.dar`],
      );
      const app = readFileSync(join(dir, "ui", "app.js"), "utf8");
      assert.match(app, new RegExp(`"#${name}:`), "the UI names templates by this package name");
    });
  });
}

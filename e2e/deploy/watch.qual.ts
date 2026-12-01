// Qualification of watch mode against a running daemon and network (PLAN.md section 18, A4). Not part
// of `npm test`: it needs Docker, a network that is up, and dpm. It checks live what the tests without
// Docker cannot: which error a participant answers a changed package with an unchanged name and
// version with, and that the next patch version is then taken.
//
// Run it on an example opened with Sandtable, such as a copy of examples/hello, whose seed DAR's
// project you name. It turns watch mode on, adds a template to one of the project's .daml files,
// expects every validator to refuse the build as a known version, bumps daml.yaml's version, and
// expects the build of the new version to be taken. Then it turns watch mode off and puts the .daml
// file, daml.yaml, and the DAR back as they were. The packages it uploaded stay on the validators: a
// participant cannot remove them. Use a network you can throw away.
//
//   SANDTABLE_URL=http://127.0.0.1:<port> SANDTABLE_TOKEN=<session token> \
//   SANDTABLE_QUAL_WATCH_DAR=./daml/sandtable-hello-0.1.0.dar \
//   SANDTABLE_QUAL_WATCH_SPEC_DIR=/abs/path/of/the/example \
//   node --test e2e/deploy/watch.qual.ts
//
// It prints `watch:` lines with the codes the nodes answered, for docs/spike-findings.md.

import assert from "node:assert/strict";
import { appendFile, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { pathOf, TOKEN_HEADER, tokenHeaderValue, type RouteDef } from "@sandtable/model";
import { deployRoutes, type WatchBuild, type WatchStatus } from "@sandtable/feature-deploy/shared";

const env = {
  url: process.env.SANDTABLE_URL,
  token: process.env.SANDTABLE_TOKEN,
  dar: process.env.SANDTABLE_QUAL_WATCH_DAR,
  specDir: process.env.SANDTABLE_QUAL_WATCH_SPEC_DIR,
};
const ready = env.url !== undefined && env.token !== undefined && env.dar !== undefined && env.specDir !== undefined;

async function call<Params, Body, Response>(route: RouteDef<Params, Body, Response>, body?: Body): Promise<Response> {
  const response = await fetch(`${env.url}${pathOf(route)}`, {
    method: route.method,
    headers: { [TOKEN_HEADER]: tokenHeaderValue(env.token ?? ""), "Content-Type": "application/json" },
    body: body === undefined ? null : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${route.method} ${route.path}: ${response.status} ${text}`);
  return JSON.parse(text) as Response;
}

// The newest build of the DAR once it has finished and more than `known` builds of it exist, within
// five minutes.
async function nextBuild(known: number): Promise<WatchBuild> {
  const deadline = Date.now() + 5 * 60_000;
  for (;;) {
    const status = await call(deployRoutes.watch);
    const builds = status.builds.filter((build) => build.dar === env.dar);
    const [newest] = builds;
    if (builds.length > known && newest !== undefined && newest.outcome !== null) return newest;
    if (Date.now() > deadline) throw new Error(`no build of ${env.dar} finished within five minutes`);
    await new Promise((done) => setTimeout(done, 2000));
  }
}

describe(
  "watch mode on a live network",
  { skip: ready ? false : "set SANDTABLE_URL, SANDTABLE_TOKEN, SANDTABLE_QUAL_WATCH_DAR, and SANDTABLE_QUAL_WATCH_SPEC_DIR" },
  () => {
    const saved = new Map<string, Buffer>();
    let status: WatchStatus;
    let project: { dir: string; source: string; version: string };

    before(async () => {
      status = await call(deployRoutes.watch);
      const dar = status.dars.find((candidate) => candidate.dar === env.dar);
      assert.ok(dar?.project, `${env.dar} has no Daml project watch mode can find: ${dar?.problem ?? "not a seed DAR"}`);
      assert.ok(dar.project.version, "daml.yaml names no version");
      const dir = resolve(env.specDir ?? "", dar.project.dir);
      project = { dir, source: dar.project.source, version: dar.project.version };
      for (const file of [join(dir, "daml.yaml"), resolve(env.specDir ?? "", env.dar ?? "")]) saved.set(file, await readFile(file));
    });

    after(async () => {
      await call(deployRoutes.watchStop).catch(() => undefined);
      for (const [file, bytes] of saved) await writeFile(file, bytes);
    });

    test("a changed package with an unchanged version is refused as a known version, and the next patch version is taken", async () => {
      assert.ok(status.dpm.found, "dpm is not found");
      await call(deployRoutes.watchStart);
      const known = (await call(deployRoutes.watch)).builds.filter((build) => build.dar === env.dar).length;

      // A new template changes the package and keeps it a valid upgrade.
      const source = join(project.dir, project.source === "." ? "" : project.source);
      const daml = (await readdir(source)).sort().find((name) => name.endsWith(".daml"));
      assert.ok(daml, `no .daml file in ${source}`);
      const file = join(source, daml);
      saved.set(file, await readFile(file));
      await appendFile(file, `\n\ntemplate WatchQualification\n  with\n    owner : Party\n  where\n    signatory owner\n`);

      const refused = await nextBuild(known);
      for (const unit of refused.units)
        console.log(
          `watch: ${unit.unit}: ${unit.outcome}${unit.outcome === "failed" ? ` reason=${unit.reason} code=${unit.code ?? "none"} message=${unit.message}` : ""}`,
        );
      assert.equal(refused.outcome, "upload-failed", refused.summary ?? "");
      assert.ok(
        refused.units.every((unit) => unit.refusal === "same-version"),
        "every validator refused the package as one whose name and version it has",
      );
      assert.equal(refused.bump?.from, project.version);

      const bumped = await call(deployRoutes.watchBump, { dar: env.dar ?? "", from: project.version });
      assert.equal(bumped.rebuilds, true);
      const taken = await nextBuild(known + 1);
      console.log(`watch: after the bump to ${bumped.to}: ${taken.outcome}: ${taken.summary ?? ""}`);
      assert.equal(taken.outcome, "uploaded", taken.summary ?? "");
      assert.equal(taken.mainPackage?.version, bumped.to);
    });
  },
);

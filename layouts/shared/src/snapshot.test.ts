// Snapshots of what the shared layout generates.
//
// 1. An SV and three validators, compared byte for byte with the files in testdata/sv-three-validators.
//    After an intended change, rewrite them with:
//      SANDTABLE_UPDATE_SNAPSHOTS=1 node --test layouts/shared/src/snapshot.test.ts
// 2. The spike's E12 network with ten validators, compared in substance with what the spike generated
//    for that network while it ran (testdata/e12-reference, secrets and machine paths redacted, and
//    names given Sandtable's prefixes: the spike ran as wb-e12, before the project was renamed).
//
// Snapshot files end in .snap so that Prettier leaves them as generated.

import assert from "node:assert/strict";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import type { RenderedLayout } from "@sandtable/model";
import { loadStack, render, specOf } from "./fakes.ts";

const testdata = join(import.meta.dirname, "testdata");
const updating = process.env.SANDTABLE_UPDATE_SNAPSHOTS === "1";
const stack = await loadStack();

async function filesUnder(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => relative(directory, join(entry.parentPath, entry.name)));
}

async function matchSnapshot(name: string, rendered: RenderedLayout): Promise<void> {
  const directory = join(testdata, name);
  if (updating) {
    await rm(directory, { recursive: true, force: true });
    for (const file of rendered.files) {
      await mkdir(dirname(join(directory, file.path)), { recursive: true });
      await writeFile(join(directory, `${file.path}.snap`), file.content);
    }
  }
  const expected = (await filesUnder(directory)).map((path) => path.replace(/\.snap$/, "")).sort();
  assert.deepEqual(rendered.files.map((file) => file.path).sort(), expected);
  for (const file of rendered.files) assert.equal(file.content, await readFile(join(directory, `${file.path}.snap`), "utf8"), file.path);
}

test("an SV and three validators render as committed", async () => {
  const spec = specOf({
    name: "demo",
    stack: stack.id,
    runtime: { portBase: 21000 },
    units: [
      { id: "global", kind: "sv" },
      { id: "bank-a", kind: "validator" },
      { id: "bank-b", kind: "validator" },
      { id: "issuer", kind: "validator" },
    ],
  });
  const rendered = render(spec, stack, { "bank-a": "secret-bank-a", "bank-b": "secret-bank-b", issuer: "secret-issuer" });
  assert.deepEqual(rendered.problems, []);
  await matchSnapshot("sv-three-validators", rendered);
});

// ---------------------------------------------------------------------------------------------
// The E12 network

// What the overlay says about each service, read line by line. The overlay is generated in one
// fixed shape, so this reads only that shape: it is not a YAML parser.
interface ServiceFacts {
  scalars: Record<string, string>;
  lists: Record<string, string[]>;
  maps: Record<string, Record<string, string>>;
}

function value(text: string): string {
  return text.startsWith('"') ? (JSON.parse(text) as string) : text;
}

function overlayFacts(overlay: string): Record<string, ServiceFacts> {
  const services: Record<string, ServiceFacts> = {};
  let service: ServiceFacts | undefined;
  let key = "";
  for (const line of overlay.split("\n")) {
    const serviceLine = /^ {2}([a-z-]+):$/.exec(line);
    const keyLine = /^ {4}([a-z_]+):(?: (.*))?$/.exec(line);
    const itemLine = /^ {6}- (.*)$/.exec(line);
    const entryLine = /^ {6}([A-Za-z0-9_.]+): (.*)$/.exec(line);
    if (serviceLine?.[1] !== undefined) {
      service = { scalars: {}, lists: {}, maps: {} };
      services[serviceLine[1]] = service;
    } else if (service !== undefined && keyLine?.[1] !== undefined) {
      key = keyLine[1];
      const rest = keyLine[2];
      if (rest === undefined) continue;
      if (rest === "!override []") service.lists[key] = [];
      else if (rest !== "!override") service.scalars[key] = value(rest);
    } else if (service !== undefined && itemLine?.[1] !== undefined) {
      (service.lists[key] ??= []).push(value(itemLine[1]));
    } else if (service !== undefined && entryLine?.[1] !== undefined && entryLine[2] !== undefined) {
      (service.maps[key] ??= {})[entryLine[1]] = value(entryLine[2]);
    }
  }
  return services;
}

// The pool lines the spike kept inside each participant block, as one line per setting with the
// participant's path, which is how the units now pass them.
function poolLinesOf(cantonConf: string): { blocks: string; lines: string[] } {
  const lines: string[] = [];
  let participant = "";
  const kept = cantonConf
    .split("\n")
    .filter((line) => {
      const start = /^canton\.participants\.([a-z0-9-]+) = /.exec(line);
      if (start?.[1] !== undefined) participant = start[1];
      const pool = /^ {2}(storage\.parameters\.max-connections|parameters\.ledger-api-server\.indexer\.ingestion-parallelism) = (\d+)$/.exec(line);
      if (pool === null) return true;
      lines.push(`canton.participants.${participant}.${pool[1]} = ${pool[2]}`);
      return false;
    })
    .join("\n");
  return { blocks: kept, lines };
}

test("the spike's E12 network renders the same in substance", async () => {
  const reference = join(testdata, "e12-reference");
  const referenceHash = "2da0a66d8775";
  const validators = ["bank-a", "bank-b", "issuer", "c1", "c2", "c3", "c4", "c5", "c6", "c7"];
  const spec = specOf({
    name: "e12",
    stack: stack.id,
    runtime: { portBase: 21000 },
    units: [{ id: "global", kind: "sv" }, ...validators.map((id) => ({ id, kind: "validator" as const }))],
  });
  const rendered = render(spec, stack, Object.fromEntries(validators.map((id) => [id, "<secret>"])), "/sandtable/e12");
  assert.deepEqual(rendered.problems, []);
  const mine = (path: string): string => rendered.files.find((file) => file.path === path)?.content ?? "";
  const theirs = (path: string): Promise<string> => readFile(join(reference, `${path}.snap`), "utf8");
  const hash = rendered.configHash;

  // Node configuration. The Splice blocks and both auth files are the same byte for byte. The
  // participant blocks are the same once the two pool lines the spike kept in them are taken out.
  for (const file of ["canton/app-auth.conf", "splice/app.conf", "splice/app-auth.conf"]) {
    assert.equal(mine(`config/${hash}/${file}`), await theirs(`config/${referenceHash}/${file}`), file);
  }
  const spikeCanton = poolLinesOf(await theirs(`config/${referenceHash}/canton/app.conf`));
  assert.equal(mine(`config/${hash}/canton/app.conf`), spikeCanton.blocks);
  assert.equal(spikeCanton.lines.length, 20);

  // The overlay.
  const ours = overlayFacts(mine("overlay.yaml"));
  const spike = overlayFacts(await theirs("overlay.yaml"));
  assert.deepEqual(Object.keys(ours).sort(), Object.keys(spike).sort());
  // The reading found what the spike's overlay holds, so the comparisons below compare something.
  assert.equal(spike.canton?.lists.ports?.length, 6 + 3 * 10);
  assert.equal(spike.splice?.lists.ports?.length, 3 + 10);
  assert.equal(Object.keys(spike.splice?.maps.environment ?? {}).length, 1 + 10);
  assert.equal(spike.canton?.scalars.mem_limit, "3826m");
  for (const [name, facts] of Object.entries(spike)) {
    const own = ours[name];
    assert.ok(own, name);
    assert.equal(own.scalars.container_name, facts.scalars.container_name, `${name} container name`);
    assert.equal(own.scalars.mem_limit, facts.scalars.mem_limit, `${name} memory limit`);
    assert.deepEqual(own.lists.ports, facts.lists.ports, `${name} ports`);
    assert.deepEqual(
      own.lists.volumes,
      facts.lists.volumes?.map((mount) => mount.replace(referenceHash, hash)),
      `${name} mounts`,
    );
    // Intended: every service gets restart "no"; the spike set it only where upstream sets another.
    assert.equal(own.scalars.restart, "no", `${name} restart`);
    if (facts.scalars.restart !== undefined) assert.equal(facts.scalars.restart, "no");
    // Intended: one more label, the network's directory. The configuration label carries the new hash.
    for (const [label, text] of Object.entries(facts.maps.labels ?? {})) {
      assert.equal(own.maps.labels?.[label], label === "sandtable.config" ? hash : text, `${name} label ${label}`);
    }
    assert.equal(own.maps.labels?.["sandtable.dir"], "/sandtable/e12");
  }

  // Variables. The heaps and the secrets' names are the same. The extra configuration carries the
  // SV's pools, as in the spike, and every participant's pools, which the spike kept in the blocks.
  for (const host of ["canton", "splice"]) {
    assert.equal(ours[host]?.maps.environment?._JAVA_OPTIONS, spike[host]?.maps.environment?._JAVA_OPTIONS, `${host} heap`);
  }
  const names = (facts: ServiceFacts | undefined): string[] => Object.keys(facts?.maps.environment ?? {}).sort();
  assert.deepEqual(names(ours.splice), names(spike.splice));
  const extraLines = (facts: ServiceFacts | undefined): string[] =>
    Object.entries(facts?.maps.environment ?? {})
      .filter(([variable]) => variable.startsWith("ADDITIONAL_CONFIG_"))
      .flatMap(([, text]) => text.split("\n"))
      .sort();
  assert.deepEqual(extraLines(ours.canton), [...extraLines(spike.canton), ...spikeCanton.lines].sort());
});

// The types routes against the two committed DARs of the stack's images, in the DAR store and in
// the spec, with the committed Daml-LF protos.

import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { darFixture, LIFECYCLE_DAR, protoFixtureDir, TRANSFER_INSTRUCTION_DAR } from "@sandtable/dar/testing";
import { RouteError } from "@sandtable/model";
import type { DamlTypesResponse } from "../shared/dar-types.ts";
import type { StoredDar } from "../shared/types.ts";
import { createMemoryDarStore, sha256Of } from "./dar-store.ts";
import { createDarTypes, defaultProtoDir, type DarTypesOptions } from "./dar-types.ts";
import { harness, memoryDeps, specOf, temporaryDir } from "./testing.ts";

const LIFECYCLE_ID = "cef96fac957362f1fc097120bd13686cac7f84fbc8053afa994a1f9214d9570c";
const TRANSFER_ID = "55ba4deb0ad4662c4168b39859738a0e91388d252286480c7331b3f71a517281";

function record(sha256: string, fileName: string): StoredDar {
  return {
    sha256,
    size: 1,
    fileName,
    source: { kind: "upload" },
    storedPath: `./.sandtable/demo/dars/${sha256}.dar`,
    specPath: `./.sandtable/demo/dars/${sha256}.dar`,
    firstUploadedAt: "2026-11-30T12:00:00.000Z",
    lastUploadedAt: "2026-11-30T12:00:00.000Z",
    uploadedTo: ["bank-a"],
    mainPackage: null,
    packages: [],
  };
}

async function setup(options: DarTypesOptions = {}) {
  const store = createMemoryDarStore("/project/.sandtable/demo/dars");
  const shas: Record<string, string> = {};
  for (const fileName of [LIFECYCLE_DAR, TRANSFER_INSTRUCTION_DAR]) {
    const bytes = await darFixture(fileName);
    const { sha256 } = await store.put(bytes);
    await store.save(record(sha256, fileName));
    shas[fileName] = sha256;
  }
  const deps = memoryDeps("/project", store);
  const dir = await protoFixtureDir();
  let reads = 0;
  const types = createDarTypes(deps, {
    protoDir: async () => dir,
    readStored: async (_store, sha256) => {
      reads++;
      const bytes = store.bytes.get(sha256);
      if (bytes === undefined) throw new Error("ENOENT");
      return bytes;
    },
    ...options,
  });
  return { h: harness(), store, shas, types, reads: () => reads };
}

function read(response: DamlTypesResponse): Extract<DamlTypesResponse, { status: "read" }> {
  assert.equal(response.status, "read", response.status === "unknown" ? response.reason : "");
  assert.ok(response.status === "read");
  return response;
}

test("a stored DAR's main package: templates with fields and choices, and the data types they reach", async () => {
  const { h, shas, types } = await setup();
  const answer = read(await types.darTypes(shas[LIFECYCLE_DAR] ?? "", h.ctx));
  assert.deepEqual(answer.source, { sha256: shas[LIFECYCLE_DAR], fileName: LIFECYCLE_DAR, origin: "store" });
  assert.deepEqual(answer.outcome, { status: "full", reasons: [] });
  assert.equal(answer.package.packageId, LIFECYCLE_ID);
  assert.deepEqual(
    answer.templates.map((template) => [template.templateId, template.choices.length]),
    [
      ["#splice-validator-lifecycle:Splice.ValidatorOnboarding:UsedSecret", 1],
      ["#splice-validator-lifecycle:Splice.ValidatorOnboarding:ValidatorOnboarding", 3],
    ],
  );
  assert.ok(Object.keys(answer.dataTypes).includes(`${LIFECYCLE_ID}:Splice.ValidatorOnboarding:ValidatorOnboarding_Match`));
});

test("a package is found in whichever DAR holds it, dependencies included, and each DAR is read once", async () => {
  const { h, types, reads } = await setup();
  const transfer = read(await types.packageTypes(TRANSFER_ID, h.ctx));
  assert.equal(transfer.source.fileName, TRANSFER_INSTRUCTION_DAR);
  assert.deepEqual(
    transfer.interfaces.map((iface) => iface.interfaceId),
    [
      "#splice-api-token-transfer-instruction-v1:Splice.Api.Token.TransferInstructionV1:TransferFactory",
      "#splice-api-token-transfer-instruction-v1:Splice.Api.Token.TransferInstructionV1:TransferInstruction",
    ],
  );
  // splice-api-token-holding-v1 is a dependency inside the transfer-instruction DAR.
  const holding = read(await types.packageTypes("718a0f77e505a8de22f188bd4c87fe74101274e9d4cb1bfac7d09aec7158d35b", h.ctx));
  assert.equal(holding.package.name, "splice-api-token-holding-v1");
  assert.deepEqual(
    holding.interfaces.map((iface) => iface.name),
    ["Holding"],
  );
  assert.equal(reads(), 2, "the two DARs were read once each, then kept");
});

test("a package no DAR holds is not found; a DAR Sandtable does not have is not found", async () => {
  const { h, types } = await setup();
  await assert.rejects(types.packageTypes("f".repeat(64), h.ctx), (error: unknown) => error instanceof RouteError && error.code === "not-found");
  await assert.rejects(types.darTypes("0".repeat(64), h.ctx), (error: unknown) => error instanceof RouteError && error.code === "not-found");
});

test("missing protos, or a stored file that cannot be read, answer unknown with the reason", async () => {
  const noProtos = await setup({ protoDir: async () => "/nonexistent/protos" });
  const answer = await noProtos.types.packageTypes(LIFECYCLE_ID, noProtos.h.ctx);
  assert.equal(answer.status, "unknown");
  assert.match(answer.status === "unknown" ? answer.reason : "", /Daml-LF protos could not be loaded from \/nonexistent\/protos.*Admin API/);

  const { h, store, shas, types } = await setup();
  store.bytes.delete(shas[LIFECYCLE_DAR] ?? "");
  const missing = await types.darTypes(shas[LIFECYCLE_DAR] ?? "", h.ctx);
  assert.deepEqual(missing, {
    status: "unknown",
    source: { sha256: shas[LIFECYCLE_DAR], fileName: LIFECYCLE_DAR, origin: "store" },
    reason: `${LIFECYCLE_DAR} cannot be read: ENOENT`,
  });
  // The package may be in the DAR that could not be read, so it is unknown rather than absent.
  const unsure = await types.packageTypes("f".repeat(64), h.ctx);
  assert.equal(unsure.status, "unknown");
  // A package in a readable DAR is still found.
  assert.equal((await types.packageTypes(TRANSFER_ID, h.ctx)).status, "read");
});

test("a DAR the spec names is read from its path, and the proto cache defaults to the one next to the state folder", async (t) => {
  const { dir, remove } = await temporaryDir();
  t.after(remove);
  const bytes = await darFixture(LIFECYCLE_DAR);
  await writeFile(join(dir, "app.dar"), bytes);
  const h = harness({ spec: specOf({ seed: { parties: [], users: [], dars: [{ path: "./app.dar", on: ["bank-a"] }] } }) });
  const protos = await protoFixtureDir();
  const types = createDarTypes(memoryDeps(dir, createMemoryDarStore()), { protoDir: async () => protos });
  const answer = read(await types.packageTypes(LIFECYCLE_ID, h.ctx));
  assert.deepEqual(answer.source, { sha256: sha256Of(bytes), fileName: "./app.dar", origin: "spec" });

  assert.equal(await defaultProtoDir(h.ctx, { specDir: "/p", stateDir: "/p/.sandtable/demo" }), `/p/.sandtable/cache/protos/${h.spec.stack}`);
});

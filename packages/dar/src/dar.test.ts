// The reader against two real DARs from the stack's images, committed unmodified under
// fixtures/<stack>/dars, and against archives built by hand for the cases real DARs do not show.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import type { DamlPackage, DamlType, DarContents } from "@sandtable/model";
import { createDarReader, DarError, type DarReader } from "./dar.ts";
import { classifyDar, darOutcome } from "./outcome.ts";
import { darFixture, LIFECYCLE_DAR, protoFixtureDir, TRANSFER_INSTRUCTION_DAR } from "./testing/fixtures.ts";
import { concat, makeZip, pb } from "./testing/wire.ts";
import { ZipArchive } from "./zip.ts";

let reader: DarReader | undefined;
async function darReader(): Promise<DarReader> {
  reader ??= await createDarReader(await protoFixtureDir());
  return reader;
}

function mainPackage(contents: DarContents): DamlPackage {
  const [main] = contents.archives;
  assert.equal(main?.status, "decoded");
  assert.ok(main?.status === "decoded");
  assert.equal(main.package.packageId, contents.mainPackageId);
  return main.package;
}

const con = (packageId: string, module: string, name: string): DamlType => ({ kind: "con", name: { packageId, module, name }, args: [] });

test("splice-validator-lifecycle: manifest, every archive, templates with fields, signatories, and choices", async () => {
  const contents = (await darReader()).read(await darFixture(LIFECYCLE_DAR));
  assert.equal(contents.name, "splice-validator-lifecycle-0.1.0");
  assert.match(contents.sdkVersion ?? "", /^\d+\.\d+\.\d+/, "Sdk-Version, from the manifest");
  // The package id is in the archive's file name, and is checked against the payload's hash.
  assert.equal(contents.mainPackageId, "cef96fac957362f1fc097120bd13686cac7f84fbc8053afa994a1f9214d9570c");
  assert.deepEqual(contents.problems, []);
  assert.equal(contents.archives.length, 30);
  assert.ok(
    contents.archives.every(
      (archive) => archive.status === "decoded" && archive.package.problems.length === 0 && archive.dalf.endsWith(`${archive.package.packageId}.dalf`),
    ),
  );
  assert.deepEqual(classifyDar(contents), { status: "full", reasons: [] });

  const pkg = mainPackage(contents);
  assert.equal(pkg.name, "splice-validator-lifecycle");
  assert.equal(pkg.version, "0.1.0");
  assert.equal(pkg.lfVersion, "2.1");
  assert.deepEqual(
    pkg.modules.map((mod) => mod.name),
    ["Splice.ValidatorOnboarding"],
  );
  const [mod] = pkg.modules;
  const onboarding = mod?.templates.find((template) => template.name === "ValidatorOnboarding");
  assert.deepEqual(onboarding?.fields, [
    { name: "sv", type: { kind: "party" } },
    { name: "candidateSecret", type: { kind: "text" } },
    { name: "expiresAt", type: { kind: "timestamp" } },
  ]);
  // `signatory sv`, no observers, no key.
  assert.deepEqual(onboarding?.signatories, { readable: true, fields: ["sv"] });
  assert.deepEqual(onboarding?.observers, { readable: true, fields: [] });
  assert.equal(onboarding?.key, null);
  const id = pkg.packageId;
  assert.deepEqual(
    onboarding?.choices.map((choice) => ({ ...choice })),
    [
      {
        name: "Archive",
        consuming: true,
        argument: con("9e70a8b3510d617f8a136213f33d6a903a10ca0eeec76bb06ba55d1ed9680f69", "DA.Internal.Template", "Archive"),
        result: { kind: "unit" },
      },
      {
        name: "ValidatorOnboarding_Match",
        consuming: true,
        argument: con(id, "Splice.ValidatorOnboarding", "ValidatorOnboarding_Match"),
        result: con(id, "Splice.ValidatorOnboarding", "ValidatorOnboarding_MatchResult"),
      },
      {
        name: "ValidatorOnboarding_Expire",
        consuming: true,
        argument: con(id, "Splice.ValidatorOnboarding", "ValidatorOnboarding_Expire"),
        result: con(id, "Splice.ValidatorOnboarding", "ValidatorOnboarding_ExpireResult"),
      },
    ],
  );
  const match = mod?.dataTypes.find((type) => type.name === "ValidatorOnboarding_Match");
  assert.deepEqual(match, {
    kind: "record",
    name: "ValidatorOnboarding_Match",
    params: [],
    fields: [
      { name: "providedSecret", type: { kind: "text" } },
      { name: "validator", type: { kind: "party" } },
    ],
  });
  // `data ValidatorOnboarding_ExpireResult = ValidatorOnboarding_ExpireResult` compiles to an enum.
  assert.deepEqual(
    mod?.dataTypes.find((type) => type.name === "ValidatorOnboarding_ExpireResult"),
    { kind: "enum", name: "ValidatorOnboarding_ExpireResult", constructors: ["ValidatorOnboarding_ExpireResult"] },
  );
  const result = mod?.dataTypes.find((type) => type.name === "ValidatorOnboarding_MatchResult");
  assert.deepEqual(result?.kind === "record" ? result.fields : null, [
    { name: "usedSecret", type: { kind: "contractId", of: con(id, "Splice.ValidatorOnboarding", "UsedSecret") } },
  ]);
});

test("splice-api-token-transfer-instruction: interfaces, nonconsuming choices, variants, maps, decimals, and dependencies", async () => {
  const contents = (await darReader()).read(await darFixture(TRANSFER_INSTRUCTION_DAR));
  assert.deepEqual(classifyDar(contents), { status: "full", reasons: [] });
  const pkg = mainPackage(contents);
  assert.equal(pkg.name, "splice-api-token-transfer-instruction-v1");
  const [mod] = pkg.modules;
  assert.equal(mod?.templates.length, 0);
  const factory = mod?.interfaces.find((iface) => iface.name === "TransferFactory");
  assert.deepEqual(factory?.view, con(pkg.packageId, "Splice.Api.Token.TransferInstructionV1", "TransferFactoryView"));
  assert.deepEqual(
    factory?.choices.map((choice) => [choice.name, choice.consuming]),
    [
      ["Archive", true],
      ["TransferFactory_Transfer", false],
      ["TransferFactory_PublicFetch", false],
    ],
  );
  const types = new Map(mod?.dataTypes.map((type) => [type.name, type]));
  const transfer = types.get("Transfer");
  const fieldTypes = transfer?.kind === "record" ? Object.fromEntries(transfer.fields.map((field) => [field.name, field.type])) : {};
  assert.deepEqual(fieldTypes["amount"], { kind: "numeric", scale: { kind: "nat", value: 10 } }, "Decimal is Numeric 10");
  assert.deepEqual(fieldTypes["requestedAt"], { kind: "timestamp" });
  const holdingPackage = contents.archives.find((archive) => archive.status === "decoded" && archive.package.name === "splice-api-token-holding-v1");
  assert.ok(holdingPackage?.status === "decoded");
  assert.deepEqual(fieldTypes["inputHoldingCids"], {
    kind: "list",
    of: { kind: "contractId", of: con(holdingPackage.package.packageId, "Splice.Api.Token.HoldingV1", "Holding") },
  });

  // A variant whose constructor has fields takes a record named "<Variant>.<Constructor>".
  const status = types.get("TransferInstructionStatus");
  assert.deepEqual(status, {
    kind: "variant",
    name: "TransferInstructionStatus",
    params: [],
    constructors: [
      { name: "TransferPendingReceiverAcceptance", type: { kind: "unit" } },
      {
        name: "TransferPendingInternalWorkflow",
        type: con(pkg.packageId, "Splice.Api.Token.TransferInstructionV1", "TransferInstructionStatus.TransferPendingInternalWorkflow"),
      },
    ],
  });
  const workflow = types.get("TransferInstructionStatus.TransferPendingInternalWorkflow");
  assert.deepEqual(workflow?.kind === "record" ? workflow.fields : null, [
    { name: "pendingActions", type: { kind: "genMap", key: { kind: "party" }, value: { kind: "text" } } },
  ]);

  // Metadata, from a dependency, is a record over a TextMap.
  const metadataPackage = contents.archives.find((archive) => archive.status === "decoded" && archive.package.name === "splice-api-token-metadata-v1");
  const metadata =
    metadataPackage?.status === "decoded" ? metadataPackage.package.modules.flatMap((m) => m.dataTypes).find((type) => type.name === "Metadata") : undefined;
  assert.deepEqual(metadata?.kind === "record" ? metadata.fields : null, [{ name: "values", type: { kind: "textMap", of: { kind: "text" } } }]);
});

test("archives that are damaged, mislabeled, or Daml-LF 1 are reported, and the rest of the DAR is still read", async () => {
  const dar = await darReader();
  const original = await darFixture(LIFECYCLE_DAR);
  const zip = new ZipArchive(original);
  const entries = zip.entries.filter((entry) => entry.name.endsWith(".dalf") || entry.name === "META-INF/MANIFEST.MF");
  const mainName = entries.find((entry) => entry.name.endsWith("cef96fac957362f1fc097120bd13686cac7f84fbc8053afa994a1f9214d9570c.dalf"))?.name ?? "";
  const lf1Payload = concat(pb.string(3, "17"), pb.bytes(2, [1, 2, 3]));
  const lf1Hash = createHash("sha256").update(lf1Payload).digest("hex");
  const replaced = new Map<string, Uint8Array>([
    // The daml-prim archive with its hash changed: the payload no longer matches it.
    [entries.find((entry) => /\/daml-prim-[0-9a-f]{64}\.dalf$/.test(entry.name))?.name ?? "", concat(pb.bytes(3, [1]), pb.string(4, "0".repeat(64)))],
    // GHC.Tuple as a Daml-LF 1 archive.
    [entries.find((entry) => entry.name.includes("GHC-Tuple"))?.name ?? "", concat(pb.bytes(3, lf1Payload), pb.string(4, lf1Hash))],
    // GHC.Types as bytes that are not an archive at all.
    [entries.find((entry) => entry.name.includes("GHC-Types"))?.name ?? "", new Uint8Array([0xff, 0xff, 0xff])],
  ]);
  const rebuilt = makeZip(entries.map((entry) => ({ name: entry.name, data: replaced.get(entry.name) ?? zip.read(entry.name) })));
  const contents = dar.read(rebuilt);
  const byName = new Map(contents.archives.map((archive) => [archive.dalf.split("/").pop() ?? "", archive]));
  const failed = [...byName.values()].filter((archive) => archive.status !== "decoded");
  assert.equal(failed.length, 3);
  assert.match(JSON.stringify(failed), /SHA-256 is .* not the archive's hash 0{64}/);
  const lf1 = failed.find((archive) => archive.status === "unsupported");
  assert.deepEqual(lf1 && { ...lf1, dalf: "" }, {
    status: "unsupported",
    dalf: "",
    packageId: lf1Hash,
    lfVersion: "1.17",
    reason: "a Daml-LF 1 package, which this reader does not decode: it reads Daml-LF 2 only",
  });
  assert.match(JSON.stringify(failed), /not a Daml-LF archive/);
  assert.equal(contents.archives[0]?.dalf, mainName);
  const outcome = classifyDar(contents);
  assert.equal(outcome.status, "partial", "the main package decoded");
  assert.ok(outcome.reasons.includes("archive not decoded: Daml-LF 1.17"));
});

test("a DAR without a manifest reads every .dalf; a manifest naming a missing file is a problem; a non-zip is refused", async () => {
  const dar = await darReader();
  const zip = new ZipArchive(await darFixture(LIFECYCLE_DAR));
  const dalfs = zip.entries.filter((entry) => entry.name.endsWith(".dalf"));
  const withoutManifest = dar.read(makeZip(dalfs.map((entry) => ({ name: entry.name, data: zip.read(entry.name) }))));
  assert.equal(withoutManifest.mainPackageId, null);
  assert.equal(withoutManifest.archives.length, 30);
  assert.match(withoutManifest.problems[0] ?? "", /no META-INF\/MANIFEST.MF/);
  assert.equal(classifyDar(withoutManifest).status, "partial");

  const manifest = "Manifest-Version: 1.0\nName: broken\nMain-Dalf: main.dalf\nDalfs: main.dalf\nFormat: daml-lf\n";
  const missing = dar.read(makeZip([{ name: "META-INF/MANIFEST.MF", data: new TextEncoder().encode(manifest) }]));
  assert.deepEqual(missing.problems, ["the manifest names main.dalf, which the DAR does not hold"]);
  assert.equal(classifyDar(missing).status, "none");

  assert.throws(() => dar.read(new TextEncoder().encode("not a zip")), DarError);
  const outcome = darOutcome(() => dar.read(new TextEncoder().encode("not a zip")));
  assert.equal(outcome.status, "none");
  assert.equal(outcome.contents, null);
});

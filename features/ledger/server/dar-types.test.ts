// Template types from the DARs the spec's seed names, against the hello example's DAR and the
// committed Daml-LF protos, and the decoding of contracts with them.

import assert from "node:assert/strict";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { protoFixtureDir } from "@sandtable/dar/testing";
import type { NetworkSpec, ServerContext } from "@sandtable/model";
import { decodeArguments, decodeChoiceValue, type TemplateTypesResponse } from "../shared/index.ts";
import { createTemplateTypes } from "./dar-types.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
const HELLO_DAR = join(REPO, "examples", "hello", "daml", "sandtable-hello-0.1.0.dar");
const HELLO = "07279af7560762b2492f00b12595decf093b00df9975da134d51a316047647d5";

function contextFor(specDir: string, dars: string[], specError: Error | null = null): ServerContext {
  const unused = (): Promise<never> => Promise.reject(new Error("not used"));
  const spec = { stack: "test-stack", seed: { parties: [], users: [], dars: dars.map((path) => ({ path, on: ["bank-a"] })) } } as unknown as NetworkSpec;
  return {
    paths: { specDir, stateDir: join(specDir, ".sandtable", "demo") },
    network: {
      snapshot: unused,
      subscribe: () => () => undefined,
      lock: unused,
      spec: async () => {
        if (specError) throw specError;
        return spec;
      },
      state: unused,
      env: unused,
      token: unused,
      change: unused,
    },
    nodes: {} as ServerContext["nodes"],
    collectors: { status: () => [], headers: () => [] },
    events: { publish: () => {} },
    log: () => {},
  };
}

async function project(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "st-ledger-types-"));
  await cp(HELLO_DAR, join(dir, "hello.dar"));
  return dir;
}

test("a template's fields, parties, and choices from the spec's DAR", async () => {
  const dir = await project();
  try {
    const protos = await protoFixtureDir();
    const reader = createTemplateTypes({ protoDir: async () => protos });
    const ctx = contextFor(dir, ["./hello.dar"]);
    const offer = await reader.types(ctx, `${HELLO}:Hello:TransferOffer`);
    assert.equal(offer.status, "read");
    if (offer.status !== "read") return;
    assert.equal(offer.package.name, "sandtable-hello");
    assert.equal(offer.source, "./hello.dar");
    assert.deepEqual(
      offer.fields?.map((field) => [field.name, field.type.kind]),
      [
        ["token", "con"],
        ["newOwner", "party"],
      ],
    );
    assert.deepEqual(offer.signatories, { readable: true, fields: ["token"] });
    assert.deepEqual(offer.choices.map((choice) => choice.name).sort(), ["Accept", "Archive", "Decline", "Withdraw"]);
    // The nested Token record is in the closure, so the offer's token field decodes.
    assert.ok(Object.keys(offer.dataTypes).includes(`${HELLO}:Hello:Token`));

    // By package name, as a person writes it: the same package.
    const byName = await reader.types(ctx, "#sandtable-hello:Hello:Token");
    assert.equal(byName.status, "read");

    // Decoding a contract and a choice with them: parties are parties, the nested record has its
    // fields in order, and a choice's result is a contract id of its template.
    const isParty = () => false;
    const decoded = decodeArguments({ newOwner: "bob::1220b", token: { issuer: "issuer::1220a", owner: "alice::1220a", description: "hi" } }, offer, isParty);
    assert.equal(decoded.typed, true);
    assert.deepEqual(decoded.value, {
      kind: "record",
      type: "Hello:TransferOffer",
      fields: [
        {
          name: "token",
          value: {
            kind: "record",
            type: "Hello:Token",
            fields: [
              { name: "issuer", value: { kind: "party", id: "issuer::1220a" } },
              { name: "owner", value: { kind: "party", id: "alice::1220a" } },
              { name: "description", value: { kind: "text", text: "hi" } },
            ],
          },
        },
        { name: "newOwner", value: { kind: "party", id: "bob::1220b" } },
      ],
    });
    const result = decodeChoiceValue("00abc", offer, "Accept", "result", isParty);
    assert.deepEqual(result.value, { kind: "contract", id: "00abc", templateId: `${HELLO}:Hello:Token` });
    const argument = decodeChoiceValue({}, offer, "Accept", "argument", isParty);
    assert.deepEqual(argument.value, { kind: "record", type: "Hello:Accept", fields: [] });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("no DAR, an unreadable DAR, and missing protos: no-dar or unknown, with the reason", async () => {
  const dir = await project();
  try {
    const protos = await protoFixtureDir();
    const reader = createTemplateTypes({ protoDir: async () => protos });
    const other = "55ba4deb0ad4662c4168b39859738a0e91388d252286480c7331b3f71a517281:Main:Thing";
    const none: TemplateTypesResponse = await reader.types(contextFor(dir, ["./hello.dar"]), other);
    assert.equal(none.status, "no-dar");
    assert.match(none.status === "no-dar" ? none.reason : "", /DARs uploaded outside the spec are not read here/);

    assert.equal((await reader.types(contextFor(dir, []), other)).status, "no-dar");
    assert.equal((await reader.types(contextFor(dir, ["./hello.dar"]), `${HELLO}:Hello:Nothing`)).status, "no-dar");
    assert.equal((await reader.types(contextFor(dir, ["./hello.dar"]), "not-a-template")).status, "no-dar");

    // A DAR that cannot be read: absence of the package is not established.
    await writeFile(join(dir, "broken.dar"), "not a zip");
    const broken = await reader.types(contextFor(dir, ["./broken.dar", "./missing.dar"]), other);
    assert.equal(broken.status, "unknown");
    assert.match(broken.status === "unknown" ? broken.reason : "", /could not be read/);
    // ...but a package another DAR holds is still found.
    assert.equal((await reader.types(contextFor(dir, ["./broken.dar", "./hello.dar"]), `${HELLO}:Hello:Token`)).status, "read");

    const noSpec = await reader.types(contextFor(dir, ["./hello.dar"], new Error("spec unreadable")), `${HELLO}:Hello:Token`);
    assert.equal(noSpec.status, "unknown");

    const noProtos = createTemplateTypes({ protoDir: async () => join(dir, "no-protos") });
    const missing = await noProtos.types(contextFor(dir, ["./hello.dar"]), `${HELLO}:Hello:Token`);
    assert.equal(missing.status, "unknown");
    assert.match(missing.status === "unknown" ? missing.reason : "", /Daml-LF protos could not be loaded/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

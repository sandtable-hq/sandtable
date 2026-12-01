import assert from "node:assert/strict";
import { test } from "node:test";
import { aliasesFromEnv, aliasOf, isPartyId, partySegment, resolvePartyRef } from "./parties.ts";
import { needsPackageNames, parseTemplateRef, resolveTemplateRef, sameTemplateName, splitTemplateId, templateMatches, typeKey } from "./templates.ts";

const HELLO_V1 = "07279af7560762b2492f00b12595decf093b00df9975da134d51a316047647d5";
const HELLO_V2 = "aaaa000000000000000000000000000000000000000000000000000000000000";

test("template references: Module:Template, #package:Module:Template, or a full id", () => {
  assert.deepEqual(parseTemplateRef(" Hello:Token "), { text: "Hello:Token", package: { kind: "any" }, module: "Hello", entity: "Token" });
  assert.deepEqual(parseTemplateRef("#sandtable-hello:Hello:Token"), {
    text: "#sandtable-hello:Hello:Token",
    package: { kind: "name", name: "sandtable-hello" },
    module: "Hello",
    entity: "Token",
  });
  assert.deepEqual(parseTemplateRef(`${HELLO_V1}:Trade.Dvp:Trade`)?.package, { kind: "id", id: HELLO_V1 });
  for (const bad of ["", "Token", "a:b:c:d", "#:Hello:Token", "Hello:", ":Token", "Hello:Tok en", "1Hello:Token"])
    assert.equal(parseTemplateRef(bad), null, bad);
  assert.ok(needsPackageNames(parseTemplateRef("#x:A:B")!));
  assert.ok(!needsPackageNames(parseTemplateRef("A:B")!));
});

test("matching: any version of a package by name, one by id, or any package", () => {
  const packages = [
    { packageId: HELLO_V1, name: "sandtable-hello" },
    { packageId: HELLO_V2, name: "sandtable-hello" },
    { packageId: "bbbb", name: "other" },
  ];
  const byName = resolveTemplateRef(parseTemplateRef("#sandtable-hello:Hello:Token")!, packages);
  assert.deepEqual(byName.packageIds, [HELLO_V1, HELLO_V2]);
  assert.ok(templateMatches(byName, `${HELLO_V1}:Hello:Token`));
  assert.ok(templateMatches(byName, `${HELLO_V2}:Hello:Token`));
  assert.ok(templateMatches(byName, "#sandtable-hello:Hello:Token"));
  assert.ok(!templateMatches(byName, "bbbb:Hello:Token"));
  assert.ok(!templateMatches(byName, `${HELLO_V1}:Hello:TransferOffer`));
  // A name no package has matches nothing, rather than everything.
  assert.deepEqual(resolveTemplateRef(parseTemplateRef("#nobody:Hello:Token")!, packages).packageIds, []);
  assert.ok(!templateMatches(resolveTemplateRef(parseTemplateRef("#nobody:Hello:Token")!, packages), `${HELLO_V1}:Hello:Token`));

  const any = resolveTemplateRef(parseTemplateRef("Hello:Token")!, null);
  assert.ok(templateMatches(any, `${HELLO_V1}:Hello:Token`));
  assert.ok(templateMatches(any, "bbbb:Hello:Token"));
  assert.ok(!templateMatches(any, "bbbb:Hello:Tokens"));
  assert.ok(!templateMatches(any, "not-an-id"));
  const byId = resolveTemplateRef(parseTemplateRef(`${HELLO_V1}:Hello:Token`)!, null);
  assert.ok(templateMatches(byId, `${HELLO_V1}:Hello:Token`));
  assert.ok(!templateMatches(byId, `${HELLO_V2}:Hello:Token`));

  assert.deepEqual(splitTemplateId("p:A.B:C"), { package: "p", module: "A.B", entity: "C" });
  assert.equal(splitTemplateId("A:B"), null);
  assert.ok(sameTemplateName(`${HELLO_V1}:Hello:Token`, `${HELLO_V2}:Hello:Token`));
  assert.ok(!sameTemplateName(`${HELLO_V1}:Hello:Token`, `${HELLO_V1}:Hello:Offer`));
  assert.equal(typeKey({ packageId: "p", module: "M", name: "T" }), "p:M:T");
});

test("aliases resolve on the unit first, then on any unit; ids pass through", () => {
  const aliases = aliasesFromEnv({
    units: [
      { id: "bank-a", parties: { alice: "alice::1220a", issuer: "issuer::1220a" } },
      { id: "bank-b", parties: { bob: "bob::1220b" } },
    ],
  });
  assert.equal(aliases.length, 3);
  assert.deepEqual(resolvePartyRef("alice", "bank-a", aliases), { kind: "alias", id: "alice::1220a", alias: "alice", unit: "bank-a" });
  // alice on bank-b's view: the alias is the spec's, wherever the party is hosted.
  assert.deepEqual(resolvePartyRef("alice", "bank-b", aliases), { kind: "alias", id: "alice::1220a", alias: "alice", unit: "bank-a" });
  assert.deepEqual(resolvePartyRef(" bob ", null, aliases), { kind: "alias", id: "bob::1220b", alias: "bob", unit: "bank-b" });
  assert.deepEqual(resolvePartyRef("bob::1220b", "bank-a", aliases), { kind: "id", id: "bob::1220b", alias: "bob" });
  assert.deepEqual(resolvePartyRef("zed::1", "bank-a", aliases), { kind: "id", id: "zed::1", alias: null });
  assert.deepEqual(resolvePartyRef("mallory", "bank-a", aliases), { kind: "unknown-alias", alias: "mallory" });
  assert.ok(isPartyId("a::b"));
  assert.ok(!isPartyId("alice"));
  assert.equal(aliasOf("issuer::1220a", aliases), "issuer");
  assert.equal(partySegment("issuer::1220a", aliases), "issuer");
  assert.equal(partySegment("zed::1", aliases), "zed::1");
});

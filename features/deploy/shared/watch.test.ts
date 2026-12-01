import assert from "node:assert/strict";
import { test } from "node:test";
import { bumpPatch, listNames, refusalOf, refusalText, splitNameVersion } from "./watch.ts";

test("the next patch version", () => {
  assert.equal(bumpPatch("0.1.0"), "0.1.1");
  assert.equal(bumpPatch("1.2.9"), "1.2.10");
  assert.equal(bumpPatch("1.2"), "1.2.1");
  assert.equal(bumpPatch("1"), "1.0.1");
  assert.equal(bumpPatch("1.2.3.4"), "1.2.3.5");
  assert.equal(bumpPatch("99999999999999999999.0.0"), "99999999999999999999.0.1");
  // Not numbers and dots: Sandtable does not guess.
  assert.equal(bumpPatch("1.0.0-rc1"), null);
  assert.equal(bumpPatch("${VERSION}"), null);
  assert.equal(bumpPatch(""), null);
});

test("a manifest's package name splits at the last hyphen, before a version of numbers and dots", () => {
  assert.deepEqual(splitNameVersion("sandtable-hello-0.1.0"), { name: "sandtable-hello", version: "0.1.0" });
  assert.deepEqual(splitNameVersion("app-v2-3"), { name: "app-v2", version: "3" });
  assert.equal(splitNameVersion("no-version-here"), null);
  assert.equal(splitNameVersion("-1.0.0"), null);
  assert.equal(splitNameVersion("plain"), null);
});

test("a refusal is read from the node's code, or the code Canton puts at the start of its message", () => {
  assert.equal(refusalOf("KNOWN_DAR_VERSION", "anything"), "same-version");
  assert.equal(refusalOf("KNOWN_PACKAGE_VERSION", "anything"), "same-version");
  assert.equal(refusalOf(null, "KNOWN_DAR_VERSION(9,1a2b3c4d): a DAR with the same name and version exists"), "same-version");
  assert.equal(refusalOf("NOT_VALID_UPGRADE_PACKAGE", "upgrade check failed"), "not-upgrade");
  assert.equal(refusalOf("INVALID_ARGUMENT", "NOT_VALID_UPGRADE_PACKAGE(8,0): the new template drops a field"), "not-upgrade");
  assert.equal(refusalOf("DAR_PARSE_ERROR", "not a DAR"), null);
  assert.equal(refusalOf(null, "the node could not be reached"), null);
  // A code that only contains a known one is not it.
  assert.equal(refusalOf("XKNOWN_DAR_VERSION", "XKNOWN_DAR_VERSION_2"), null);
});

test("a refusal says why, and what to do", () => {
  const bump = { file: "./daml/daml.yaml", from: "0.1.0", to: "0.1.1" };
  assert.equal(
    refusalText("same-version", bump),
    "A participant never replaces a package of the same name and version, so a changed package needs a new version: for example 0.1.1 in ./daml/daml.yaml. Sandtable never changes the version by itself.",
  );
  assert.match(refusalText("same-version", null), /needs a new version: give it a new version in daml\.yaml\./);
  assert.match(refusalText("not-upgrade", null), /must keep the templates and choices .* compatible/);
});

test("names are listed the way a sentence lists them", () => {
  assert.equal(listNames([]), "");
  assert.equal(listNames(["a"]), "a");
  assert.equal(listNames(["a", "b"]), "a and b");
  assert.equal(listNames(["a", "b", "c"]), "a, b, and c");
});

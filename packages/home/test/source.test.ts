import assert from "node:assert/strict";
import { test } from "node:test";
import { HomeError, classifySource, folderNameOf, openCommand, safeName, sameRemote, sandtableHome, shellWord, type Source } from "../src/index.ts";

const cwd = "/work";

function kind(text: string): Source {
  return classifySource(text, cwd);
}

test("a word is a folder, a URL of a .json file is a spec URL, and any other URL is a git repository", () => {
  assert.deepEqual(kind("./hello"), { kind: "folder", path: "/work/hello" });
  assert.deepEqual(kind("/abs/hello/sandtable.json"), { kind: "folder", path: "/abs/hello/sandtable.json" });
  assert.deepEqual(kind("https://example.com/vaults/sandtable.json"), {
    kind: "spec-url",
    url: "https://example.com/vaults/sandtable.json",
    text: "https://example.com/vaults/sandtable.json",
  });
  assert.equal(kind("file:///tmp/x/vaults.json").kind, "spec-url");
  assert.equal(kind("http://127.0.0.1:8080/sandtable.json").kind, "spec-url");
  assert.deepEqual(kind("https://github.com/acme/vaults"), {
    kind: "git",
    url: "https://github.com/acme/vaults",
    ref: null,
    text: "https://github.com/acme/vaults",
  });
  assert.deepEqual(kind("https://github.com/acme/vaults.git#v1.2.0"), {
    kind: "git",
    url: "https://github.com/acme/vaults.git",
    ref: "v1.2.0",
    text: "https://github.com/acme/vaults.git#v1.2.0",
  });
  assert.deepEqual(kind("git@github.com:acme/vaults.git#main"), {
    kind: "git",
    url: "git@github.com:acme/vaults.git",
    ref: "main",
    text: "git@github.com:acme/vaults.git#main",
  });
  assert.equal(kind("ssh://git@example.com/acme/vaults.git").kind, "git");
  assert.deepEqual(kind("file:///tmp/repos/hello#feature/two"), {
    kind: "git",
    url: "file:///tmp/repos/hello",
    ref: "feature/two",
    text: "file:///tmp/repos/hello#feature/two",
  });
});

test("what is refused, and says why", () => {
  const refused = (text: string, pattern: RegExp): void => {
    assert.throws(
      () => kind(text),
      (error: unknown) => error instanceof HomeError && error.kind === "usage" && pattern.test(error.message),
      text,
    );
  };
  refused("http://example.com/acme/vaults", /http on another machine/);
  refused("http://example.com/sandtable.json", /http on another machine/);
  refused("https://user:token@github.com/acme/vaults", /carries a password/);
  refused("git://example.com/acme/vaults", /git URLs are not taken/);
  refused("ftp://example.com/sandtable.json", /ftp URLs are not taken/);
  refused("https://example.com/sandtable.json#main", /takes no #ref/);
  refused("https://github.com/acme/vaults#--upload-pack=evil", /not a branch or tag name/);
  refused("https://github.com/acme/vaults#a..b", /not a branch or tag name/);
  refused("--upload-pack=evil", /not a folder or a URL/);
  refused("  ", /give a folder/);
});

test("a folder in the home is named after the repository and its ref, or the spec URL's folder", () => {
  assert.equal(folderNameOf(kind("https://github.com/acme/vaults.git")), "vaults");
  assert.equal(folderNameOf(kind("https://github.com/acme/vaults#v1.2.0")), "vaults-v1.2.0");
  assert.equal(folderNameOf(kind("git@github.com:acme/scoped-grants.git#feature/x")), "scoped-grants-feature-x");
  assert.equal(folderNameOf(kind("https://example.com/vaults/sandtable.json")), "vaults");
  assert.equal(folderNameOf(kind("https://example.com/sandtable.json")), "example.com");
  assert.equal(folderNameOf(kind("https://example.com/specs/grants.json")), "grants");
  assert.equal(safeName("../../etc"), "etc");
  assert.equal(safeName("..."), "example");
  assert.ok(sameRemote("https://github.com/acme/vaults.git", "https://github.com/acme/vaults/"));
  assert.ok(!sameRemote("https://github.com/acme/vaults", "https://github.com/acme/grants"));
});

test("the home is SANDTABLE_HOME or ~/Sandtable, and a folder is quoted for the shell only when it must be", () => {
  assert.equal(sandtableHome({ SANDTABLE_HOME: "/tmp/st" }, "/work"), "/tmp/st");
  assert.equal(sandtableHome({ SANDTABLE_HOME: "here" }, "/work"), "/work/here");
  assert.match(sandtableHome({}, "/work"), /\/Sandtable$/);
  assert.equal(shellWord("/Users/me/Sandtable/examples/hello"), "/Users/me/Sandtable/examples/hello");
  assert.equal(shellWord("/Users/me/My Examples/it's"), `'/Users/me/My Examples/it'\\''s'`);
  assert.equal(openCommand("/x/hello"), "sandtable open /x/hello");
});

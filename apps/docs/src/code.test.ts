import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { copyText, languageLabel } from "./code.ts";

describe("code blocks", () => {
  it("names common languages", () => {
    assert.equal(languageLabel("sh"), "Shell");
    assert.equal(languageLabel("JSON"), "JSON");
    assert.equal(languageLabel("hocon"), "hocon");
    assert.equal(languageLabel(""), "");
  });

  it("copies shell commands without their comments, so they run in zsh too", () => {
    const example = [
      "# In another terminal:",
      "npx sandtable up --root my-net      # create and start the network",
      "$ npx sandtable status --root my-net",
    ].join("\n");
    assert.equal(copyText("sh", example), "npx sandtable up --root my-net\nnpx sandtable status --root my-net");
  });

  it("keeps a # that is not a comment", () => {
    assert.equal(copyText("sh", "open http://127.0.0.1:5173/#token=abc"), "open http://127.0.0.1:5173/#token=abc");
  });

  it("copies other languages as written", () => {
    assert.equal(copyText("json", '{ "a": 1 } # not a comment'), '{ "a": 1 } # not a comment');
  });
});

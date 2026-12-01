import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { FINDINGS_ENV, findingsDir, readFindings, recordFinding, redact, redactValue } from "./findings.ts";

const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhbGljZS1hcHAifQ.c2lnbmF0dXJlLXZhbHVl";

test("redact replaces JWTs, agent tokens, bearer values, subprotocols, and #token= in URLs", () => {
  assert.equal(redact(`token ${jwt} end`), "token <token> end");
  assert.equal(redact("sta_abcdefghijkl"), "<token>");
  assert.equal(redact("Authorization: Bearer abc.def"), "Authorization: Bearer <token>");
  assert.equal(redact("protocols: daml.ws.auth, jwt.token.abc.def"), "protocols: daml.ws.auth, jwt.token.<token>");
  assert.equal(redact("http://127.0.0.1:7000/#token=secret"), "http://127.0.0.1:7000/#token=<token>");
  assert.equal(redact("nothing secret here"), "nothing secret here");
});

test("redactValue walks objects and arrays, and drops fields named like secrets", () => {
  assert.deepEqual(redactValue({ status: 200, adminToken: "x", nested: [{ password: "p", note: `got ${jwt}` }] }), {
    status: 200,
    adminToken: "<redacted>",
    nested: [{ password: "<redacted>", note: "got <token>" }],
  });
});

test("findings go to the folder the environment names, owner-only, and read back by experiment", async () => {
  const dir = await mkdtemp(join(tmpdir(), "st-findings-"));
  try {
    const env = { [FINDINGS_ENV]: join(dir, "out") };
    assert.equal(findingsDir("/root", env), join(dir, "out"));
    assert.equal(findingsDir("/root", {}), join("/root", ".sandtable", "qualification", "findings"));

    await recordFinding("/root", { experiment: "E20", question: "own", asked: "q?", answer: "yes", resolved: true }, env);
    await recordFinding("/root", { experiment: "E15", question: "ws", asked: "q?", answer: `first ${jwt}`, resolved: false, evidence: { token: jwt } }, env);
    await recordFinding("/root", { experiment: "E15", question: "http", asked: "q?", answer: "ok", resolved: true }, env);
    await recordFinding("/root", { experiment: "E15", question: "ws", asked: "q?", answer: "second", resolved: true }, env);
    const raw = await readFile(join(dir, "out", "E15.jsonl"), "utf8");
    assert.ok(!raw.includes(jwt), "a token was written");
    assert.equal((await stat(join(dir, "out", "E15.jsonl"))).mode & 0o077, 0);

    await writeFile(join(dir, "out", "E15.jsonl"), `${raw}not json\n`);
    const { findings, unreadable } = await readFindings(join(dir, "out"));
    assert.deepEqual([...findings.keys()], ["E15", "E20"]);
    assert.deepEqual(
      findings.get("E15")?.map((item) => [item.question, item.answer]),
      [
        ["http", "ok"],
        ["ws", "second"],
      ],
    );
    assert.equal(unreadable, 1);
    assert.deepEqual(await readFindings(join(dir, "missing")), { findings: new Map(), unreadable: 0 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("recordFinding refuses names that are not an experiment or a question id", async () => {
  await assert.rejects(
    recordFinding("/root", { experiment: "e15", question: "ws", asked: "", answer: "", resolved: true }, { [FINDINGS_ENV]: "/nonexistent" }),
    /not an experiment/,
  );
  await assert.rejects(
    recordFinding("/root", { experiment: "E15", question: "Web Socket", asked: "", answer: "", resolved: true }, { [FINDINGS_ENV]: "/nonexistent" }),
    /not a question id/,
  );
});

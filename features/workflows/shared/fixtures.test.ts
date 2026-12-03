// The fixtures are workflow specs as their files hold them: each one passes the format's rules.

import assert from "node:assert/strict";
import { test } from "node:test";
import { parseWorkflowFile } from "@sandtable/model";
import { dvpWorkflow, tokenWorkflows } from "./index.ts";

test("every fixture is a sound workflow spec", () => {
  for (const workflow of [dvpWorkflow(), ...tokenWorkflows()]) {
    const { app: _app, source: _source, ...file } = workflow;
    const parsed = parseWorkflowFile(file, `${workflow.id}.json`);
    assert.ok(parsed.ok, JSON.stringify(parsed));
  }
  assert.deepEqual(
    tokenWorkflows().map((workflow) => workflow.id),
    ["transfer", "mint", "burn"],
  );
});

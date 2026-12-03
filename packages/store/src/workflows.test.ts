// Reading the workflow specs app specs list (milestone W): from their paths next to the app, apart
// from the network's revision, with every problem named by its file.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { WORKFLOW_API_VERSION } from "@sandtable/model";
import { readSpec, readWorkflows, WORKFLOW_URL_UNREAD } from "./index.ts";

const dirs: string[] = [];
after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

function transfer(id = "transfer") {
  return {
    apiVersion: WORKFLOW_API_VERSION,
    id,
    title: "Two-step transfer",
    summary: "The sender offers tokens and the receiver accepts them.",
    roles: [
      { id: "sender", title: "Sender" },
      { id: "receiver", title: "Receiver" },
      { id: "registry", title: "Registry", party: "registry-admin" },
    ],
    steps: [
      {
        id: "offer",
        title: "Sender offers",
        summary: "The sender locks the tokens in a transfer offer.",
        actor: "sender",
        exercise: {
          interface: "#splice-api-token-transfer-instruction-v1:Splice.Api.Token.TransferInstructionV1:TransferFactory",
          choice: "TransferFactory_Transfer",
        },
        disclosed: [{ contract: "TransferFactory", from: "registry" }],
        visibleTo: ["sender", "receiver", "registry"],
        next: ["accepted"],
      },
      { id: "accepted", title: "Accepted", summary: "The receiver holds the tokens.", outcome: "success" },
    ],
  };
}

async function project(workflows: unknown[], files: Record<string, string> = {}): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "st-workflows-"));
  dirs.push(root);
  await mkdir(join(root, "net"));
  await mkdir(join(root, "registry", "workflows"), { recursive: true });
  await writeFile(
    join(root, "net", "sandtable.json"),
    json({
      apiVersion: "sandtable/v2",
      name: "tokens",
      stack: "splice-0.10.3",
      synchronizer: { id: "global" },
      apps: [{ path: "../registry/sandtable.app.json" }],
    }),
  );
  await writeFile(
    join(root, "registry", "sandtable.app.json"),
    json({
      apiVersion: "sandtable-app/v1",
      app: "registry",
      synchronizer: "global",
      validators: [{ id: "registry" }],
      seed: { parties: [{ alias: "registry-admin", on: "registry" }] },
      workflows,
    }),
  );
  for (const [path, text] of Object.entries(files)) await writeFile(join(root, "registry", path), text);
  return join(root, "net", "sandtable.json");
}

async function read(spec: string) {
  const network = await readSpec(spec);
  assert.ok(network.ok, JSON.stringify(network));
  return { network, workflows: await readWorkflows(join(spec, ".."), network) };
}

test("a workflow spec next to its app is read, resolved, and kept out of the network's revision", async () => {
  const bare = await readSpec(await project([]));
  const spec = await project([{ path: "./workflows/transfer.json" }], { "workflows/transfer.json": json(transfer()) });
  const { network, workflows } = await read(spec);
  assert.deepEqual(network.workflows, [{ app: "registry", source: { kind: "path", path: "../registry/workflows/transfer.json" } }]);
  assert.ok(bare.ok);
  assert.equal(network.revision, bare.revision, "listing a workflow spec does not change the network");
  assert.ok(workflows.ok, JSON.stringify(workflows));
  assert.deepEqual(
    workflows.workflows.map((workflow) => [workflow.app, workflow.id, workflow.steps.length]),
    [["registry", "transfer", 2]],
  );
});

test("a missing file, a file that is not JSON, and a spec with problems are each named, and the sound ones still come back", async () => {
  const broken = { ...transfer("broken"), steps: [{ ...transfer().steps[0], next: ["nowhere"] }, transfer().steps[1]] };
  const spec = await project(
    [{ path: "./workflows/transfer.json" }, { path: "./workflows/missing.json" }, { path: "./workflows/text.json" }, { path: "./workflows/broken.json" }],
    { "workflows/transfer.json": json(transfer()), "workflows/text.json": "steps: none", "workflows/broken.json": json(broken) },
  );
  const { workflows } = await read(spec);
  assert.ok(!workflows.ok);
  const at = (file: string) => workflows.problems.filter((problem) => problem.file === file);
  assert.match(at("../registry/workflows/missing.json")[0]?.message ?? "", /does not exist/);
  assert.match(at("../registry/workflows/text.json")[0]?.message ?? "", /not JSON/);
  assert.deepEqual(
    at("../registry/workflows/broken.json").map((problem) => problem.path),
    ["steps.0.next.0"],
  );
  assert.deepEqual(
    workflows.workflows.map((workflow) => workflow.id),
    ["transfer"],
  );
});

test("a workflow spec listed by URL is reported, not downloaded", async () => {
  const spec = await project([{ url: "https://example.com/transfer.json", sha256: "a".repeat(64) }]);
  const { workflows } = await read(spec);
  assert.deepEqual(workflows, { ok: false, problems: [{ file: "https://example.com/transfer.json", path: "", message: WORKFLOW_URL_UNREAD }], workflows: [] });
});

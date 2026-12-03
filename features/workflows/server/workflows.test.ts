// The workflows routes over a project on disk: the specs read again on every call, names checked
// against the packages, and a DAR that cannot be read leaving them unchecked, never missing.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { RouteError, type DamlPackage, type ServerContext } from "@sandtable/model";
import { dvpWorkflow } from "../shared/index.ts";
import { createWorkflowsReader, type PackagesRead } from "./index.ts";

const dirs: string[] = [];
after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

function app(id: string, alias: string, workflows: unknown[] = []) {
  return { apiVersion: "sandtable-app/v1", app: id, synchronizer: "global", validators: [{ id }], seed: { parties: [{ alias, on: id }] }, workflows };
}

/** The DvP as its file holds it: without the app and source the resolve adds. */
function dvpFile(changes: Record<string, unknown> = {}) {
  const { app: _app, source: _source, ...file } = dvpWorkflow();
  return { ...file, ...changes };
}

async function project(): Promise<{ ctx: ServerContext; dex: string }> {
  const root = await mkdtemp(join(tmpdir(), "st-workflows-feature-"));
  dirs.push(root);
  for (const folder of ["net", "dex/workflows", "cash", "bonds"]) await mkdir(join(root, folder), { recursive: true });
  await writeFile(
    join(root, "net", "sandtable.json"),
    json({
      apiVersion: "sandtable/v2",
      name: "markets",
      stack: "splice-0.10.3",
      synchronizer: { id: "global" },
      apps: [{ path: "../dex/sandtable.app.json" }, { path: "../cash/sandtable.app.json" }, { path: "../bonds/sandtable.app.json" }],
    }),
  );
  await writeFile(join(root, "dex", "sandtable.app.json"), json(app("dex", "dex-operator", [{ path: "./workflows/dvp.json" }])));
  await writeFile(join(root, "cash", "sandtable.app.json"), json(app("cash-registry", "usd-admin")));
  await writeFile(join(root, "bonds", "sandtable.app.json"), json(app("bond-registry", "bond-admin")));
  await writeFile(join(root, "dex", "workflows", "dvp.json"), json(dvpFile()));
  const ctx = { paths: { specDir: join(root, "net"), stateDir: join(root, "net", ".sandtable", "markets") } } as unknown as ServerContext;
  return { ctx, dex: join(root, "dex") };
}

const iface = (name: string, choices: string[]) => ({ name, view: { kind: "unit" }, choices: choices.map((choice) => ({ name: choice })), requires: [] });

function packages(): DamlPackage[] {
  return [
    { name: "dex", modules: [{ name: "Dex.Otc", templates: [{ name: "Trade", choices: [{ name: "Trade_Settle" }] }], interfaces: [] }] },
    {
      name: "splice-api-token-allocation-v1",
      modules: [
        {
          name: "Splice.Api.Token.AllocationV1",
          templates: [],
          interfaces: [iface("Allocation", ["Allocation_ExecuteTransfer", "Allocation_Cancel", "Allocation_Withdraw"])],
        },
      ],
    },
    {
      name: "splice-api-token-allocation-instruction-v1",
      modules: [{ name: "Splice.Api.Token.AllocationInstructionV1", templates: [], interfaces: [iface("AllocationFactory", ["AllocationFactory_Allocate"])] }],
    },
  ] as unknown as DamlPackage[];
}

const withPackages = (read: PackagesRead) => createWorkflowsReader({ packages: async () => read });

test("the list: every sound spec, its names checked against the DARs, and a spec fixed on disk shows on the next call", async () => {
  const { ctx, dex } = await project();
  const reader = withPackages({ ok: true, packages: packages(), dars: 3 });
  const first = await reader.list(ctx);
  assert.deepEqual(first.problems, []);
  assert.deepEqual(first.names, { checked: true, dars: 3 });
  assert.deepEqual(
    first.workflows.map((workflow) => [workflow.app, workflow.id, workflow.source]),
    [["dex", "dvp", { kind: "path", path: "../dex/workflows/dvp.json" }]],
  );

  // A wrong choice is a problem, and the spec is still drawn.
  const steps = dvpFile().steps.map((step) =>
    step.id === "settle" ? { ...step, exercise: { template: "#dex:Dex.Otc:Trade", choice: "Trade_Settled" } } : step,
  );
  await writeFile(join(dex, "workflows", "dvp.json"), json(dvpFile({ steps })));
  const named = await reader.list(ctx);
  assert.equal(named.workflows.length, 1);
  assert.deepEqual(
    named.problems.map((problem) => [problem.file, problem.path]),
    [["../dex/workflows/dvp.json", "steps.3.exercise.choice"]],
  );

  // A rule broken leaves the spec out, with its problem.
  await writeFile(
    join(dex, "workflows", "dvp.json"),
    json(dvpFile({ steps: steps.map((step) => (step.id === "trade" ? { ...step, next: ["nowhere"] } : step)) })),
  );
  const broken = await reader.list(ctx);
  assert.deepEqual(broken.workflows, []);
  assert.ok(broken.problems.some((problem) => problem.path === "steps.0.next.0"));
  assert.equal(broken.names, null);
});

test("a DAR that cannot be read leaves the names unchecked, with the reason, and calls nothing missing", async () => {
  const { ctx } = await project();
  const result = await withPackages({ ok: false, reason: "the Daml-LF protos are not there yet" }).list(ctx);
  assert.equal(result.workflows.length, 1);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.names, { checked: false, reason: "the Daml-LF protos are not there yet" });
});

test("one workflow by app and id, with its own problems; an unknown one is not found, with the ones there are", async () => {
  const { ctx } = await project();
  const reader = withPackages({ ok: true, packages: packages(), dars: 3 });
  const one = await reader.read(ctx, "dex", "dvp");
  assert.equal(one.workflow.title, "Delivery versus payment");
  assert.deepEqual(one.problems, []);
  await assert.rejects(
    reader.read(ctx, "dex", "swap"),
    (error: unknown) => error instanceof RouteError && error.code === "not-found" && /The sound ones are dex\/dvp/.test(error.message),
  );
});

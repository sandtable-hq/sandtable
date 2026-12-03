// Reads the workflow specs and checks their names (phase W1). The specs come from the files the app
// specs list, read again on every request, so a spec an agent just wrote or fixed shows at once. The
// names are checked against the packages of the DARs the spec seeds, read with packages/dar and the
// stack's Daml-LF protos, the same way the deploy feature reads them. When a DAR or the protos
// cannot be read, the names are reported unchecked with the reason, never missing.

import { stat, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createDarReader, type DarReader } from "@sandtable/dar";
import { darFileOf, RouteError, type DamlPackage, type NetworkSpec, type ServerContext } from "@sandtable/model";
import { readSpec, readWorkflows, SPEC_FILE } from "@sandtable/store";
import { indexPackages, nameProblems, type NameCheck, type WorkflowResponse, type WorkflowsResponse } from "../shared/index.ts";

export type PackagesRead = { ok: true; packages: DamlPackage[]; dars: number } | { ok: false; reason: string };

export interface WorkflowsDeps {
  /** The decoded packages of every DAR the spec seeds. Defaults to reading them with packages/dar. */
  packages?: (ctx: ServerContext, spec: NetworkSpec) => Promise<PackagesRead>;
}

export interface WorkflowsReader {
  list(ctx: ServerContext): Promise<WorkflowsResponse>;
  read(ctx: ServerContext, app: string, id: string): Promise<WorkflowResponse>;
}

export function createWorkflowsReader(deps: WorkflowsDeps = {}): WorkflowsReader {
  const packagesOf = deps.packages ?? darPackages();

  async function list(ctx: ServerContext): Promise<WorkflowsResponse> {
    const spec = await readSpec(join(ctx.paths.specDir, SPEC_FILE));
    if (!spec.ok) return { workflows: [], problems: spec.problems, names: null };
    const read = await readWorkflows(ctx.paths.specDir, spec);
    const problems = read.ok ? [] : [...read.problems];
    if (read.workflows.length === 0) return { workflows: [], problems, names: null };
    const packages = await packagesOf(ctx, spec.spec);
    let names: NameCheck;
    if (packages.ok) {
      const index = indexPackages(packages.packages);
      for (const workflow of read.workflows) problems.push(...nameProblems(workflow, index));
      names = { checked: true, dars: packages.dars };
    } else names = { checked: false, reason: packages.reason };
    return { workflows: read.workflows, problems, names };
  }

  async function read(ctx: ServerContext, app: string, id: string): Promise<WorkflowResponse> {
    const all = await list(ctx);
    const workflow = all.workflows.find((item) => item.app === app && item.id === id);
    if (workflow === undefined) {
      const known = all.workflows.map((item) => `${item.app}/${item.id}`);
      throw new RouteError(
        "not-found",
        `No workflow ${app}/${id} reads cleanly. ${known.length === 0 ? "No app lists a sound workflow spec." : `The sound ones are ${known.join(", ")}.`} workflows check lists the problems of every spec.`,
      );
    }
    const file = workflow.source.kind === "url" ? workflow.source.url : workflow.source.path;
    return { workflow, problems: all.problems.filter((problem) => problem.file === file), names: all.names };
  }

  return { list, read };
}

/** Reads the seed's DARs with the stack's Daml-LF protos, keeping each DAR's packages until its file changes. */
export function darPackages(): (ctx: ServerContext, spec: NetworkSpec) => Promise<PackagesRead> {
  const readers = new Map<string, Promise<DarReader>>();
  const cache = new Map<string, { stamp: string; packages: DamlPackage[] }>();
  return async (ctx, spec) => {
    const protoDir = join(dirname(ctx.paths.stateDir), "cache", "protos", spec.stack);
    let reader = readers.get(protoDir);
    if (reader === undefined) {
      reader = createDarReader(protoDir);
      readers.set(protoDir, reader);
      reader.catch(() => readers.delete(protoDir));
    }
    try {
      await reader;
    } catch {
      return {
        ok: false,
        reason: `the Daml-LF protos are not in ${protoDir} yet. The daemon copies them from the stack's canton image the first time it uses the Admin API, such as when the Topology screen opens`,
      };
    }
    const packages: DamlPackage[] = [];
    for (const dar of spec.seed.dars) {
      const path = resolve(ctx.paths.specDir, darFileOf(dar));
      try {
        const info = await stat(path);
        const stamp = `${info.size}/${info.mtimeMs}`;
        let entry = cache.get(path);
        if (entry?.stamp !== stamp) {
          const contents = (await reader).read(new Uint8Array(await readFile(path)));
          entry = { stamp, packages: contents.archives.flatMap((archive) => (archive.status === "decoded" ? [archive.package] : [])) };
          cache.set(path, entry);
        }
        packages.push(...entry.packages);
      } catch (error) {
        return { ok: false, reason: `${path} could not be read: ${error instanceof Error ? error.message : String(error)}` };
      }
    }
    return { ok: true, packages, dars: spec.seed.dars.length };
  };
}

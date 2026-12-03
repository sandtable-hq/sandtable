// The workflow specs a network's app specs list (model workflow.ts, PLAN.md milestone W): read from
// their paths, relative to sandtable.json as the resolved network gives them, and resolved against
// the network. A workflow spec never changes the network, so it is read apart from the spec and is
// not part of its revision: a broken one stops nothing from starting.

import { resolve } from "node:path";
import { resolveWorkflows, workflowFileName, type LoadedWorkflow, type Problem, type ResolvedNetwork, type WorkflowDef } from "@sandtable/model";
import { readTextIfExists } from "./files.ts";

export type WorkflowsRead = { ok: true; workflows: WorkflowDef[] } | { ok: false; problems: Problem[]; workflows: WorkflowDef[] };

/** Said of a workflow spec listed by URL, which Sandtable does not download yet. */
export const WORKFLOW_URL_UNREAD = "Sandtable does not download workflow specs yet: keep the file with the app and list it by path";

/**
 * Every workflow spec the network lists, read from `dir`, the folder of sandtable.json. On problems,
 * `workflows` still holds the ones that read and resolved cleanly on their own, so a screen can show
 * them beside the problems of the others.
 */
export async function readWorkflows(dir: string, network: Pick<ResolvedNetwork, "apps" | "spec" | "workflows">): Promise<WorkflowsRead> {
  const problems: Problem[] = [];
  const loaded = await Promise.all(
    network.workflows.map(async (entry): Promise<LoadedWorkflow | null> => {
      const file = workflowFileName(entry.source);
      if (entry.source.kind === "url") {
        problems.push({ file, path: "", message: WORKFLOW_URL_UNREAD });
        return null;
      }
      const path = resolve(dir, entry.source.path);
      let text: string | null;
      try {
        text = await readTextIfExists(path);
      } catch (error) {
        problems.push({ file, path: "", message: `${path} cannot be read: ${error instanceof Error ? error.message : String(error)}` });
        return null;
      }
      if (text === null) {
        problems.push({ file, path: "", message: `${path} does not exist` });
        return null;
      }
      try {
        return { input: JSON.parse(text) as unknown };
      } catch (error) {
        problems.push({ file, path: "", message: `not JSON: ${error instanceof Error ? error.message : String(error)}` });
        return null;
      }
    }),
  );
  const resolved = resolveWorkflows(network, loaded);
  if (resolved.ok && problems.length === 0) return { ok: true, workflows: resolved.value };
  // The ones that stand on their own: each resolved alone, against the same network.
  const workflows: WorkflowDef[] = [];
  network.workflows.forEach((entry, index) => {
    const read = loaded[index];
    if (read === null || read === undefined) return;
    const alone = resolveWorkflows({ ...network, workflows: [entry] }, [read]);
    if (alone.ok) workflows.push(...alone.value);
  });
  return { ok: false, problems: [...problems, ...(resolved.ok ? [] : resolved.problems)], workflows };
}

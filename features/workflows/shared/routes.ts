// The workflows feature's routes and CLI commands (milestone W, phase W1): the workflow specs the
// network's app specs list, read from their files and checked against the network's DARs.

import { route, type CliCommand, type NoParams, type Problem, type WorkflowDef } from "@sandtable/model";

/**
 * Whether the template, interface, and choice names of the specs were checked against the
 * network's DARs. Unchecked, with the reason, when a DAR or the Daml-LF protos could not be read: a
 * name is never called missing from DARs Sandtable could not read.
 */
export type NameCheck = { checked: true; dars: number } | { checked: false; reason: string };

export interface WorkflowsResponse {
  /** The specs that read and resolved, in the order of the apps and of each app's list. */
  workflows: WorkflowDef[];
  /**
   * Problems with their file and path: a spec that could not be read or resolved, which is left out
   * of `workflows`, and a name the DARs do not have, in a spec that is still drawn.
   */
  problems: Problem[];
  /** Null when there is no spec to check. */
  names: NameCheck | null;
}

export interface WorkflowResponse {
  workflow: WorkflowDef;
  /** The problems of this spec's file. */
  problems: Problem[];
  names: NameCheck | null;
}

export const workflowsRoutes = {
  list: route<NoParams, undefined, WorkflowsResponse>("GET", "/api/workflows"),
  read: route<{ app: string; id: string }, undefined, WorkflowResponse>("GET", "/api/workflows/:app/:id"),
} as const;

export const workflowsKeys = {
  list: "workflows/list",
} as const;

export const cliCommands: CliCommand[] = [
  {
    name: "workflows check",
    summary:
      "List the workflow specs the network's app specs list, with every problem in them: files that cannot be read, the rules of sandtable-workflow/v1, and template, interface, and choice names the network's DARs do not have, with the closest names they do have",
    route: workflowsRoutes.list,
    arguments: [],
  },
  {
    name: "workflows read",
    summary:
      "Show one workflow spec as Sandtable read it: its roles, steps, legs, outcomes, and run keys, with the problems of its file. Write and fix the file itself; Sandtable reads it again on every call",
    route: workflowsRoutes.read,
    arguments: [
      { name: "app", description: "The app whose spec lists the workflow, such as dex", required: true, in: "path" },
      { name: "id", description: "The workflow's id, such as dvp", required: true, in: "path" },
    ],
  },
];

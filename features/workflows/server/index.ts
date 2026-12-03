// The workflows feature's server module (milestone W, phase W1): the workflow specs of the network's
// apps, read from their files and checked against the network's DARs. It reads files only, and asks
// no node.

import { handler, type ServerModule } from "@sandtable/model";
import { workflowsRoutes } from "../shared/index.ts";
import { createWorkflowsReader, type WorkflowsDeps } from "./read.ts";

export { createWorkflowsReader, darPackages, type PackagesRead, type WorkflowsDeps, type WorkflowsReader } from "./read.ts";

export function createWorkflowsModule(deps: WorkflowsDeps = {}): ServerModule {
  const reader = createWorkflowsReader(deps);
  return {
    name: "workflows",
    routes: [
      handler(workflowsRoutes.list, undefined, (_request, ctx) => reader.list(ctx)),
      handler(workflowsRoutes.read, undefined, (request, ctx) => reader.read(ctx, request.params.app, request.params.id)),
    ],
  };
}

const workflows: ServerModule = createWorkflowsModule();

export default workflows;

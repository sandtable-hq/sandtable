// Whose Compose project is this (PLAN.md sections 7.1 and 7.8)? A network's project is named after
// the network, so two folders whose specs share a name, or a folder whose .sandtable/ was deleted,
// would reach the same containers and volumes, and the Postgres volume holds every node's data.
// Before a plan, the project's containers are found by label: one labeled with another network's
// instance id or folder refuses the plan. A network that state does not know yet refuses any
// container or volume in its project, because nothing proves they are its own.

import type { DiscoveredProject, NetworkState, Problem } from "@sandtable/model";
import type { NetworkContext } from "./context.ts";
import { STATUS_CALL } from "./driver.ts";
import { ServiceError, messageOf } from "./errors.ts";

export const INSTANCE_LABEL = "sandtable.instance";
export const DIR_LABEL = "sandtable.dir";

// The project, found by label with the runtime driver. A project with nothing in it is not listed.
async function discover(ctx: NetworkContext, project: string): Promise<DiscoveredProject> {
  const found = (await ctx.driver.listProjects(project, STATUS_CALL)).find((item) => item.project === project);
  return found ?? { project, containers: [], networks: [], volumes: [] };
}

// Problems with taking over the projects, empty when every container found is this network's.
export async function ownershipProblems(ctx: NetworkContext, state: NetworkState | null, projects: string[]): Promise<Problem[]> {
  const problems: Problem[] = [];
  for (const project of projects) {
    let found: DiscoveredProject;
    try {
      found = await discover(ctx, project);
    } catch (error) {
      throw new ServiceError("node-unreachable", `Docker cannot be asked what Compose project ${project} holds, so no plan is made: ${messageOf(error)}`, {
        source: "docker",
      });
    }
    const dirs = [...new Set(found.containers.map((container) => container.labels[DIR_LABEL]).filter((dir): dir is string => dir !== undefined))];
    const from = dirs.length > 0 ? ` from the network in ${dirs.join(", ")}` : "";
    if (state === null) {
      if (found.containers.length + found.volumes.length > 0) {
        problems.push({
          path: "name",
          message: `Compose project ${project} already has ${found.containers.length} containers and ${found.volumes.length} volumes${from}, and this network has no state that says they are its own. Give the network another name, or remove them`,
        });
      }
      continue;
    }
    const foreign = found.containers.filter((container) => {
      const instance = container.labels[INSTANCE_LABEL];
      const dir = container.labels[DIR_LABEL];
      return (instance !== undefined && instance !== state.instanceId) || (dir !== undefined && dir !== ctx.network.dir);
    });
    if (foreign.length > 0) {
      const owners = [...new Set(foreign.map((container) => container.labels[DIR_LABEL] ?? container.labels[INSTANCE_LABEL] ?? "?"))];
      problems.push({
        path: "name",
        message: `Compose project ${project} holds containers of another network (${owners.join(", ")}): ${foreign.map((container) => container.name).join(", ")}. Give this network another name, or remove them`,
      });
    }
  }
  return problems;
}

// Before a destroy deletes anything (program.ts destroyStep): positive proof that the projects are
// this network's, which is more than a plan asks. Every container must carry this network's instance
// id, or, with none, its folder: a container with neither label is not known to be Sandtable's, as
// another tool's would not be, so nothing is deleted. Volumes and Docker networks no container
// vouches for are deleted only when this same destroy proved them before it started deleting
// (`proven`), as after a crash between removing the containers and the volumes.
export async function destroyProblems(ctx: NetworkContext, state: NetworkState, projects: string[], proven: boolean): Promise<Problem[]> {
  const problems = await ownershipProblems(ctx, state, projects);
  for (const project of projects) {
    let found: DiscoveredProject;
    try {
      found = await discover(ctx, project);
    } catch (error) {
      throw new ServiceError("node-unreachable", `Docker cannot be asked what Compose project ${project} holds, so nothing is deleted: ${messageOf(error)}`, {
        source: "docker",
      });
    }
    const unlabeled = found.containers.filter((container) => container.labels[INSTANCE_LABEL] === undefined && container.labels[DIR_LABEL] === undefined);
    if (unlabeled.length > 0)
      problems.push({
        path: "name",
        message: `Compose project ${project} holds containers that Sandtable did not label as any network's: ${unlabeled.map((container) => container.name).join(", ")}. They may be another tool's, so nothing is deleted. If they are this network's, remove them with docker rm, and destroy the network again`,
      });
    const loose = [...found.volumes, ...found.networks];
    if (found.containers.length === 0 && loose.length > 0 && !proven)
      problems.push({
        path: "name",
        message: `Compose project ${project} has no container left to prove that ${loose.join(", ")} are this network's, so nothing is deleted. If they are, remove them with docker volume rm and docker network rm`,
      });
  }
  return problems;
}

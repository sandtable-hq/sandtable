// Discovery by label (PLAN.md section 7.8). Compose labels every container, network, and volume it
// creates with the project name, so a project is found even when a container was left under a
// temporary name by a Compose client killed mid-recreate (spike, F15). `sandtable gc` lists what
// this returns; in M1 it only lists.

import type { ContainerRun, DiscoveredProject } from "@sandtable/model";
import type { CallOptions, DockerCli } from "./cli.ts";
import { compareStrings, parseResourceList, PROJECT_LABEL } from "./parse.ts";

// The model's types, which RuntimeDriver.listProjects returns.
export type { DiscoveredContainer, DiscoveredProject } from "@sandtable/model";

export async function listProjects(cli: DockerCli, prefix: string, call: CallOptions = {}): Promise<DiscoveredProject[]> {
  const ids = await cli.containerIds([`label=${PROJECT_LABEL}`], call);
  const containers = await cli.inspectContainers(ids, call);
  const networks = await listResources(cli, "network", call);
  const volumes = await listResources(cli, "volume", call);

  const projects = new Map<string, DiscoveredProject>();
  const entry = (project: string): DiscoveredProject => {
    let found = projects.get(project);
    if (found === undefined) {
      found = { project, containers: [], networks: [], volumes: [] };
      projects.set(project, found);
    }
    return found;
  };
  for (const container of containers) {
    if (container.project !== null && container.project.startsWith(prefix))
      entry(container.project).containers.push({ ...container.run, labels: container.labels });
  }
  for (const network of networks) {
    const project = network.labels[PROJECT_LABEL];
    if (project !== undefined && project.startsWith(prefix)) entry(project).networks.push(network.name);
  }
  for (const volume of volumes) {
    const project = volume.labels[PROJECT_LABEL];
    if (project !== undefined && project.startsWith(prefix)) entry(project).volumes.push(volume.name);
  }

  return [...projects.values()]
    .map((project) => ({
      ...project,
      containers: project.containers.sort(byServiceThenName),
      networks: project.networks.sort(compareStrings),
      volumes: project.volumes.sort(compareStrings),
    }))
    .sort((a, b) => compareStrings(a.project, b.project));
}

async function listResources(cli: DockerCli, kind: "network" | "volume", call: CallOptions): Promise<{ name: string; labels: Record<string, string> }[]> {
  const args = [kind, "ls", "--filter", `label=${PROJECT_LABEL}`, "--format", "{{json .}}"];
  const result = await cli.ok(args, { ...call, kind: "read" });
  return cli.parse([cli.docker, ...args], result, (stdout) => parseResourceList(stdout, `docker ${kind} ls`));
}

export function byServiceThenName(a: ContainerRun, b: ContainerRun): number {
  return compareStrings(a.service, b.service) || compareStrings(a.name, b.name);
}

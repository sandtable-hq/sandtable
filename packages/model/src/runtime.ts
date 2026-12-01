// What layouts and steps need from Docker. packages/runtime implements it by running `docker compose`
// with a minimal environment, never with a flag that answers a Compose prompt (PLAN.md section 6.3).

// Everything needed to run Compose for one project. A layout renders these. Every path is absolute.
export interface ComposeProject {
  project: string;
  // The upstream folder, read-only. Relative paths in upstream files resolve against it.
  projectDirectory: string;
  // Where the layout's generated files are written. The driver itself does not use it.
  dir: string;
  // Upstream compose files in order, then the generated overlay.
  files: string[];
  envFiles: string[];
  // Profiles enabled for `up`. `allProfiles` is used for `stop` and `down`, so nothing is left behind.
  profiles: string[];
  allProfiles: string[];
  // The only variables Compose sees on top of a minimal environment. It may not set COMPOSE_*
  // variables or the Docker connection variables: COMPOSE_REMOVE_ORPHANS, for example, would act
  // like a flag Sandtable never passes.
  env: Record<string, string>;
}

export interface ContainerRun {
  name: string;
  service: string;
  // Containers are found by label, never by name: a Compose client killed mid-recreate can leave
  // one under a temporary name (spike, F15).
  id: string;
  state: string;
  exitCode: number;
  startedAt: string;
  health: "healthy" | "unhealthy" | "starting" | null;
}

export interface ContainerStats {
  name: string;
  // Null when Docker could not measure the container (`docker stats` prints "--" for it), which
  // status shows as unknown, never as 0.
  memoryMiB: number | null;
  limitMiB: number | null;
}

// A Compose project found by the label Compose puts on everything it creates, so a container left
// under a temporary name by a Compose client killed mid-recreate is found too (spike, F15).
export interface DiscoveredContainer extends ContainerRun {
  // Every label on the container: Compose's and Sandtable's own, such as the instance id.
  labels: Record<string, string>;
}

export interface DiscoveredProject {
  project: string;
  containers: DiscoveredContainer[];
  networks: string[];
  volumes: string[];
}

export interface PreflightResult {
  ok: boolean;
  dockerMiB: number;
  availableMiB: number;
  neededMiB: number;
  busyPorts: number[];
  problems: string[];
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

// Every driver call can be cancelled, and has a default timeout a caller may shorten, so a step's
// cancel signal and deadline reach its Docker calls.
export interface CallOptions {
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
}

export interface PreflightInput {
  neededMiB: number;
  ports: number[];
  minCompose: string;
  // Projects whose running containers count as available memory because the change replaces them,
  // such as the network's own hosts when a change restarts them.
  excludeProjects?: string[] | undefined;
}

export interface RuntimeDriver {
  preflight(input: PreflightInput, options?: CallOptions): Promise<PreflightResult>;
  // `docker compose config` as JSON. Checked against the unit rules before every start.
  mergedConfig(project: ComposeProject, options?: CallOptions): Promise<unknown>;
  up(project: ComposeProject, options?: { services?: string[] | undefined } & CallOptions): Promise<void>;
  stop(project: ComposeProject, options?: CallOptions): Promise<void>;
  // Destructive with `volumes: true`. Only an approved step may ask for it.
  down(project: ComposeProject, options: { volumes: boolean } & CallOptions): Promise<void>;
  snapshot(project: string, options?: CallOptions): Promise<ContainerRun[]>;
  stats(project: string, options?: CallOptions): Promise<ContainerStats[]>;
  exec(container: string, argv: string[], options?: CallOptions): Promise<ExecResult>;
  logs(container: string, options: { since?: string | undefined; tail?: number | undefined } & CallOptions): Promise<string[]>;
  // Image reference to the digest of the local copy, for the lock. Null when the image is not
  // pulled.
  imageDigests(images: string[], options?: CallOptions): Promise<Record<string, string | null>>;
  // Free space, in MiB, on the disk Docker keeps images, containers, and volumes on, read inside a
  // throwaway container of `image` that is already on this machine (never pulled). On Docker Desktop
  // that is its virtual disk, whose free space the host's does not show. Null when it cannot be
  // read, such as when the image is not here: then nothing is known. Optional: a driver without it
  // checks nothing.
  freeDiskMiB?(image: string, options?: CallOptions): Promise<number | null>;
  // Every Compose project whose name starts with `prefix`, found by label, with its containers and
  // their labels, its networks, and its volumes. Used to refuse a plan that would take over another
  // network's project, and by `gc` to list leftovers.
  listProjects(prefix: string, options?: CallOptions): Promise<DiscoveredProject[]>;
}

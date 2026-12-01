// @sandtable/runtime: the RuntimeDriver over the docker CLI, pre-flight, discovery by label,
// and the cache of upstream files a stack pins. See README.md.

export {
  createComposeDriver,
  DEFAULT_PROJECT_PREFIX,
  type ComposeDriver,
  type ComposeDriverOptions,
  type ExecOptions,
  type LogsOptions,
  type MergedConfig,
} from "./compose.ts";
export { DEFAULT_TIMEOUTS, FORBIDDEN_COMPOSE_FLAGS, type CallOptions, type Timeouts } from "./cli.ts";
export {
  createProcessRunner,
  DockerError,
  formatCommand,
  minimalEnv,
  PASSED_VARIABLES,
  type DockerErrorReason,
  type RunOptions,
  type RunResult,
  type Runner,
} from "./run.ts";
export { listPorts, probeLoopbackPort, type PortProbe, type PortStatus, type PreflightInput } from "./preflight.ts";
export type { DiscoveredContainer, DiscoveredProject } from "./discovery.ts";
export { compareVersions, parseVersion, splitLogLine, toMiB } from "./parse.ts";
export { frozenDefinitionChanges, type FrozenChange } from "./frozen.ts";
export {
  checkStackFiles,
  ensureStackFiles,
  stackCacheDir,
  upstreamFileUrl,
  type EnsureStackFilesOptions,
  type Fetch,
  type FetchResponse,
  type StackFileCheck,
  type StackFileStatus,
  type StackFilesResult,
} from "./stack-cache.ts";
export { checkProtoFiles, ensureProtoFiles, PROTO_CONTAINER_LABEL, protoCacheDir, type ProtoFilesOptions, type ProtoFilesResult } from "./protos.ts";

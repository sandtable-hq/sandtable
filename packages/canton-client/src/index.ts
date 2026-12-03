// @sandtable/canton-client: the only code in the repository that speaks Canton and Splice wire
// formats. Everything it returns is a type from @sandtable/model, and every failure is a
// NodeError. See README.md for the conventions adapter files follow.

export { createNodeAccess, DEFAULT_ADMIN_IDLE_MS, DEFAULT_LONG_TIMEOUT_MS, DEFAULT_TIMEOUT_MS, type NodeAccessOptions } from "./access.ts";
export type { AdminProtoSource } from "./admin/protos.ts";
export { LOCALNET_AUDIENCE, LOCALNET_SECRET, signToken, type TokenOptions } from "./tokens.ts";
export type { FetchFn } from "./transport.ts";
export { readDsoTraffic, readScanTraffic, scanApiBase, type ScanTraffic } from "./splice/scan-dso.ts";

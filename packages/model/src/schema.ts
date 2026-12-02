// JSON Schemas for `sandtable.json` and `sandtable.app.json`, so editors can validate and complete
// them. Generated from the zod schemas and committed under schema/. Rules that span fields or files,
// such as "names are unique across the files", are only checked by resolveNetwork.

import { z } from "zod";
import { AppFileShape, NetworkFileShape } from "./spec-v2.ts";

export const NETWORK_SCHEMA_ID = "https://sandtable.local/schema/sandtable-network-v2.json";
export const APP_SCHEMA_ID = "https://sandtable.local/schema/sandtable-app-v1.json";

// The network spec of PLAN.md v6: sandtable.json at sandtable/v2.
export function networkFileJsonSchema(): Record<string, unknown> {
  const generated = z.toJSONSchema(NetworkFileShape, { io: "input", target: "draft-2020-12" }) as Record<string, unknown>;
  return { ...generated, $id: NETWORK_SCHEMA_ID, title: "Sandtable network spec, sandtable/v2" };
}

// An app spec of PLAN.md v6: sandtable.app.json at sandtable-app/v1.
export function appFileJsonSchema(): Record<string, unknown> {
  const generated = z.toJSONSchema(AppFileShape, { io: "input", target: "draft-2020-12" }) as Record<string, unknown>;
  return { ...generated, $id: APP_SCHEMA_ID, title: "Sandtable app spec, sandtable-app/v1" };
}

// Every schema with the file it is committed as, under packages/model/schema.
export const JSON_SCHEMAS: readonly { file: string; schema: () => Record<string, unknown> }[] = [
  { file: "sandtable-network-v2.json", schema: networkFileJsonSchema },
  { file: "sandtable-app-v1.json", schema: appFileJsonSchema },
];

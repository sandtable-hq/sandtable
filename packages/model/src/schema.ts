// JSON Schema for `sandtable.json`, so editors can validate and complete a spec. Generated from the
// zod schema and committed as schema/sandtable-spec-v1.json. Rules that span fields, such as "one
// sv unit", are only checked by parseSpec.

import { z } from "zod";
import { NetworkSpecShape } from "./spec.ts";

export const SPEC_SCHEMA_ID = "https://sandtable.local/schema/sandtable-spec-v1.json";

export function specJsonSchema(): Record<string, unknown> {
  const generated = z.toJSONSchema(NetworkSpecShape, { io: "input", target: "draft-2020-12" }) as Record<string, unknown>;
  return { ...generated, $id: SPEC_SCHEMA_ID, title: "Sandtable network spec, sandtable/v1" };
}

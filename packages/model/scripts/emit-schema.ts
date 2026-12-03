// Writes the JSON Schemas under schema/ from the zod schemas: the network spec, the app spec, and the workflow spec. A
// test fails when a committed file is out of date, so run this after changing spec.ts, spec-v2.ts, or workflow.ts:
//
//   npm run schema -w @sandtable/model

import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { JSON_SCHEMAS } from "../src/schema.ts";

for (const { file, schema } of JSON_SCHEMAS) {
  const target = fileURLToPath(new URL(`../schema/${file}`, import.meta.url));
  await writeFile(target, JSON.stringify(schema(), null, 2) + "\n");
  console.log(`wrote ${target}`);
}

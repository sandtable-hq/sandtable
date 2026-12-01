// Writes schema/sandtable-spec-v1.json from the zod schema. A test fails when the committed file
// is out of date, so run this after changing spec.ts:
//
//   npm run schema -w @sandtable/model

import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { specJsonSchema } from "../src/schema.ts";

const target = fileURLToPath(new URL("../schema/sandtable-spec-v1.json", import.meta.url));
await writeFile(target, JSON.stringify(specJsonSchema(), null, 2) + "\n");
console.log(`wrote ${target}`);

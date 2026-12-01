// Qualification records, `stacks/<id>.qualification.json` (PLAN.md section 16), as the harness
// writes them and tests build them. Errors name the capability and field that are wrong.

import { CAPABILITIES, QualificationResultSchema, type Capability, type QualificationResult } from "@sandtable/model";

export type { QualificationResult };

export interface QualificationFile {
  stack: string;
  results: Partial<Record<Capability, QualificationResult>>;
}

const entrySchema = QualificationResultSchema;

export function parseQualificationFile(input: unknown): QualificationFile {
  if (typeof input !== "object" || input === null) throw new Error("a qualification record is an object");
  const { stack, results, ...rest } = input as { stack?: unknown; results?: unknown };
  const extra = Object.keys(rest);
  if (extra.length > 0) throw new Error(`unknown fields in a qualification record: ${extra.join(", ")}`);
  if (typeof stack !== "string" || stack === "") throw new Error("a qualification record names its stack");
  if (typeof results !== "object" || results === null || Array.isArray(results)) throw new Error("results is an object keyed by capability");
  const parsed: QualificationFile = { stack, results: {} };
  for (const [key, value] of Object.entries(results)) {
    if (!(CAPABILITIES as readonly string[]).includes(key)) throw new Error(`"${key}" is not a capability. Capabilities: ${CAPABILITIES.join(", ")}`);
    const entry = entrySchema.safeParse(value);
    if (!entry.success) throw new Error(`results.${key}: ${entry.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ")}`);
    parsed.results[key as Capability] = entry.data;
  }
  return parsed;
}

// The record with one capability's result replaced.
export function withResult(file: QualificationFile, capability: Capability, result: QualificationResult): QualificationFile {
  return parseQualificationFile({ stack: file.stack, results: { ...file.results, [capability]: result } });
}

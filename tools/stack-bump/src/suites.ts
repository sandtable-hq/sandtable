// The qualification suites to run for a new stack: every folder under e2e/ with `*.qual.ts` files,
// as `npm run qualify` finds them (e2e/README.md). stack-bump lists them and never runs them, because
// they need Docker and a real network.

import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { CAPABILITIES } from "@sandtable/model";
import { compareText } from "./upstream.ts";

export interface SuitePlan {
  // Suites in the order to run them: capabilities in the model's order, then the others by name.
  suites: { name: string; capability: boolean }[];
  // Capabilities with no suite yet. The stack stays unqualified for them.
  missing: string[];
}

const NOT_SUITES = new Set(["harness", "spike"]);

export async function qualificationSuites(e2eDir: string): Promise<SuitePlan> {
  let entries: { name: string; isDirectory(): boolean }[];
  try {
    entries = await readdir(e2eDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { suites: [], missing: [...CAPABILITIES] };
    throw error;
  }
  const names: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || NOT_SUITES.has(entry.name) || !/^[A-Za-z][\w-]*$/.test(entry.name)) continue;
    const files = await readdir(join(e2eDir, entry.name));
    if (files.some((file) => file.endsWith(".qual.ts"))) names.push(entry.name);
  }
  const capabilities: readonly string[] = CAPABILITIES;
  const suites = [
    ...capabilities.filter((name) => names.includes(name)).map((name) => ({ name, capability: true })),
    ...names
      .filter((name) => !capabilities.includes(name))
      .sort(compareText)
      .map((name) => ({ name, capability: false })),
  ];
  return { suites, missing: capabilities.filter((name) => !names.includes(name)) };
}

export function qualifyCommand(suite: string, stackId: string): string {
  return `npm run qualify -- ${suite} --stack ${stackId}`;
}

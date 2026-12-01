// Which steps a run takes: all of them, or those named with --only, less those named with --skip, or
// with --resume the ones the latest run did not pass. A step whose requirement (such as prepare for
// the privacy DAR) is not selected gets it added, unless it was skipped by name or already passed.

import type { Step } from "./steps.ts";

// "e15,lifecycle" and repeated flags, as one list of lowercase ids.
export function parseIds(values: readonly string[] | undefined): string[] {
  return (values ?? [])
    .flatMap((value) => value.split(","))
    .map((id) => id.trim().toLowerCase())
    .filter((id) => id !== "");
}

export interface Selection {
  steps: Step[];
  // Requirements added, as "prepare (for privacy)".
  added: string[];
  problems: string[];
}

export interface SelectInput {
  only: readonly string[];
  skip: readonly string[];
  // With --resume: the steps the latest run planned, and those of them that passed.
  resume: { planned: readonly string[]; passed: ReadonlySet<string> } | null;
}

export function selectSteps(all: readonly Step[], input: SelectInput): Selection {
  const known = new Set(all.map((step) => step.id));
  const problems: string[] = [];
  for (const id of [...input.only, ...input.skip]) {
    if (!known.has(id)) problems.push(`There is no step "${id}". Steps: ${all.map((step) => step.id).join(", ")}`);
  }
  if (problems.length > 0) return { steps: [], added: [], problems };

  let chosen = new Set(all.map((step) => step.id));
  if (input.resume !== null) {
    const planned = new Set(input.resume.planned);
    chosen = new Set([...chosen].filter((id) => planned.has(id) && !input.resume?.passed.has(id)));
  }
  if (input.only.length > 0) chosen = new Set([...chosen].filter((id) => input.only.includes(id)));
  for (const id of input.skip) chosen.delete(id);

  const added: string[] = [];
  const passed = input.resume?.passed ?? new Set<string>();
  for (const step of all) {
    if (!chosen.has(step.id)) continue;
    for (const required of step.requires) {
      if (chosen.has(required) || input.skip.includes(required) || passed.has(required)) continue;
      chosen.add(required);
      added.push(`${required} (for ${step.id})`);
    }
  }
  return { steps: all.filter((step) => chosen.has(step.id)), added, problems };
}

// Checks a workflow spec's template, interface, and choice names against the packages of the
// network's DARs, and suggests the closest names they do have: most specs are written by agents,
// and a precise answer is what lets one fix its file. Pure, so it is tested without a DAR.

import { workflowFileName, type DamlPackage, type Problem, type WorkflowDef, type WorkflowExercise } from "@sandtable/model";

interface Entity {
  kind: "template" | "interface";
  choices: Set<string>;
}

/** Every template and interface by package name, then by `Module:Entity`. Versions of a package share a name: the spec names any of them. */
export interface PackageIndex {
  packages: ReadonlyMap<string, ReadonlyMap<string, Entity>>;
}

export function indexPackages(packages: readonly DamlPackage[]): PackageIndex {
  const index = new Map<string, Map<string, Entity>>();
  for (const pkg of packages) {
    if (pkg.name === null) continue;
    const entities = index.get(pkg.name) ?? new Map<string, Entity>();
    index.set(pkg.name, entities);
    const add = (name: string, kind: Entity["kind"], choices: readonly { name: string }[]) => {
      const entity = entities.get(name) ?? { kind, choices: new Set<string>() };
      for (const choice of choices) entity.choices.add(choice.name);
      entities.set(name, entity);
    };
    for (const module of pkg.modules) {
      for (const template of module.templates) add(`${module.name}:${template.name}`, "template", template.choices);
      for (const face of module.interfaces) add(`${module.name}:${face.name}`, "interface", face.choices);
    }
  }
  return { packages: index };
}

/** `#pkg:Module:Entity` as its package name and `Module:Entity`. The model checked how it is written. */
export function splitDamlRef(ref: string): { pkg: string; entity: string } {
  const body = ref.slice(1);
  const at = body.indexOf(":");
  return { pkg: body.slice(0, at), entity: body.slice(at + 1) };
}

/** Every name of `workflow` the packages lack, each with its path in the file. */
export function nameProblems(workflow: WorkflowDef, index: PackageIndex): Problem[] {
  const file = workflowFileName(workflow.source);
  const problems: Problem[] = [];

  const entity = (ref: string, kind: Entity["kind"], path: string): Entity | null => {
    const { pkg, entity: name } = splitDamlRef(ref);
    const entities = index.packages.get(pkg);
    if (entities === undefined) {
      problems.push({ file, path, message: `no DAR on the network holds the package ${pkg}${suggest(pkg, [...index.packages.keys()])}` });
      return null;
    }
    const found = entities.get(name);
    if (found === undefined) {
      const same = [...entities].filter(([, item]) => item.kind === kind).map(([key]) => key);
      problems.push({ file, path, message: `${pkg} has no ${kind} ${name}${suggest(name, same)}` });
      return null;
    }
    if (found.kind !== kind) {
      problems.push({ file, path, message: `${name} is ${found.kind === "template" ? "a template" : "an interface"} of ${pkg}: name it as "${found.kind}"` });
      return null;
    }
    return found;
  };

  const exercise = (value: WorkflowExercise | undefined, path: string) => {
    if (value === undefined) return;
    const target =
      value.template !== undefined
        ? entity(value.template, "template", `${path}.template`)
        : value.interface !== undefined
          ? entity(value.interface, "interface", `${path}.interface`)
          : null;
    if (target === null || target.choices.has(value.choice)) return;
    const choices = [...target.choices].sort();
    problems.push({
      file,
      path: `${path}.choice`,
      message: `${value.template ?? value.interface ?? ""} has no choice ${value.choice}${choices.length <= 8 ? `; its choices are ${choices.join(", ") || "none"}` : suggest(value.choice, choices)}`,
    });
  };

  workflow.steps.forEach((step, i) => {
    const at = `steps.${i}`;
    if (step.create !== undefined) entity(step.create.template, "template", `${at}.create.template`);
    exercise(step.exercise, `${at}.exercise`);
    step.inside?.forEach((leg, n) => {
      if (leg.create !== undefined) entity(leg.create.template, "template", `${at}.inside.${n}.create.template`);
      exercise(leg.exercise, `${at}.inside.${n}.exercise`);
    });
    step.reachedBy?.forEach((reach, n) => exercise(reach.exercise, `${at}.reachedBy.${n}.exercise`));
  });
  workflow.runs?.keys.forEach((key, i) => {
    if (key.template !== undefined) entity(key.template, "template", `runs.keys.${i}.template`);
    if (key.interface !== undefined) entity(key.interface, "interface", `runs.keys.${i}.interface`);
  });
  return problems;
}

/** ": did you mean A or B?" for the names closest to `name`, or nothing when none is close. */
function suggest(name: string, names: readonly string[]): string {
  const limit = Math.max(3, Math.floor(name.length / 3));
  const close = names
    .map((candidate) => ({ candidate, distance: distance(name.toLowerCase(), candidate.toLowerCase()) }))
    .filter((item) => item.distance <= limit)
    .sort((a, b) => a.distance - b.distance || a.candidate.localeCompare(b.candidate))
    .slice(0, 3)
    .map((item) => item.candidate);
  if (close.length === 0) return "";
  return `: did you mean ${close.length === 1 ? close[0] : `${close.slice(0, -1).join(", ")} or ${close[close.length - 1]}`}?`;
}

/** The edits that turn one string into the other. */
export function distance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current.push(Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1)));
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

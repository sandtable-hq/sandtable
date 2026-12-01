// Network and volume definitions are frozen for the life of a network (PLAN.md section 6.3):
// Compose recreates a network or volume whose definition changed, and recreating a volume deletes
// its data. A layout compares the merged config it is about to apply with the one last applied,
// before every `up`, and treats any change reported here as a destructive step.

export interface FrozenChange {
  section: "networks" | "volumes";
  key: string;
  change: "added" | "removed" | "changed";
}

// Added and removed entries are reported too. Compose leaves a removed one in place and creates an
// added one, so neither loses data, but both mean the network's definition moved.
export function frozenDefinitionChanges(applied: unknown, next: unknown): FrozenChange[] {
  const changes: FrozenChange[] = [];
  for (const section of ["networks", "volumes"] as const) {
    const before = sectionOf(applied, section);
    const after = sectionOf(next, section);
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    for (const key of keys) {
      if (!(key in after)) changes.push({ section, key, change: "removed" });
      else if (!(key in before)) changes.push({ section, key, change: "added" });
      else if (canonical(before[key]) !== canonical(after[key])) changes.push({ section, key, change: "changed" });
    }
  }
  return changes;
}

function sectionOf(config: unknown, section: string): Record<string, unknown> {
  if (typeof config !== "object" || config === null) throw new Error("a merged Compose config is a JSON object");
  const value = (config as Record<string, unknown>)[section];
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new Error(`${section} in a merged Compose config is an object`);
  return value as Record<string, unknown>;
}

// JSON with object keys sorted, so key order does not count as a change.
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    typeof item === "object" && item !== null && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
}

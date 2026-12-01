// Template references, as a person writes them in a URL or on the command line, and matching them
// against the template ids the Ledger API reports. Pure.
//
// The Ledger API reports a template as "<package id>:<module>:<entity>". A person names one as
// "<module>:<entity>" (any package), "#<package name>:<module>:<entity>" (every version of a package,
// as the JSON Ledger API takes it), or the full id.

export type PackagePart = { kind: "any" } | { kind: "id"; id: string } | { kind: "name"; name: string };

export interface TemplateRef {
  // As written, trimmed.
  text: string;
  package: PackagePart;
  // Dotted module name, such as "Trade.Dvp".
  module: string;
  entity: string;
}

const NAME_PART = /^[A-Za-z_][A-Za-z0-9_']*(?:\.[A-Za-z_][A-Za-z0-9_']*)*$/;
const PACKAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
// A package id is a hash in hex. Any word is accepted, so ids made up in tests and fixtures work.
const PACKAGE_ID = /^[A-Za-z0-9_-]+$/;

// Null when the text is not a template reference.
export function parseTemplateRef(text: string): TemplateRef | null {
  const trimmed = text.trim();
  const parts = trimmed.split(":");
  let pkg: PackagePart;
  let module: string | undefined;
  let entity: string | undefined;
  if (parts.length === 2) {
    pkg = { kind: "any" };
    [module, entity] = parts;
  } else if (parts.length === 3) {
    const [head, m, e] = parts as [string, string, string];
    module = m;
    entity = e;
    if (head.startsWith("#")) {
      const name = head.slice(1);
      if (!PACKAGE_NAME.test(name)) return null;
      pkg = { kind: "name", name };
    } else {
      if (!PACKAGE_ID.test(head)) return null;
      pkg = { kind: "id", id: head };
    }
  } else {
    return null;
  }
  if (module === undefined || entity === undefined || !NAME_PART.test(module) || !NAME_PART.test(entity)) return null;
  return { text: trimmed, package: pkg, module, entity };
}

// A template id the Ledger API reported, split. Null when it does not have three parts.
export function splitTemplateId(templateId: string): { package: string; module: string; entity: string } | null {
  const parts = templateId.split(":");
  if (parts.length !== 3) return null;
  const [pkg, module, entity] = parts as [string, string, string];
  return { package: pkg, module, entity };
}

// A reference whose package name, if it has one, was resolved against the packages a node lists:
// the ids of every version of that package. Null package ids: any package.
export interface ResolvedTemplateRef {
  text: string;
  module: string;
  entity: string;
  packageIds: string[] | null;
  // For a reference by package name: the name, so a template id written with the name also matches.
  packageName: string | null;
}

export function resolveTemplateRef(ref: TemplateRef, packages: readonly { packageId: string; name: string | null }[] | null): ResolvedTemplateRef {
  const base = { text: ref.text, module: ref.module, entity: ref.entity };
  switch (ref.package.kind) {
    case "any":
      return { ...base, packageIds: null, packageName: null };
    case "id":
      return { ...base, packageIds: [ref.package.id], packageName: null };
    case "name": {
      const name = ref.package.name;
      const ids = (packages ?? []).filter((pkg) => pkg.name === name).map((pkg) => pkg.packageId);
      return { ...base, packageIds: ids, packageName: name };
    }
  }
}

// Whether a reference needs the node's package list to be matched: only one by package name.
export function needsPackageNames(ref: TemplateRef): boolean {
  return ref.package.kind === "name";
}

export function templateMatches(ref: ResolvedTemplateRef, templateId: string): boolean {
  const id = splitTemplateId(templateId);
  if (id === null || id.module !== ref.module || id.entity !== ref.entity) return false;
  if (ref.packageIds === null) return true;
  if (ref.packageName !== null && id.package === `#${ref.packageName}`) return true;
  return ref.packageIds.includes(id.package);
}

// Whether two template ids name the same template in any version of its package: the same module
// and entity. Used to narrow a search, never to decide what something is.
export function sameTemplateName(a: string, b: string): boolean {
  const x = splitTemplateId(a);
  const y = splitTemplateId(b);
  return x !== null && y !== null && x.module === y.module && x.entity === y.entity;
}

// "<package id>:<module>:<name>": the key of a data type, template, or interface.
export function typeKey(name: { packageId: string; module: string; name: string }): string {
  return `${name.packageId}:${name.module}:${name.name}`;
}

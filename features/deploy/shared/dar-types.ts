// What the deploy routes answer about a DAR's types, for the command form: the templates and
// interfaces of one package, and every data type their fields, choice arguments, and results reach,
// across the DAR's packages. Built from the DarContents that packages/dar reads. Pure: no Node or
// browser imports.

import type {
  DamlChoice,
  DamlDataType,
  DamlInterface,
  DamlPackage,
  DamlPartyFields,
  DamlProblem,
  DamlTemplate,
  DamlType,
  DamlTypeName,
  DarContents,
} from "@sandtable/model";
import { formFor, lookupIn, typeKey, type FormNode } from "./daml-forms.ts";

export interface DarSource {
  sha256: string;
  fileName: string;
  // "store": uploaded through Sandtable. "spec": named in the spec's seed.
  origin: "store" | "spec";
}

export interface DamlTemplateEntry extends DamlTemplate {
  module: string;
  packageId: string;
  // "#<package name>:<module>:<template>", as the JSON Ledger API takes it.
  templateId: string;
}

export interface DamlInterfaceEntry extends DamlInterface {
  module: string;
  packageId: string;
  // "#<package name>:<module>:<interface>". Exercising an interface choice names the interface.
  interfaceId: string;
}

export interface DamlTypesView {
  source: DarSource;
  // How completely the DAR was read, from packages/dar's classifyDar.
  outcome: { status: "full" | "partial" | "none"; reasons: string[] };
  dar: { name: string | null; sdkVersion: string | null; mainPackageId: string | null };
  package: { packageId: string; name: string | null; version: string | null; lfVersion: string; problems: DamlProblem[] };
  templates: DamlTemplateEntry[];
  interfaces: DamlInterfaceEntry[];
  // Interfaces of other packages that this package's templates implement.
  implemented: DamlInterfaceEntry[];
  // Every data type the above reach, by typeKey.
  dataTypes: Record<string, DamlDataType>;
}

export type DamlTypesResponse =
  | ({ status: "read" } & DamlTypesView)
  // The DAR could not be read now: its file, or the Daml-LF protos, are not available. Nothing is
  // said about what it holds.
  | { status: "unknown"; source: DarSource | null; reason: string };

// The id the JSON Ledger API takes for a template or interface: by package name when the package
// names itself, by package id otherwise.
export function entityId(name: DamlTypeName, packageNames: ReadonlyMap<string, string | null>): string {
  const packageName = packageNames.get(name.packageId) ?? null;
  return `${packageName === null ? name.packageId : `#${packageName}`}:${name.module}:${name.name}`;
}

function decodedPackages(contents: DarContents): DamlPackage[] {
  return contents.archives.flatMap((archive) => (archive.status === "decoded" ? [archive.package] : []));
}

// Every type constructor a type mentions.
function namesIn(type: DamlType, into: DamlTypeName[]): void {
  switch (type.kind) {
    case "con":
      into.push(type.name);
      for (const arg of type.args) namesIn(arg, into);
      return;
    case "contractId":
      // What a contract id points to is not a value in the form, so its definition is not needed.
      return;
    case "list":
    case "optional":
    case "textMap":
      namesIn(type.of, into);
      return;
    case "genMap":
      namesIn(type.key, into);
      namesIn(type.value, into);
      return;
    default:
      return;
  }
}

function choiceTypes(choices: readonly DamlChoice[]): DamlType[] {
  return choices.flatMap((choice) => [choice.argument, choice.result]);
}

// The templates and interfaces of `packageId`, with every data type they reach. Null when the DAR
// holds no decoded package with that id.
export function typesView(contents: DarContents, packageId: string, source: DarSource, outcome: DamlTypesView["outcome"]): DamlTypesView | null {
  const packages = decodedPackages(contents);
  const pkg = packages.find((candidate) => candidate.packageId === packageId);
  if (pkg === undefined) return null;
  const packageNames = new Map(packages.map((candidate) => [candidate.packageId, candidate.name]));
  const definitions = new Map<string, DamlDataType>();
  const interfaces = new Map<string, DamlInterfaceEntry>();
  for (const candidate of packages)
    for (const mod of candidate.modules) {
      for (const dataType of mod.dataTypes) definitions.set(typeKey({ packageId: candidate.packageId, module: mod.name, name: dataType.name }), dataType);
      for (const iface of mod.interfaces) {
        const name = { packageId: candidate.packageId, module: mod.name, name: iface.name };
        interfaces.set(typeKey(name), { ...iface, module: mod.name, packageId: candidate.packageId, interfaceId: entityId(name, packageNames) });
      }
    }

  const templates: DamlTemplateEntry[] = pkg.modules.flatMap((mod) =>
    mod.templates.map((template) => ({
      ...template,
      module: mod.name,
      packageId,
      templateId: entityId({ packageId, module: mod.name, name: template.name }, packageNames),
    })),
  );
  const own = pkg.modules.flatMap((mod) => mod.interfaces.map((iface) => interfaces.get(typeKey({ packageId, module: mod.name, name: iface.name }))));
  const ownInterfaces = own.filter((entry): entry is DamlInterfaceEntry => entry !== undefined);
  const implementedKeys = new Set(templates.flatMap((template) => template.implements.map(typeKey)));
  const implemented = [...implementedKeys].flatMap((key) => {
    const entry = interfaces.get(key);
    return entry === undefined || entry.packageId === packageId ? [] : [entry];
  });

  // The closure: every data type reachable from the templates' records, keys, and choices, and the
  // interfaces' views and choices.
  const roots: DamlTypeName[] = [];
  for (const template of templates) {
    roots.push({ packageId, module: template.module, name: template.name });
    for (const type of [...(template.key === null ? [] : [template.key]), ...choiceTypes(template.choices)]) namesIn(type, roots);
  }
  for (const iface of [...ownInterfaces, ...implemented]) for (const type of [iface.view, ...choiceTypes(iface.choices)]) namesIn(type, roots);
  const dataTypes: Record<string, DamlDataType> = {};
  const pending = [...roots];
  while (pending.length > 0) {
    const name = pending.pop() as DamlTypeName;
    const key = typeKey(name);
    if (Object.hasOwn(dataTypes, key)) continue;
    const definition = definitions.get(key);
    if (definition === undefined) continue;
    dataTypes[key] = definition;
    if (definition.kind === "enum") continue;
    for (const field of definition.kind === "record" ? definition.fields : definition.constructors) namesIn(field.type, pending);
  }

  return {
    source,
    outcome,
    dar: { name: contents.name, sdkVersion: contents.sdkVersion, mainPackageId: contents.mainPackageId },
    package: { packageId, name: pkg.name, version: pkg.version, lfVersion: pkg.lfVersion, problems: pkg.problems },
    templates,
    interfaces: ownInterfaces,
    implemented,
    dataTypes,
  };
}

// Every package id a DAR holds, decoded or not.
export function packageIdsOf(contents: DarContents): string[] {
  return contents.archives.flatMap((archive) => {
    const id = archive.status === "decoded" ? archive.package.packageId : archive.packageId;
    return id === null ? [] : [id];
  });
}

// ---------------------------------------------------------------------------------------------
// What the command form offers

export interface CommandTarget {
  kind: "template" | "interface";
  // The id the command names: "#<package name>:<module>:<entity>".
  id: string;
  name: DamlTypeName;
  // "<module>:<entity>".
  label: string;
  choices: DamlChoice[];
  // A template's signatories, to say who must act. Null for an interface.
  signatories: DamlPartyFields | null;
}

// Templates to create, or templates and interfaces to exercise a choice on.
export function commandTargets(view: DamlTypesView, mode: "create" | "exercise"): CommandTarget[] {
  const templates = view.templates.map((template): CommandTarget => ({
    kind: "template",
    id: template.templateId,
    name: { packageId: template.packageId, module: template.module, name: template.name },
    label: `${template.module}:${template.name}`,
    choices: template.choices,
    signatories: template.signatories,
  }));
  if (mode === "create") return templates;
  const interfaces = [...view.interfaces, ...view.implemented].map((iface): CommandTarget => ({
    kind: "interface",
    id: iface.interfaceId,
    name: { packageId: iface.packageId, module: iface.module, name: iface.name },
    label: `${iface.module}:${iface.name}`,
    choices: iface.choices,
    signatories: null,
  }));
  return [...templates, ...interfaces];
}

// The target a typed template id names: by the same id, or by module and entity with the package
// given by its id instead of its name, as the ledger reports created contracts.
export function findTarget(targets: readonly CommandTarget[], templateId: string): CommandTarget | undefined {
  const trimmed = templateId.trim();
  const exact = targets.find((target) => target.id === trimmed);
  if (exact !== undefined) return exact;
  const parts = trimmed.split(":");
  if (parts.length !== 3) return undefined;
  const [pkg, module, entity] = parts;
  return targets.find(
    (target) => target.name.module === module && target.name.name === entity && (target.name.packageId === pkg || target.id.startsWith(`${pkg}:`)),
  );
}

// The form for a command's arguments: the template's record to create it, or the choice's argument
// to exercise it. A reason instead when the DAR does not say.
export function argumentsForm(
  view: DamlTypesView,
  target: CommandTarget,
  mode: "create" | "exercise",
  choice: string,
): { node: FormNode } | { reason: string } {
  const lookup = lookupIn(view.dataTypes);
  if (mode === "create") {
    if (target.kind !== "template") return { reason: `${target.label} is an interface. Create a template that implements it` };
    return { node: formFor({ kind: "con", name: target.name, args: [] }, lookup) };
  }
  const found = target.choices.find((candidate) => candidate.name === choice.trim());
  if (found === undefined) return { reason: choice.trim() === "" ? "Choose a choice" : `${target.label} has no choice ${choice.trim()}` };
  return { node: formFor(found.argument, lookup) };
}

export function choiceLabel(choice: DamlChoice): string {
  return choice.consuming ? choice.name : `${choice.name} (nonconsuming)`;
}

// Who must act, from the fields a template's signatories are read from.
export function signatoriesText(target: CommandTarget): string | null {
  const parties = target.signatories;
  if (parties === null) return null;
  if (!parties.readable) return `Signatories could not be read from the DAR: ${parties.reason}`;
  if (parties.fields.length === 0) return "The DAR shows no field the signatories come from";
  return `Signatories come from ${parties.fields.length === 1 ? "the field" : "the fields"} ${parties.fields.join(", ")}. Act as ${parties.fields.length === 1 ? "that party" : "those parties"}`;
}

// The pure logic behind the deploy screens: form checks, the sentences that say what an action
// changes before it runs, and how answers are presented. Kept out of the components so it runs and
// is tested under Node, and so the CLI can use the same words.

import { USER_ID, type LedgerRight, type LedgerUpdate, type NetworkSnapshot, type PackageRef, type PlanStep } from "@sandtable/model";
import { formatBytes } from "./bytes.ts";
import {
  COMMAND_ID,
  hintOf,
  isAlias,
  isPartyId,
  jsonObjectOf,
  listOf,
  templateIdProblem,
  type AllocatePartyRequest,
  type CreateUserRequest,
  type SubmitRequest,
} from "./requests.ts";
import {
  MAX_DAR_BYTES,
  SANDTABLE_USER,
  type DarOnUnit,
  type DarRow,
  type DarUnitOutcome,
  type MainPackage,
  type PartyListResponse,
  type PartyRow,
  type SubmitResponse,
  type VettingOutcome,
} from "./types.ts";

export type Tone = "ok" | "busy" | "warn" | "danger" | "neutral" | "attention" | "unknown";
// The UI kit's status shapes, by name. shared/ cannot import packages/ui.
export type Glyph = "dot" | "ring" | "half" | "square" | "triangle" | "cross" | "diamond" | "spinner" | "question";

function plural(count: number, word: string, many = `${word}s`): string {
  return `${count} ${count === 1 ? word : many}`;
}

// "a", "a and b", "a, b, and c".
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
}

// A party id is long: "alice::1220" and 64 hex digits. Shown as "alice::1220ab…ef12".
export function shortId(id: string): string {
  const at = id.indexOf("::");
  if (at === -1) return id.length > 24 ? `${id.slice(0, 10)}…${id.slice(-6)}` : id;
  const namespace = id.slice(at + 2);
  return namespace.length > 14 ? `${id.slice(0, at)}::${namespace.slice(0, 8)}…${namespace.slice(-4)}` : id;
}

// How many characters of a party id to keep before the cut, so the hint and the start of the
// fingerprint stay readable: "alice::1220abab…abab". Ids without a hint keep ten.
export function partyIdHead(id: string, fingerprint = 8): number {
  const at = id.indexOf("::");
  return at === -1 ? 10 : at + 2 + fingerprint;
}

export function newCommandId(): string {
  return `st-deploy-${globalThis.crypto.randomUUID()}`;
}

// ---------------------------------------------------------------------------------------------
// Units

export interface UnitChoice {
  id: string;
  label: string;
  running: boolean;
}

// The validators of a network, for unit pickers. A validator that is not running stays in the list,
// marked, because a failed call to it is the honest answer.
export function validatorChoices(snapshot: NetworkSnapshot | undefined): UnitChoice[] {
  if (snapshot === undefined) return [];
  return snapshot.units
    .filter((unit) => unit.kind === "validator" && unit.inSpec)
    .map((unit) => {
      const running = unit.status === "running" || unit.status === "degraded";
      return { id: unit.id, running, label: running ? unit.id : `${unit.id} (${unit.status})` };
    });
}

// ---------------------------------------------------------------------------------------------
// DARs

export function darFileProblem(fileName: string, size: number): string | null {
  if (!fileName.toLowerCase().endsWith(".dar")) return `${fileName} is not a .dar file`;
  if (size === 0) return `${fileName} is empty`;
  if (size > MAX_DAR_BYTES) return `${fileName} is ${formatBytes(size)}. The largest DAR Sandtable takes is ${formatBytes(MAX_DAR_BYTES)}`;
  return null;
}

// What an upload does, stated before it runs.
export function describeUpload(fileName: string, size: number, units: readonly string[], vetAllPackages: boolean): string {
  const target = units.length === 0 ? "no validator yet" : joinNames(units);
  const vet = vetAllPackages ? " and vets every package in it on their synchronizers" : ", without vetting its packages";
  return `Uploads ${fileName} (${formatBytes(size)}) to ${target}${vet}. Nothing is interrupted, and the spec is not changed.`;
}

function mainPackageBasis(main: MainPackage): string {
  if (main.basis === "dar") return "read from the DAR";
  return main.basis === "file-name" ? "matched by file name" : main.basis === "only-new-package" ? "the one package the upload added" : "from the lock";
}

export function describeMainPackage(main: MainPackage | null): string {
  if (main === null) return "Main package not known";
  const name = main.name === null ? "" : `${main.name}${main.version === null ? "" : ` ${main.version}`}, `;
  return `${name}${shortId(main.packageId)} (${mainPackageBasis(main)})`;
}

// The line under a main package's id in the DAR list: how it was found, and its name when the file
// name does not already give it. A match by file name means the name and version are the file's.
export function mainPackageNote(main: MainPackage): string {
  const basis = mainPackageBasis(main);
  if (main.basis === "file-name" || main.name === null) return basis;
  return `${main.name}${main.version === null ? "" : ` ${main.version}`}, ${basis}`;
}

export function vettingLine(vetting: VettingOutcome[] | null, unknown: string | null): { tone: Tone; text: string } {
  if (vetting === null) return { tone: "unknown", text: `Vetting unknown: ${unknown ?? "not read"}` };
  if (vetting.length === 0) return { tone: "warn", text: "Not vetted on any synchronizer yet" };
  const parts = vetting.map((entry) => `${entry.vetted} of ${entry.of} vetted on ${shortId(entry.synchronizerId)}`);
  const complete = vetting.every((entry) => entry.vetted === entry.of);
  return { tone: complete ? "ok" : "warn", text: parts.join("; ") };
}

export function uploadOutcomeLine(outcome: DarUnitOutcome): { tone: Tone; title: string; word: string; detail: string } {
  if (outcome.outcome === "failed") {
    const code = outcome.code === null ? "" : ` (${outcome.code})`;
    const retry = outcome.mayHaveUploaded ? " The node may have taken it. Uploading again is safe." : "";
    const word = outcome.reason === "rejected" ? "rejected" : "failed";
    return { tone: "danger", title: `${outcome.unit}: ${word}`, word, detail: `${outcome.message}${code}.${retry}` };
  }
  const added =
    outcome.added === null
      ? "What it added is not known, because a package listing failed"
      : outcome.added.length === 0
        ? "The node already had every package in it"
        : `Added ${plural(outcome.added.length, "package")}: ${outcome.added.map((ref) => ref.name ?? shortId(ref.packageId)).join(", ")}`;
  const vetting = vettingLine(outcome.vetting, outcome.vettingUnknown);
  return { tone: vetting.tone === "ok" ? "ok" : vetting.tone, title: `${outcome.unit}: uploaded`, word: "uploaded", detail: `${added}. ${vetting.text}.` };
}

// One validator's cell in the DAR list. `node` and `spec` are the two facts as short words, for a
// compact pill and the line under it; `label` says both in one phrase.
export interface DarCellView {
  tone: Tone;
  glyph: Glyph;
  label: string;
  node: string;
  spec: string;
  title: string;
}

export function darCell(cell: DarOnUnit): DarCellView {
  const spec = cell.inSpec ? "in spec" : "not in spec";
  if (cell.onNode === "unknown")
    return { tone: "unknown", glyph: "question", label: `unknown, ${spec}`, node: "unknown", spec, title: cell.reason ?? "The node could not be asked" };
  if (cell.onNode === "yes")
    return {
      tone: cell.inSpec ? "ok" : "attention",
      glyph: "dot",
      label: `on node, ${spec}`,
      node: "on node",
      spec,
      title: cell.inSpec ? "Uploaded and in the spec" : "Uploaded, but the spec does not list it here",
    };
  return {
    tone: cell.inSpec ? "warn" : "neutral",
    glyph: cell.inSpec ? "triangle" : "ring",
    label: `not on node${cell.inSpec ? ", in spec" : ""}`,
    node: "not on node",
    spec,
    title: cell.inSpec ? "In the spec, but not uploaded yet. Applying the spec uploads it" : "Not uploaded here",
  };
}

// A DAR can be added to the spec when Sandtable stored it and a validator has it that the spec
// does not list for it.
export function darAdoptTargets(row: DarRow): string[] {
  if (row.stored === null) return [];
  return row.units.filter((cell) => cell.onNode === "yes" && !cell.inSpec).map((cell) => cell.unit);
}

// ---------------------------------------------------------------------------------------------
// Parties and users

export function aliasProblem(alias: string): string | null {
  if (alias.trim() === "") return "Give an alias";
  if (!isAlias(alias.trim())) return "An alias is 1 to 64 letters, digits, underscores, or hyphens, starting with a letter";
  return null;
}

export function allocationRequest(alias: string, unit: string): AllocatePartyRequest | null {
  if (aliasProblem(alias) !== null || unit === "") return null;
  return { alias: alias.trim(), on: unit };
}

export function describeAllocation(alias: string, unit: string): string {
  const name = alias.trim() === "" ? "the party" : `"${alias.trim()}"`;
  const where = unit === "" ? "the chosen validator" : unit;
  return `Allocates ${name} on ${where} with the alias as its hint, and lets ${SANDTABLE_USER} act as it. If ${where} already hosts a party with that hint, that party is used. The spec is not changed.`;
}

export interface PartySuggestion {
  // What a pick puts in the field.
  value: string;
  // What the suggestion shows beside the value.
  label: string;
}

// Aliased parties first, by alias, then the others by hint.
function byAlias(a: PartyRow, b: PartyRow): number {
  if ((a.alias === null) !== (b.alias === null)) return a.alias === null ? 1 : -1;
  return (a.alias ?? a.hint).localeCompare(b.alias ?? b.hint) || a.id.localeCompare(b.id);
}

// Parties to suggest in the command form, from the deploy feature's party list. `submitters`, for
// Act as and Read as: the parties the chosen validator hosts, by alias where they have one, since
// the daemon resolves aliases there. `arguments`, for Party fields in the arguments, which take only
// party ids: the validator's parties first, then those of the other validators, each labelled with
// its alias and, when it is elsewhere, where it is hosted. A validator that could not be read adds
// nothing, and any text can still be typed.
export function partySuggestions(list: PartyListResponse | undefined, unit: string, use: "submitters" | "arguments"): PartySuggestion[] {
  const units = list?.units ?? [];
  const rows = (only: (name: string) => boolean): PartyRow[] =>
    units.flatMap((entry) => (entry.status === "ok" && only(entry.unit) ? entry.parties : [])).sort(byAlias);
  if (use === "submitters")
    return rows((name) => name === unit).map((party) => ({ value: party.alias ?? party.id, label: party.alias === null ? "" : shortId(party.id) }));
  const local = rows((name) => name === unit).map((party) => ({ value: party.id, label: party.alias ?? party.hint }));
  const elsewhere = rows((name) => name !== unit).map((party) => ({ value: party.id, label: `${party.alias ?? party.hint} on ${party.unit}` }));
  return [...local, ...elsewhere];
}

// Suggestions for a comma-separated list as it is typed: each one completes the entry after the
// last comma and keeps the entries before it. Parties already in the list are not suggested again.
export function listSuggestions(text: string, suggestions: readonly PartySuggestion[]): PartySuggestion[] {
  const at = text.lastIndexOf(",");
  if (at === -1) return [...suggestions];
  const head = listOf(text.slice(0, at));
  const listed = new Set(head);
  const before = head.length === 0 ? "" : `${head.join(", ")}, `;
  return suggestions.filter((suggestion) => !listed.has(suggestion.value)).map((suggestion) => ({ ...suggestion, value: `${before}${suggestion.value}` }));
}

export function describeRight(right: LedgerRight): string {
  switch (right.kind) {
    case "actAs":
      return `act as ${shortId(right.party)}`;
    case "readAs":
      return `read as ${shortId(right.party)}`;
    case "executeAs":
      return `execute as ${shortId(right.party)}`;
    case "actAsAnyParty":
      return "act as any party";
    case "readAsAnyParty":
      return "read as any party";
    case "executeAsAnyParty":
      return "execute as any party";
    case "participantAdmin":
      return "participant admin";
    case "identityProviderAdmin":
      return "identity provider admin";
  }
}

export interface UserForm {
  id: string;
  unit: string;
  primaryParty: string;
  actAs: string;
  readAs: string;
}

export function checkUserForm(form: UserForm): { problems: Partial<Record<keyof UserForm, string>>; request: CreateUserRequest | null } {
  const problems: Partial<Record<keyof UserForm, string>> = {};
  const id = form.id.trim();
  if (id === "") problems.id = "Give a user id";
  else if (!USER_ID.test(id)) problems.id = "A user id is 1 to 128 lowercase letters, digits, or the characters @^$.!`-#+'~_|:";
  if (form.unit === "") problems.unit = "Choose a validator";
  const actAs = listOf(form.actAs);
  const readAs = listOf(form.readAs);
  if (Object.keys(problems).length > 0) return { problems, request: null };
  const request: CreateUserRequest = { id, on: form.unit };
  if (form.primaryParty.trim() !== "") request.primaryParty = form.primaryParty.trim();
  if (actAs.length > 0) request.actAs = actAs;
  if (readAs.length > 0) request.readAs = readAs;
  return { problems, request };
}

export function describeUserCreation(form: UserForm): string {
  const rights = [...listOf(form.actAs).map((party) => `act as ${party}`), ...listOf(form.readAs).map((party) => `read as ${party}`)];
  const id = form.id.trim() === "" ? "the user" : `"${form.id.trim()}"`;
  const where = form.unit === "" ? "the chosen validator" : form.unit;
  const what = rights.length === 0 ? "with no rights" : `with the rights to ${joinNames(rights)}`;
  return `Creates ${id} on ${where} ${what}. If the user exists, only its missing rights are granted. Nothing is revoked, and the spec is not changed.`;
}

// ---------------------------------------------------------------------------------------------
// Templates and packages

// "#name:" for a package the node names, the package id otherwise. Package-id references are
// deprecated upstream, so the name is preferred.
export function templatePrefix(ref: PackageRef): string {
  return ref.name === null ? `${ref.packageId}:` : `#${ref.name}:`;
}

export function packageLabel(ref: PackageRef): string {
  const id = `${ref.packageId.slice(0, 8)}…`;
  if (ref.name === null) return id;
  return `${ref.name}${ref.version === null ? "" : ` ${ref.version}`} (${id})`;
}

// Named packages first, by name and then by version, newest last.
export function sortPackages(refs: readonly PackageRef[]): PackageRef[] {
  return [...refs].sort((a, b) => {
    if ((a.name === null) !== (b.name === null)) return a.name === null ? 1 : -1;
    return (
      (a.name ?? "").localeCompare(b.name ?? "") ||
      (a.version ?? "").localeCompare(b.version ?? "", undefined, { numeric: true }) ||
      a.packageId.localeCompare(b.packageId)
    );
  });
}

// The packages every participant has from the Daml SDK: the primitives, the standard library, and
// Daml Script. They hold no templates to create, so pickers list them last.
const SYSTEM_PACKAGE = /^(daml-prim|daml-stdlib|ghc-stdlib|daml-script)($|-)/;
// The packages of the Splice apps and the token standard, which a Splice validator installs.
const SPLICE_PACKAGE = /^splice-/;

export function isSystemPackage(ref: PackageRef): boolean {
  return ref.name !== null && SYSTEM_PACKAGE.test(ref.name);
}

export type PackageGroupName = "own" | "splice" | "system";

export interface PackageGroup {
  name: PackageGroupName;
  label: string;
  packages: PackageRef[];
}

const GROUP_LABELS: Record<PackageGroupName, string> = {
  own: "Your packages",
  splice: "Splice packages",
  system: "Daml system packages",
};

// A validator's packages for a picker: the developer's first, then those of Splice, then the Daml
// system packages, each sorted by sortPackages. Empty groups are left out. A package the node does
// not name stays with the developer's, at the end, since nothing says it is anyone else's.
export function groupPackages(refs: readonly PackageRef[]): PackageGroup[] {
  const groups: Record<PackageGroupName, PackageRef[]> = { own: [], splice: [], system: [] };
  for (const ref of sortPackages(refs)) {
    const name = isSystemPackage(ref) ? "system" : ref.name !== null && SPLICE_PACKAGE.test(ref.name) ? "splice" : "own";
    groups[name].push(ref);
  }
  return (["own", "splice", "system"] as const)
    .filter((name) => groups[name].length > 0)
    .map((name) => ({ name, label: GROUP_LABELS[name], packages: groups[name] }));
}

// The package a picker starts on: the first that is not a system package, preferring, in order,
// the ids in `preferred` (packages Sandtable holds a DAR for, so their templates fill in a
// form), or none, so the picker asks for one instead of opening on a package with nothing to create.
export function defaultPackage(groups: readonly PackageGroup[], preferred: readonly string[] = []): PackageRef | undefined {
  const candidates = groups.filter((group) => group.name !== "system").flatMap((group) => group.packages);
  for (const id of preferred) {
    const found = candidates.find((ref) => ref.packageId === id);
    if (found !== undefined) return found;
  }
  return candidates[0];
}

// The main packages of the DARs Sandtable lists, those the spec names first: a DAR's templates
// live in its main package (the other packages it holds are dependencies, often interfaces only),
// and the spec's DARs are usually the developer's own app.
export function packagesWithDar(dars: readonly DarRow[]): string[] {
  const inSpec = dars.filter((dar) => dar.specEntries.length > 0);
  const others = dars.filter((dar) => dar.specEntries.length === 0);
  const ids: string[] = [];
  for (const dar of [...inSpec, ...others]) if (dar.mainPackage !== null && !ids.includes(dar.mainPackage.packageId)) ids.push(dar.mainPackage.packageId);
  return ids;
}

// Puts a package's prefix in front of "Module:Template", or replaces the prefix of a full id.
export function withPackage(templateId: string, ref: PackageRef): string {
  const parts = templateId.trim().split(":");
  const rest = parts.length >= 3 ? parts.slice(1).join(":") : templateId.trim();
  return `${templatePrefix(ref)}${rest}`;
}

// ---------------------------------------------------------------------------------------------
// Command submission

export type SubmitMode = "create" | "exercise";

export interface SubmitForm {
  unit: string;
  mode: SubmitMode;
  templateId: string;
  contractId: string;
  choice: string;
  argumentsText: string;
  actAs: string;
  readAs: string;
  userId: string;
  commandId: string;
}

export type SubmitField = keyof SubmitForm;

export function emptySubmitForm(unit = ""): SubmitForm {
  return {
    unit,
    mode: "create",
    templateId: "",
    contractId: "",
    choice: "",
    argumentsText: "{}",
    actAs: "",
    readAs: "",
    userId: "",
    commandId: newCommandId(),
  };
}

export function argumentsProblem(text: string): string | null {
  const result = jsonObjectOf(text);
  return result.ok ? null : result.error;
}

// Re-indents JSON text, or returns null when it is not JSON.
export function formatJson(text: string): string | null {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return null;
  }
}

export function checkSubmitForm(form: SubmitForm): { problems: Partial<Record<SubmitField, string>>; request: SubmitRequest | null } {
  const problems: Partial<Record<SubmitField, string>> = {};
  if (form.unit === "") problems.unit = "Choose a validator";
  const template = templateIdProblem(form.templateId);
  if (template !== null) problems.templateId = template;
  if (form.mode === "exercise") {
    if (form.contractId.trim() === "") problems.contractId = "Give the contract id";
    if (form.choice.trim() === "") problems.choice = "Give the choice";
    else if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(form.choice.trim())) problems.choice = "A choice name is letters, digits, and underscores";
  }
  const args = jsonObjectOf(form.argumentsText);
  if (!args.ok) problems.argumentsText = args.error;
  const actAs = listOf(form.actAs);
  if (actAs.length === 0) problems.actAs = "Name at least one party, by alias or party id";
  const notAParty = (name: string): boolean => !isPartyId(name) && !isAlias(name);
  const badActAs = actAs.find(notAParty);
  if (badActAs !== undefined) problems.actAs ??= `"${badActAs}" is neither an alias nor a party id`;
  const badReadAs = listOf(form.readAs).find(notAParty);
  if (badReadAs !== undefined) problems.readAs = `"${badReadAs}" is neither an alias nor a party id`;
  const userId = form.userId.trim();
  if (userId !== "" && !USER_ID.test(userId)) problems.userId = "A user id is 1 to 128 lowercase letters, digits, or the characters @^$.!`-#+'~_|:";
  if (!COMMAND_ID.test(form.commandId)) problems.commandId = "A command id is 1 to 255 letters, digits, spaces, or #:-_/";
  if (Object.keys(problems).length > 0 || !args.ok) return { problems, request: null };

  const request: SubmitRequest = {
    on: form.unit,
    actAs,
    templateId: form.templateId.trim(),
    arguments: args.value,
    commandId: form.commandId,
  };
  const readAs = listOf(form.readAs);
  if (readAs.length > 0) request.readAs = readAs;
  if (userId !== "") request.userId = userId;
  if (form.mode === "exercise") {
    request.contractId = form.contractId.trim();
    request.choice = form.choice.trim();
  }
  return { problems, request };
}

// What a submission does, stated before it runs.
export function describeSubmission(form: SubmitForm): string {
  const user = form.userId.trim() === "" ? SANDTABLE_USER : form.userId.trim();
  const parties = listOf(form.actAs);
  const as = parties.length === 0 ? "the parties you name" : joinNames(parties);
  const where = form.unit === "" ? "the chosen validator" : form.unit;
  const template = form.templateId.trim() === "" ? "a template" : form.templateId.trim();
  const what =
    form.mode === "create"
      ? `Creates a ${template} contract`
      : `Exercises ${form.choice.trim() === "" ? "a choice" : form.choice.trim()} on ${form.contractId.trim() === "" ? "a contract" : shortId(form.contractId.trim())}`;
  return `${what} through ${where} as the user ${user}, acting as ${as}. A committed transaction cannot be undone.`;
}

export interface EventSummary {
  kind: "created" | "archived" | "exercised";
  contractId: string;
  templateId: string;
  // What the event did, in a few words: "Go (consuming) on T" for an exercise, the template otherwise.
  what: string;
  text: string;
}

export function summarizeUpdate(update: LedgerUpdate): EventSummary[] {
  return update.events.map((event): EventSummary => {
    switch (event.kind) {
      case "created":
        return {
          kind: "created",
          contractId: event.contractId,
          templateId: event.templateId,
          what: event.templateId,
          text: `Created ${event.templateId} ${shortId(event.contractId)}`,
        };
      case "archived":
        return {
          kind: "archived",
          contractId: event.contractId,
          templateId: event.templateId,
          what: event.templateId,
          text: `Archived ${event.templateId} ${shortId(event.contractId)}`,
        };
      case "exercised":
        return {
          kind: "exercised",
          contractId: event.contractId,
          templateId: event.templateId,
          what: `${event.choice}${event.consuming ? " (consuming)" : ""} on ${event.templateId}`,
          text: `Exercised ${event.choice}${event.consuming ? " (consuming)" : ""} on ${event.templateId} ${shortId(event.contractId)}`,
        };
    }
  });
}

// How an event's kind is drawn: a word, a tone, and a shape, so it never depends on color.
export function presentEventKind(kind: EventSummary["kind"]): { tone: Tone; glyph: Glyph; label: string } {
  if (kind === "created") return { tone: "ok", glyph: "dot", label: "created" };
  if (kind === "exercised") return { tone: "neutral", glyph: "diamond", label: "exercised" };
  return { tone: "neutral", glyph: "square", label: "archived" };
}

export function describeOutcome(response: SubmitResponse): { tone: Tone; title: string; detail: string } {
  switch (response.outcome) {
    case "committed": {
      const { header } = response.update;
      return {
        tone: "ok",
        title: "Committed",
        detail: `Update ${shortId(header.updateId)} at offset ${header.offset} on ${response.unit}, recorded ${header.recordTime}.`,
      };
    }
    case "rejected": {
      const code = response.code === null ? "" : `${response.code}: `;
      const hint =
        response.reason === "unauthorized"
          ? ` The user ${response.userId} may lack the right to act as ${joinNames(response.actAs.map(shortId))}. Allocating the party again from the parties screen grants ${SANDTABLE_USER} act-as.`
          : "";
      return { tone: "danger", title: `Rejected by ${response.unit}`, detail: `${code}${response.message}${hint}` };
    }
    case "uncertain":
      return {
        tone: "unknown",
        title: "Outcome unknown",
        detail: `${response.message} The command may or may not have been committed. Submitting again keeps the command id ${response.commandId}, so the node answers with the earlier outcome instead of running it twice.`,
      };
  }
}

// ---------------------------------------------------------------------------------------------
// Adding to the spec

export function describeAdopt(kind: "party" | "user" | "dar", name: string, units: readonly string[]): string {
  const where = units.length === 0 ? "" : ` on ${joinNames(units)}`;
  const section = kind === "party" ? "seed.parties" : kind === "user" ? "seed.users" : "seed.dars";
  return `Adds ${name}${where} to ${section} in sandtable.json, which creates a new spec revision and a plan. Nothing on the network changes until that plan runs.`;
}

// Whether the plan the spec change produced has steps that wait for an approval.
export function planNeedsApproval(steps: readonly PlanStep[]): boolean {
  return steps.some((step) => step.state === "awaiting-approval");
}

export function aliasOrHint(partyId: string, alias: string | null): string {
  return alias ?? hintOf(partyId);
}

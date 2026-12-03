// The network spec and app specs of PLAN.md v6 (sections 10.1 and 18, phase A6).
//
// An app is a named part of the network: the validators that run it, and the parties, users, and DARs
// it declares on them, written in an app spec, `sandtable.app.json`, kept with the app. The network
// spec, `sandtable.json` at `sandtable/v2`, names the one synchronizer, lists the app specs by path
// or by URL, and declares the nodes that belong to no app.
//
// Reading a network takes three steps, so every problem of every file is reported at once:
//
//   1. `parseNetworkFile` checks the network spec's shape, so the loader knows which app specs to read.
//   2. The loader reads each app spec: a file, or a download checked against its sha256. It reports
//      what it could not read itself.
//   3. `resolveNetwork` checks each file's own rules and the rules across files, and merges them into
//      a `ResolvedNetwork`: a v1 `NetworkSpec` of units and seed, which unit kinds, layouts, and
//      services use as before and which never names an app, plus the apps, each with what it declared.
//
// Every problem names its file: `sandtable.json` for the network spec, and an app spec by its path or
// URL as the network spec writes it.

import { z } from "zod";
import {
  APP_ID,
  APP_ID_RULE,
  EPHEMERAL_PORT_START,
  MIN_PORT_BASE,
  NETWORK_NAME,
  NETWORK_NAME_RULE,
  PARTY_HINT,
  PORT_BLOCK_SIZE,
  RESERVED_VALIDATOR_IDS,
  SANDTABLE_USERS,
  UNIT_ID,
  UNIT_ID_RULE,
  partyHint,
} from "./names.ts";
import { hostingProblems, rightProblem } from "./hosting.ts";
import {
  DownloadSchema,
  RuntimeSpecSchema,
  SPEC_API_VERSION,
  SeedSpecSchema,
  darKeyOf,
  type NetworkSpec,
  type NetworkSpecInput,
  type Problem,
  type SeedDar,
  type SeedParty,
  type SeedUser,
  type UnitSpec,
} from "./spec.ts";
import type { WorkflowSource } from "./workflow.ts";

export const NETWORK_API_VERSION = "sandtable/v2";
export const APP_API_VERSION = "sandtable-app/v1";
// The files' names. The network spec is always sandtable.json; an app spec is usually
// sandtable.app.json, but the network spec may name any file.
export const NETWORK_FILE = "sandtable.json";
export const APP_FILE = "sandtable.app.json";

const unitId = z.string().regex(UNIT_ID, { error: `a unit id is ${UNIT_ID_RULE}` });
const appId = z.string().regex(APP_ID, { error: `an app id is ${APP_ID_RULE}` });

// A path relative to the network spec, with forward slashes. It may leave the folder with "..", since
// an app spec usually lives in the app's own repository, beside this one. Never absolute, so the
// network spec works on every machine that has the same folders side by side.
export const APP_PATH_RULE = "a path relative to sandtable.json, with forward slashes, such as ../registry/sandtable.app.json; never absolute";
export function isRelativePath(path: string): boolean {
  return path !== "" && !path.includes("\\") && !path.includes("\0") && !path.startsWith("/") && !/^[A-Za-z]:/.test(path);
}

// An app spec in the network spec's list: a file, or a download checked against its sha256.
export const AppRefSchema = z.union([
  z.strictObject(
    { path: z.string().refine(isRelativePath, { error: `use ${APP_PATH_RULE}` }) },
    {
      error: (issue: { code?: string; keys?: string[] }) =>
        issue.code === "unrecognized_keys" && issue.keys?.includes("url") ? "an app spec is named by path or by url, not both" : undefined,
    },
  ),
  DownloadSchema,
]);

// A workflow spec (sandtable-workflow/v1) in an app spec's list: a file relative to the app spec, or
// a download checked against its sha256.
export const WORKFLOW_PATH_RULE = "a path relative to the app spec, with forward slashes, such as ./workflows/dvp.json; never absolute";
export const WorkflowRefSchema = z.union([
  z.strictObject(
    { path: z.string().refine(isRelativePath, { error: `use ${WORKFLOW_PATH_RULE}` }) },
    {
      error: (issue: { code?: string; keys?: string[] }) =>
        issue.code === "unrecognized_keys" && issue.keys?.includes("url") ? "a workflow spec is named by path or by url, not both" : undefined,
    },
  ),
  DownloadSchema,
]);

// A validator as v2 declares it. Every validator links to the network's one synchronizer.
export const ValidatorEntrySchema = z.strictObject({ id: unitId });

export const NetworkFileShape = z.strictObject({
  apiVersion: z.literal(NETWORK_API_VERSION),
  name: z.string().regex(NETWORK_NAME, { error: `a network name is ${NETWORK_NAME_RULE}` }),
  // A stack id, as in stacks/<id>.json.
  stack: z.string().min(1),
  runtime: RuntimeSpecSchema,
  // The super validator, whose synchronizer every validator links to. One until M4.
  synchronizer: z.strictObject({ id: unitId }),
  // The app specs the network is composed of.
  apps: z.array(AppRefSchema).default([]),
  // Validators that belong to no app, such as a wallet validator for an app's users.
  validators: z.array(ValidatorEntrySchema).default([]),
  // What the network spec seeds on its own validators.
  seed: SeedSpecSchema,
});

export const AppFileShape = z.strictObject({
  apiVersion: z.literal(APP_API_VERSION),
  app: appId,
  // Shown in Sandtable. Defaults to the id.
  title: z.string().min(1).max(80).optional(),
  // The synchronizer the app targets, by the id the network spec gives it.
  synchronizer: unitId,
  // The validators that run the app. Each belongs to this app only.
  validators: z.array(ValidatorEntrySchema).min(1),
  // What the app seeds on its own validators.
  seed: SeedSpecSchema,
  // The app's workflow specs, which the Workflows screen draws (milestone W).
  workflows: z.array(WorkflowRefSchema).default([]),
});

export type AppRef = z.infer<typeof AppRefSchema>;
export type ValidatorEntry = z.infer<typeof ValidatorEntrySchema>;
export type WorkflowRef = z.infer<typeof WorkflowRefSchema>;
// After parsing: defaults filled in.
export type NetworkFile = z.infer<typeof NetworkFileShape>;
export type AppFile = z.infer<typeof AppFileShape>;
// As written: defaults may be left out.
export type NetworkFileInput = z.input<typeof NetworkFileShape>;
export type AppFileInput = z.input<typeof AppFileShape>;

// A problem with the file it is in, and the dotted path inside that file ("" for the whole file).
export interface FileProblem extends Problem {
  file: string;
}

// An app spec's name in problems and in Sandtable: its path or its URL, as the network spec writes it.
export function appRefName(ref: AppRef): string {
  return "url" in ref ? ref.url : ref.path;
}

// The apiVersion a parsed JSON document declares, so a loader can say what a file is before it
// parses it, and refuse a v1 network spec with a message that says how to write it as v2.
export function apiVersionOf(input: unknown): string | null {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return null;
  const version = (input as Record<string, unknown>)["apiVersion"];
  return typeof version === "string" ? version : null;
}

export type FileParseResult<T> = { ok: true; value: T } | { ok: false; problems: FileProblem[] };

// Step 1: the network spec's shape. Its rules are checked by resolveNetwork, with the apps'.
export function parseNetworkFile(input: unknown): FileParseResult<NetworkFile> {
  const result = NetworkFileShape.safeParse(input);
  if (result.success) return { ok: true, value: result.data };
  return { ok: false, problems: issuesOf(result.error.issues, NETWORK_FILE) };
}

// An app spec's shape, for a tool that checks one on its own. resolveNetwork parses it too.
export function parseAppFile(input: unknown, file: string = APP_FILE): FileParseResult<AppFile> {
  const result = AppFileShape.safeParse(input);
  if (result.success) return { ok: true, value: result.data };
  return { ok: false, problems: issuesOf(result.error.issues, file) };
}

// A v1 spec written as a v2 network spec: its sv unit becomes the synchronizer, every validator one
// that belongs to no app, and the seed stays as it is. `sandtable check` prints it for a v1 file, so a
// person moves a spec by copying it; tests write their specs through it. Throws for a v1 spec v2
// cannot hold: not exactly one sv unit, or a validator linked to another synchronizer.
export function networkFileOf(spec: NetworkSpecInput): NetworkFileInput {
  const svs = spec.units.filter((unit) => unit.kind === "sv");
  const sync = svs[0]?.id;
  if (svs.length !== 1 || sync === undefined) throw new Error(`a v1 spec with ${svs.length} sv units has no v2 form: a v2 network has one synchronizer`);
  const validators = spec.units.flatMap((unit) => (unit.kind === "validator" ? [unit] : []));
  for (const validator of validators) {
    if (validator.connects !== undefined && validator.connects.some((target) => target !== sync))
      throw new Error(`validator ${validator.id} links to ${validator.connects.join(", ")}: a v2 network has one synchronizer, ${sync}`);
  }
  return {
    apiVersion: NETWORK_API_VERSION,
    name: spec.name,
    stack: spec.stack,
    ...(spec.runtime === undefined ? {} : { runtime: spec.runtime }),
    synchronizer: { id: sync },
    validators: validators.map((validator) => ({ id: validator.id })),
    ...(spec.seed === undefined ? {} : { seed: spec.seed }),
  };
}

// ---------------------------------------------------------------------------------------------
// The resolved network

export type AppSource = { kind: "path"; path: string } | { kind: "url"; url: string; sha256: string };

// An app as Sandtable shows it: what its spec declared, by the names the resolved spec uses.
export interface AppDef {
  id: string;
  title: string;
  source: AppSource;
  validators: string[];
  // Party aliases.
  parties: string[];
  // Ledger user ids.
  users: string[];
  // DAR keys in the resolved spec (darKeyOf): a path relative to sandtable.json, or a URL.
  dars: string[];
}

export interface ResolvedNetwork {
  // Units and seed of every file, in v1's shape: the synchronizer's sv unit, each app's validators in
  // the order the network spec lists the apps, then the network spec's own. It names no app.
  spec: NetworkSpec;
  apps: AppDef[];
  // The workflow specs every app lists, in the order of the apps and of each app's list, with paths
  // rebased onto sandtable.json's folder. resolveWorkflows reads them.
  workflows: WorkflowSource[];
}

// One app spec as the loader read it, in the order of the network spec's `apps`. Null when it could
// not be read: the loader has reported why, and the network does not resolve.
export interface LoadedApp {
  input: unknown;
}

// Step 3: every file's rules and the rules across files, then the merge.
export function resolveNetwork(network: NetworkFile, loaded: readonly (LoadedApp | null)[]): FileParseResult<ResolvedNetwork> {
  if (loaded.length !== network.apps.length) throw new Error(`resolveNetwork needs one entry per app spec: ${network.apps.length}, given ${loaded.length}`);
  const problems: FileProblem[] = [];
  const sync = network.synchronizer.id;
  let complete = loaded.every((app) => app !== null);

  const listed = new Map<string, number>();
  network.apps.forEach((ref, index) => {
    const name = appRefName(ref);
    const first = listed.get(name);
    if (first !== undefined) problems.push({ file: NETWORK_FILE, path: `apps.${index}`, message: `${name} is listed twice, as apps.${first} too` });
    else listed.set(name, index);
  });

  // Every file that seeds, the network spec first.
  const files: SeedFile[] = [{ name: NETWORK_FILE, app: null, ref: null, validators: network.validators, seed: network.seed, byUrl: false }];
  network.apps.forEach((ref, index) => {
    const name = appRefName(ref);
    const app = loaded[index];
    if (app === null || app === undefined || listed.get(name) !== index) return;
    const parsed = parseAppFile(app.input, name);
    if (!parsed.ok) {
      problems.push(...parsed.problems);
      complete = false;
      return;
    }
    const value = parsed.value;
    if (value.synchronizer !== sync)
      problems.push({
        file: name,
        path: "synchronizer",
        message: `the app targets synchronizer "${value.synchronizer}", but the network's synchronizer is "${sync}". A network has one synchronizer until M4`,
      });
    files.push({ name, app: value, ref, validators: value.validators, seed: value.seed, byUrl: "url" in ref });
  });

  // Names across files. Each map remembers the file that declared a name first.
  const owner = {
    apps: new Map<string, string>(),
    units: new Map<string, string>([[sync, NETWORK_FILE]]),
    hints: new Map<string, { id: string; file: string }>(),
    aliases: new Map<string, string>(),
    users: new Map<string, string>(),
  };
  const unitOwner = new Map<string, SeedFile>();
  for (const file of files) {
    if (file.app !== null) {
      const first = owner.apps.get(file.app.app);
      if (first !== undefined) problems.push({ file: file.name, path: "app", message: `app id "${file.app.app}" is also used by ${first}` });
      else owner.apps.set(file.app.app, file.name);
    }
    file.validators.forEach((validator, index) => {
      const path = `validators.${index}.id`;
      const first = owner.units.get(validator.id);
      if (first !== undefined) {
        const what =
          validator.id === sync
            ? "the synchronizer's id in sandtable.json"
            : first === file.name
              ? `declared earlier in this file`
              : `also declared in ${first}`;
        problems.push({ file: file.name, path, message: `validator id "${validator.id}" is ${what}` });
        return;
      }
      owner.units.set(validator.id, file.name);
      unitOwner.set(validator.id, file);
      if (RESERVED_VALIDATOR_IDS.includes(validator.id))
        problems.push({ file: file.name, path, message: `"${validator.id}" is a name upstream uses for its own nodes` });
      const hint = partyHint(validator.id);
      if (!PARTY_HINT.test(hint)) problems.push({ file: file.name, path, message: `"${validator.id}" gives the invalid party hint ${hint}` });
      const clash = owner.hints.get(hint);
      if (clash !== undefined)
        problems.push({
          file: file.name,
          path,
          message: `"${validator.id}" and "${clash.id}"${clash.file === file.name ? "" : ` (in ${clash.file})`} differ only by hyphens, which gives them the same party hint`,
        });
      else owner.hints.set(hint, { id: validator.id, file: file.name });
    });
  }

  // What each file seeds, on its own validators only: first every file's parties, so a user's right
  // that names another file's party is said to be one.
  const onOwn = (file: SeedFile, target: string, path: string): boolean => {
    if (file.validators.some((validator) => validator.id === target)) return true;
    const elsewhere = unitOwner.get(target);
    problems.push({
      file: file.name,
      path,
      message:
        target === sync
          ? `"${target}" is the synchronizer; seed on a validator`
          : elsewhere !== undefined
            ? `"${target}" belongs to ${elsewhere.app === null ? "the network spec" : `app ${elsewhere.app.app}`}: a file seeds only on its own validators`
            : `"${target}" is not a validator in this file`,
    });
    return false;
  };
  const hostedIn = new Map<string, Map<string, SeedParty>>();
  for (const file of files) {
    const hosted = new Map<string, SeedParty>();
    hostedIn.set(file.name, hosted);
    file.seed.parties.forEach((party, index) => {
      const at = `seed.parties.${index}`;
      const first = owner.aliases.get(party.alias);
      if (first !== undefined)
        problems.push({
          file: file.name,
          path: `${at}.alias`,
          message: `alias "${party.alias}" is ${first === file.name ? "declared twice in this file" : `also declared in ${first}`}`,
        });
      else owner.aliases.set(party.alias, file.name);
      // Every host is one of the file's own validators, as `on` is. A party with a host elsewhere is
      // still declared, so its users' rights are checked against its hosts.
      for (const host of Object.keys(party.alsoOn ?? {})) if (host !== party.on) onOwn(file, host, `${at}.alsoOn.${host}`);
      for (const problem of hostingProblems(party)) problems.push({ file: file.name, path: `${at}.${problem.field}`, message: problem.message });
      if (onOwn(file, party.on, `${at}.on`) && !hosted.has(party.alias)) hosted.set(party.alias, party);
      if (party.synchronizer !== undefined && party.synchronizer !== sync)
        problems.push({ file: file.name, path: `${at}.synchronizer`, message: `"${party.synchronizer}" is not the network's synchronizer, "${sync}"` });
    });
  }

  for (const file of files) {
    const hosted = hostedIn.get(file.name) ?? new Map<string, SeedParty>();
    const declared = new Set<string>();
    file.seed.users.forEach((user, index) => {
      const at = `seed.users.${index}`;
      const key = `${user.on}/${user.id}`;
      if (declared.has(key)) problems.push({ file: file.name, path: `${at}.id`, message: `user "${user.id}" is declared twice on ${user.on}` });
      declared.add(key);
      // A user id may be seeded on several validators of one file, but belongs to one file.
      const first = owner.users.get(user.id);
      if (first !== undefined && first !== file.name)
        problems.push({ file: file.name, path: `${at}.id`, message: `user id "${user.id}" is also declared in ${first}` });
      else owner.users.set(user.id, file.name);
      if (SANDTABLE_USERS.includes(user.id))
        problems.push({ file: file.name, path: `${at}.id`, message: `"${user.id}" is a user Sandtable creates for itself` });
      onOwn(file, user.on, `${at}.on`);
      // Acting as a party needs a submission host; reading it, any host.
      const party = (named: string, needs: "act" | "read", path: string): void => {
        const declared = hosted.get(named);
        if (declared === undefined) {
          const other = owner.aliases.get(named);
          problems.push({
            file: file.name,
            path,
            message:
              other !== undefined && other !== file.name
                ? `"${named}" is declared in ${other}: a user's rights name parties of its own file`
                : `no party of this file has the alias "${named}"`,
          });
        } else {
          const problem = rightProblem(named, declared, user.on, needs);
          if (problem !== null) problems.push({ file: file.name, path, message: problem });
        }
      };
      user.rights.forEach((right, position) => {
        const path = `${at}.rights.${position}`;
        if ("actAs" in right) party(right.actAs, "act", path);
        else if ("executeAs" in right) party(right.executeAs, "act", path);
        else if ("readAs" in right) party(right.readAs, "read", path);
      });
      if (user.primaryParty !== undefined) party(user.primaryParty, "read", `${at}.primaryParty`);
    });

    file.seed.dars.forEach((dar, index) => {
      const at = `seed.dars.${index}`;
      dar.on.forEach((target, position) => onOwn(file, target, `${at}.on.${position}`));
      if (file.byUrl && !("url" in dar))
        problems.push({ file: file.name, path: `${at}.path`, message: "an app spec named by URL names its DARs by URL, each with its sha256" });
    });
  }

  // Each app's workflow specs: listed once, and by URL in an app spec named by URL.
  const workflows: WorkflowSource[] = [];
  for (const file of files) {
    const { app, ref: appRef } = file;
    if (app === null || appRef === null) continue;
    const listedHere = new Map<string, number>();
    app.workflows.forEach((ref, index) => {
      const at = `workflows.${index}`;
      if ("url" in appRef && !("url" in ref)) {
        problems.push({ file: file.name, path: `${at}.path`, message: "an app spec named by URL names its workflow specs by URL, each with its sha256" });
        return;
      }
      const source: AppSource =
        "url" in ref
          ? { kind: "url", url: ref.url, sha256: ref.sha256 }
          : { kind: "path", path: "url" in appRef ? ref.path : rebasePath(appRef.path, ref.path) };
      const key = source.kind === "url" ? source.url : source.path;
      const first = listedHere.get(key);
      if (first !== undefined) problems.push({ file: file.name, path: at, message: `the same workflow spec is listed as workflows.${first} too` });
      else {
        listedHere.set(key, index);
        workflows.push({ app: app.app, source });
      }
    });
  }

  // Ports for every unit of every file.
  const { portBase } = network.runtime;
  const unitCount = 1 + files.reduce((sum, file) => sum + file.validators.length, 0);
  if (portBase % PORT_BLOCK_SIZE !== 0 || portBase < MIN_PORT_BASE)
    problems.push({
      file: NETWORK_FILE,
      path: "runtime.portBase",
      message: `the port base must be a multiple of ${PORT_BLOCK_SIZE}, at least ${MIN_PORT_BASE}`,
    });
  const lastPort = portBase + PORT_BLOCK_SIZE * unitCount;
  if (lastPort > EPHEMERAL_PORT_START)
    problems.push({
      file: NETWORK_FILE,
      path: "runtime.portBase",
      message: `the ${unitCount} units' port blocks reach ${lastPort}, into the ephemeral port range at ${EPHEMERAL_PORT_START}`,
    });

  // The merged network lists each app's nodes in the order the network spec lists the apps, then the
  // network spec's own: a network of one app and one validator of its users reads as v1 wrote it.
  const ordered = [...files.slice(1), ...files.slice(0, 1)];
  const dars = mergeDars(ordered, problems);
  if (problems.length > 0 || !complete) return { ok: false, problems };

  const units: UnitSpec[] = [
    { id: sync, kind: "sv" },
    ...ordered.flatMap((file) => file.validators.map((validator): UnitSpec => ({ id: validator.id, kind: "validator" }))),
  ];
  const parties: SeedParty[] = ordered.flatMap((file) => file.seed.parties);
  const users: SeedUser[] = ordered.flatMap((file) => file.seed.users);
  const spec: NetworkSpec = {
    apiVersion: SPEC_API_VERSION,
    name: network.name,
    stack: network.stack,
    runtime: network.runtime,
    units,
    seed: { parties, users, dars: dars.map((entry) => entry.dar) },
  };
  const apps: AppDef[] = files.flatMap((file) =>
    file.app === null || file.ref === null
      ? []
      : [
          {
            id: file.app.app,
            title: file.app.title ?? file.app.app,
            source: "url" in file.ref ? { kind: "url", url: file.ref.url, sha256: file.ref.sha256 } : { kind: "path", path: file.ref.path },
            validators: file.validators.map((validator) => validator.id),
            parties: file.seed.parties.map((party) => party.alias),
            users: [...new Set(file.seed.users.map((user) => user.id))],
            dars: dars.filter((entry) => entry.files.has(file.name)).map((entry) => darKeyOf(entry.dar)),
          },
        ],
  );
  return { ok: true, value: { spec, apps, workflows } };
}

interface SeedFile {
  name: string;
  app: AppFile | null;
  ref: AppRef | null;
  validators: ValidatorEntry[];
  seed: NetworkFile["seed"];
  byUrl: boolean;
}

// DARs of every file, by the key the resolved spec gives them. A DAR in an app spec named by path is
// rebased onto sandtable.json's folder. The same DAR named by several files, or by two spellings of
// one path such as ./dars/a.dar and dars/a.dar, is one entry, written as the first file wrote it, and
// uploaded once to every validator any of them names.
function mergeDars(files: readonly SeedFile[], problems: FileProblem[]): { dar: SeedDar; files: Set<string> }[] {
  const merged = new Map<string, { dar: SeedDar; files: Set<string>; first: string }>();
  for (const file of files) {
    file.seed.dars.forEach((dar, index) => {
      const rebased: SeedDar = "url" in dar || file.ref === null || "url" in file.ref ? dar : { ...dar, path: rebasePath(file.ref.path, dar.path) };
      const key = "url" in rebased ? rebased.url : normalizePath(rebased.path);
      const existing = merged.get(key);
      if (existing === undefined) {
        merged.set(key, { dar: { ...rebased, on: [...rebased.on] }, files: new Set([file.name]), first: file.name });
        return;
      }
      existing.files.add(file.name);
      for (const target of rebased.on) if (!existing.dar.on.includes(target)) existing.dar.on.push(target);
      const sha = rebased.sha256;
      if (sha !== undefined && existing.dar.sha256 !== undefined && sha !== existing.dar.sha256)
        problems.push({
          file: file.name,
          path: `seed.dars.${index}.sha256`,
          message: `${existing.first} names the same DAR, ${darKeyOf(existing.dar)}, with another sha256`,
        });
      else if (sha !== undefined && !("url" in existing.dar) && existing.dar.sha256 === undefined) existing.dar = { ...existing.dar, sha256: sha };
    });
  }
  return [...merged.values()];
}

// A path written in an app spec, relative to that file, as a path relative to sandtable.json:
// rebasePath("../registry/sandtable.app.json", "./dist/registry.dar") is "../registry/dist/registry.dar".
export function rebasePath(appSpecPath: string, path: string): string {
  const folder = appSpecPath.split("/").slice(0, -1);
  return normalizePath([...folder, ...path.split("/")].join("/"));
}

// Removes "." segments and folds "name/.." pairs, keeping the ".." that lead out of the folder.
export function normalizePath(path: string): string {
  const out: string[] = [];
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === ".." && out.length > 0 && out[out.length - 1] !== "..") out.pop();
    else out.push(segment);
  }
  return out.length === 0 ? "." : out.join("/");
}

// ---------------------------------------------------------------------------------------------
// Which app a name belongs to

export function appById(network: Pick<ResolvedNetwork, "apps">, id: string): AppDef | null {
  return network.apps.find((app) => app.id === id) ?? null;
}

// The app a validator belongs to, or null for a node of the network spec and the synchronizer.
export function appOfUnit(network: Pick<ResolvedNetwork, "apps">, unitId: string): AppDef | null {
  return network.apps.find((app) => app.validators.includes(unitId)) ?? null;
}

// The app that declares a party, by alias, or null.
export function appOfParty(network: Pick<ResolvedNetwork, "apps">, alias: string): AppDef | null {
  return network.apps.find((app) => app.parties.includes(alias)) ?? null;
}

// The app that declares a ledger user, or null.
export function appOfUser(network: Pick<ResolvedNetwork, "apps">, userId: string): AppDef | null {
  return network.apps.find((app) => app.users.includes(userId)) ?? null;
}

// ---------------------------------------------------------------------------------------------
// Problems from zod issues

interface IssueLike {
  code: string;
  path: PropertyKey[];
  message: string;
  errors?: IssueLike[][];
}

// As spec.ts does for v1: a field with more than one form reports the problems of the form it comes
// closest to.
function issuesOf(issues: readonly IssueLike[], file: string): FileProblem[] {
  const out: FileProblem[] = [];
  const visit = (issue: IssueLike, prefix: PropertyKey[]): void => {
    const path = [...prefix, ...issue.path];
    if (issue.code === "invalid_union" && issue.errors !== undefined && issue.errors.length > 0) {
      const score = (branch: IssueLike[]): number => branch.filter((inner) => inner.path.length === 0).length * 1000 + branch.length;
      const closest = issue.errors.reduce((best, branch) => (score(branch) < score(best) ? branch : best));
      if (closest.length > 0) {
        for (const inner of closest) visit(inner, path);
        return;
      }
    }
    out.push({ file, path: path.map(String).join("."), message: issue.message });
  };
  for (const issue of issues) visit(issue, []);
  return out;
}

// What the apps feature serves: each app with its gateway's address and status, the review of what
// the example brings, and the approval that lets its gateways serve it (PLAN.md section 18, phase A2).

import { z } from "zod";
import type { Problem, UnitKindName } from "@sandtable/model";

// ---------------------------------------------------------------------------------------------
// The gateway's own document, GET /sandtable/app.json on an app's origin. No secrets.

export const APP_JSON_VERSION = 1;

export interface AppJson {
  version: typeof APP_JSON_VERSION;
  // The title is the spec's, or the id when the spec gives none.
  app: { id: string; title: string };
  network: string;
  // Only the app's units, in the order its `on` names them, with every party the seed hosts there,
  // by alias.
  units: { id: string; parties: Record<string, string> }[];
  // One entry per declared user and per unit of the app that seeds it, with its seeded rights as
  // aliases. A party id is looked up in `units[].parties`.
  users: AppJsonUser[];
}

export interface AppJsonUser {
  id: string;
  unit: string;
  // An alias, or null when the seed gives the user none.
  primaryParty: string | null;
  actAs: string[];
  readAs: string[];
}

// ---------------------------------------------------------------------------------------------
// Approval

// approved      the person approved exactly what the example holds now
// not-approved  nothing of it has been approved yet
// changed       it was approved, and has changed since: it needs approval again
// unknown       what it holds cannot be read in full, so whether it is approved is not known
export const APPROVAL_STATES = ["approved", "not-approved", "changed", "unknown"] as const;
export type ApprovalState = (typeof APPROVAL_STATES)[number];

export interface ApprovalInfo {
  state: ApprovalState;
  // The fingerprint of what the example holds now. Null when a file it names cannot be read.
  fingerprint: string | null;
  // The approval on record, if any.
  approvedAt: string | null;
  approvedFingerprint: string | null;
  // What differs from the approval on record, as the review names it: "the spec", "DAR
  // ./dars/x.dar", "DAR https://example.com/x.dar", "UI file ui/app.js", "guide GUIDE.md". Empty unless the
  // state is changed.
  changed: string[];
  // Why the approval file cannot be used, when it cannot. Then nothing is served.
  problem: string | null;
}

export const ApproveRequestSchema = z.strictObject({
  // The fingerprint of the review the person approves. A different one now is refused: the example
  // changed after it was reviewed.
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/, "a fingerprint is 64 lowercase hexadecimal digits"),
});
export type ApproveRequest = z.infer<typeof ApproveRequestSchema>;

export interface ApproveAnswer {
  approval: ApprovalInfo;
}

// ---------------------------------------------------------------------------------------------
// Apps and their gateways

// serving       its gateway listens, and the example is approved
// not-approved  its gateway listens and refuses everything until the example is approved
// waiting       a unit it reaches has not been created yet
// no-port       the lock gives it no port yet: a plan gives it one
// failed        its gateway cannot listen, such as on a port another program holds
export const APP_STATUSES = ["serving", "not-approved", "waiting", "no-port", "failed"] as const;
export type AppStatus = (typeof APP_STATUSES)[number];

export interface AppInfo {
  id: string;
  title: string;
  // http://127.0.0.1:<port>/, once the lock gives the app a port.
  url: string | null;
  port: number | null;
  status: AppStatus;
  // What the status means now, in a sentence, such as which unit is not up.
  detail: string;
  uiDir: string;
  units: string[];
  users: string[];
}

export interface AppList {
  network: string;
  apps: AppInfo[];
  approval: ApprovalInfo;
  // The guide's path as the spec names it, or null.
  guide: string | null;
}

// ---------------------------------------------------------------------------------------------
// The review: what the example brings, before anything of it runs

export interface ReviewUnit {
  id: string;
  kind: UnitKindName;
}

export interface ReviewDar {
  // As the spec names it: its path, relative to the spec, or its URL.
  path: string;
  // The URL it was downloaded from, or null for a file of the example.
  url: string | null;
  // The sha256 the spec gives, which the file must have, or null when it gives none.
  expectedSha256: string | null;
  on: string[];
  sha256: string | null;
  bytes: number | null;
  // From the DAR's manifest. Null when the DAR names none or cannot be read.
  mainPackage: { name: string; version: string | null; id: string | null } | null;
  // Why it cannot be read, or null.
  problem: string | null;
}

export interface ReviewApp {
  id: string;
  title: string;
  // The folder served, relative to the spec: the spec's ui.dir, or where its archive is unpacked.
  uiDir: string;
  // The zip archive the UI was downloaded as, or null for a folder of the example.
  archive: { url: string; sha256: string } | null;
  // Regular files in the UI folder, and their total size. Null when the folder cannot be read.
  files: number | null;
  bytes: number | null;
  // Symbolic links in the folder. They are never served.
  links: number;
  on: string[];
  users: string[];
}

export interface ReviewParty {
  alias: string;
  on: string;
}

export interface ReviewUser {
  id: string;
  on: string;
  // Each right in words, such as "act as alice" or "read as any party".
  rights: string[];
  primaryParty: string | null;
}

export interface ReviewGuide {
  // As the spec names it: its path, or its URL.
  path: string;
  // The URL it was downloaded from, or null for a file of the example.
  url: string | null;
  sha256: string | null;
  bytes: number | null;
}

export interface Review {
  network: string;
  units: ReviewUnit[];
  dars: ReviewDar[];
  apps: ReviewApp[];
  parties: ReviewParty[];
  users: ReviewUser[];
  guide: ReviewGuide | null;
  // Files the spec names that are missing or cannot be read, with their path in the spec. While
  // there are any, the example cannot be approved.
  problems: Problem[];
  approval: ApprovalInfo;
}

// ---------------------------------------------------------------------------------------------
// The guide (phase A3): the spec's guide file, its steps, and the marks of the started ones

// Where the ledger was when a step was started: the offset each unit's update collector had reached.
// A unit missing from `offsets` had no collector reading it then, or its collector had read nothing.
export interface GuideMark {
  at: string;
  offsets: Record<string, number>;
}

export interface GuideStepInfo {
  // The heading's anchor, as `parseGuide` makes it.
  id: string;
  title: string;
}

// What changed on one unit since a step's mark.
export interface GuideChange {
  unit: string;
  // The step's mark on the unit: updates after this offset count.
  after: number;
  // Updates the unit's collector holds above the mark.
  updates: number;
  // The count may be short: the collector's index starts after the mark, or the count reached its
  // limit. Shown as "at least".
  atLeast: boolean;
  // The collector's state when it is not live, so its count may lag, such as "catching-up". Null
  // while it is live. "unknown" when no collector reports the unit now.
  lag: string | null;
}

export interface GuideAnswer {
  // The guide as the spec names it, or null when the spec names none.
  path: string | null;
  // Its text. Null when there is none, or it cannot be read: then `problem` says why.
  source: string | null;
  problem: string | null;
  steps: GuideStepInfo[];
  // The step started last, while the guide still has it.
  current: string | null;
  // The marks of the steps the guide has, by step id.
  marks: Record<string, GuideMark>;
  // Why the marks cannot be read or written, when they cannot. Then no step can be started.
  marksProblem: string | null;
  // What changed since each started step's mark, per unit, by step id.
  changes: Record<string, GuideChange[]>;
  // Each app's address by id, for `sandtable:app/<id>` links. Null while it has no port.
  apps: Record<string, string | null>;
  // Whether the example is approved as it is now: its apps answer only then.
  approval: ApprovalState;
}

// ---------------------------------------------------------------------------------------------
// The call log (phase A3): every ledger call an app's gateway passed on or refused

export const CALL_LOG_LIMIT = 500;

export interface AppCallCommand {
  kind: "create" | "exercise" | "create-and-exercise" | "exercise-by-key";
  templateId: string;
  // The choice of an exercise, or null for a create.
  choice: string | null;
  // The size of the command's arguments as JSON, in bytes. The arguments themselves are not kept.
  argumentsBytes: number;
}

export interface AppCallError {
  // "node": the JSON Ledger API's own error, as the node returned it. "gateway": the gateway refused
  // the call or could not reach the node.
  source: "node" | "gateway";
  code: string;
  message: string;
}

export interface AppCall {
  // Increases with every call the daemon records, across apps.
  seq: number;
  // When the call arrived.
  at: string;
  app: string;
  user: string;
  unit: string;
  method: string;
  // The path the gateway passed to the JSON Ledger API, without the query string.
  path: string;
  websocket: boolean;
  // The answer's status. Null when there was none: the page went away first.
  status: number | null;
  // From the call's arrival to the end of its answer, or to the handshake of a WebSocket.
  durationMs: number;
  // The commands of a submission, or null for any other call.
  commands: AppCallCommand[] | null;
  // The update id and offset of a submission that succeeded, when its answer names them.
  updateId: string | null;
  offset: number | null;
  error: AppCallError | null;
}

export interface CallLogAnswer {
  // Newest first, at most CALL_LOG_LIMIT per app. Kept in memory: a daemon restart starts it over.
  calls: AppCall[];
}

// ---------------------------------------------------------------------------------------------
// Examples (phase A4): the recent list, and preparing another example without starting it

// opened: by `sandtable open`. prepared: fetched and reviewed from the Examples screen, not started.
export const RECENT_EXAMPLE_EVENTS = ["opened", "prepared"] as const;
export type RecentExampleEvent = (typeof RECENT_EXAMPLE_EVENTS)[number];

export interface RecentExampleInfo {
  // The example's folder, absolute.
  folder: string;
  // Where it came from: a git URL or spec URL as given, or the folder itself.
  source: string;
  // The spec's network name when it was recorded, or null.
  network: string | null;
  at: string;
  event: RecentExampleEvent;
  // The example this daemon serves now.
  current: boolean;
  // Whether its folder is still there.
  exists: boolean;
  // The command that opens it: sandtable open <folder>.
  command: string;
}

export interface ExampleList {
  // The Sandtable home: ~/Sandtable, or SANDTABLE_HOME.
  home: string;
  // The folder of the example this daemon serves.
  current: string;
  // Newest first. Empty and unknown while `problem` says why the list cannot be read.
  examples: RecentExampleInfo[];
  problem: string | null;
}

// How an example's folder was had: used where it is, cloned, downloaded, copied from the examples
// that ship with Sandtable, found in the home as it was, or found and updated.
export const PREPARE_HOWS = ["in-place", "cloned", "downloaded", "copied", "reused", "updated"] as const;
export type PrepareHow = (typeof PREPARE_HOWS)[number];

export const PrepareRequestSchema = z.strictObject({
  // A folder, a git URL (#<ref> picks a branch or tag), or a spec URL, as `sandtable open` takes it.
  source: z.string().trim().min(1, "give a folder, a git URL, or a spec URL").max(4096),
  // Pull a clone already in the home, fast-forward only, or download the spec again.
  update: z.boolean().optional(),
});
export type PrepareRequest = z.infer<typeof PrepareRequestSchema>;

export interface PreparedExample {
  source: string;
  // What preparing said as it went, as `sandtable open` says it: each git command before it ran, and
  // each download.
  steps: string[];
  // The example's folder. Null when it could not be had: `problems` says why.
  folder: string | null;
  how: PrepareHow | null;
  // What the example brings, read from its folder, with the approval on record there. Null when the
  // folder or its spec cannot be read.
  review: Review | null;
  // Why it cannot be opened as it is: the fetch failed, the spec is not valid, or a file it names by
  // URL could not be downloaded or did not match its sha256. Each with its path in the spec.
  problems: Problem[];
  // The command that opens it: sandtable open <folder>.
  command: string | null;
  // Whether it is the example this daemon serves now.
  current: boolean;
}

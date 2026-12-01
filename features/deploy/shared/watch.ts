// Watch mode (PLAN.md section 18, phase A4): while it is on, Sandtable watches the Daml project of
// each seed DAR, rebuilds it with the author's dpm when its sources change, and uploads and vets the
// new DAR on the validators the seed entry names. These are the shapes the watch routes answer and
// take, and the pure rules shared by the server, the screen, and the tests. No Node or browser
// imports.

import { z } from "zod";
import type { DarUnitOutcome } from "./types.ts";

// How many builds the history keeps, newest first.
export const WATCH_HISTORY_LIMIT = 20;

// The most of a failed build's output the history keeps, from its end, where dpm puts the error.
export const WATCH_OUTPUT_LIMIT = 16 * 1024;

// ---------------------------------------------------------------------------------------------
// Requests

const darPath = z.string().min(1).max(1024);

// Start and stop take no fields. An empty body is fine.
export const WatchToggleRequestSchema = z.strictObject({}).optional();
export type WatchToggleRequest = z.infer<typeof WatchToggleRequestSchema>;

export const WatchBuildRequestSchema = z
  .strictObject({
    // The seed DAR whose project to build, as the spec writes its path. Every watched one when left out.
    dar: darPath.optional(),
  })
  .optional();
export type WatchBuildRequest = z.infer<typeof WatchBuildRequestSchema>;

export const WatchBumpRequestSchema = z.strictObject({
  // The seed DAR whose project's daml.yaml to change, as the spec writes its path.
  dar: darPath,
  // The version the person saw. When daml.yaml says something else now, nothing is written.
  from: z.string().min(1).max(64).optional(),
});
export type WatchBumpRequest = z.infer<typeof WatchBumpRequestSchema>;

// ---------------------------------------------------------------------------------------------
// Answers

// The Daml project a seed DAR is built from: the nearest folder at or above the DAR, inside the spec's
// folder, whose daml.yaml names the DAR's main package.
export interface DamlProject {
  // The folder, relative to the spec's folder, as "./daml" or "." for the spec's own folder.
  dir: string;
  // From daml.yaml.
  name: string;
  version: string | null;
  sdkVersion: string | null;
  // The source folder or file daml.yaml names, relative to the project. "." when it names none.
  source: string;
}

// What watch mode is doing with one project right now.
//   idle       watching, nothing to do
//   waiting    a source changed; the build starts once the changes settle
//   queued     another project's build runs first
//   building   dpm runs
//   uploading  the new DAR goes to the validators
export const WATCH_ACTIVITIES = ["idle", "waiting", "queued", "building", "uploading"] as const;
export type WatchActivity = (typeof WATCH_ACTIVITIES)[number];

export interface WatchedDar {
  // The seed DAR's path, as the spec writes it. Builds write to this file.
  dar: string;
  // The validators the spec's seed entries for this path name.
  on: string[];
  // Null when no project could be found, with the reason in `problem`.
  project: DamlProject | null;
  // Why this DAR cannot be watched, or why watching it stopped.
  problem: string | null;
  // The main package of the DAR on disk now, read from its manifest. Null when it cannot be read.
  current: WatchPackage | null;
  activity: WatchActivity;
  // A change arrived during a build: one more build follows it.
  pending: boolean;
}

// The main package of a DAR, read from the DAR itself: its manifest names the main package's archive,
// whose file name carries the package name, version, and id, as damlc writes them.
export interface WatchPackage {
  name: string;
  version: string;
  // Null when the archive's name does not carry it. The nodes' listings then decide, as for any upload.
  packageId: string | null;
}

export type WatchTrigger =
  // Sources changed. Paths relative to the project's folder, at most a few of them.
  | { kind: "change"; files: string[]; more: number }
  // Someone asked: `deploy watch build`, or Build now on the screen.
  | { kind: "request" };

// Why a validator refused a new build, read from the node's error.
//   same-version  it has a package of the same name and version with other contents. A participant
//                 never replaces one: the version must change
//   not-upgrade   the new version is not a valid upgrade of a version it has
export const WATCH_REFUSALS = ["same-version", "not-upgrade"] as const;
export type WatchRefusal = (typeof WATCH_REFUSALS)[number];

export type WatchUnitResult = DarUnitOutcome & {
  // What the refusal means, when the node's error says. Null for an upload that worked, or another error.
  refusal: WatchRefusal | null;
};

// The version bump watch mode offers after a validator refused a package whose version did not change.
// It is never made by itself: `deploy watch bump`, or the button beside the refusal, makes it.
export interface WatchBumpOffer {
  // daml.yaml, relative to the spec's folder.
  file: string;
  from: string;
  to: string;
}

//   uploaded         built, and every validator took it
//   partly-uploaded  built, and some validators refused it or could not be reached
//   upload-failed    built, and no validator took it
//   build-failed     dpm failed, or wrote no DAR. Nothing was uploaded, and the DAR on disk is as it was
//   no-validators    built, and the spec names no validator to upload it to now
//   cancelled        watch mode stopped during the build
export const WATCH_OUTCOMES = ["uploaded", "partly-uploaded", "upload-failed", "build-failed", "no-validators", "cancelled"] as const;
export type WatchOutcome = (typeof WATCH_OUTCOMES)[number];

export interface WatchBuild {
  id: string;
  dar: string;
  // The project's folder, relative to the spec's folder.
  project: string;
  trigger: WatchTrigger;
  startedAt: string;
  finishedAt: string | null;
  // From starting dpm to the last upload's answer.
  durationMs: number | null;
  // Null while it runs.
  outcome: WatchOutcome | null;
  // One sentence that says what happened.
  summary: string | null;
  // dpm's output, its last part, when the build failed. Null otherwise.
  output: string | null;
  // The new DAR, once dpm wrote it.
  sha256: string | null;
  mainPackage: WatchPackage | null;
  units: WatchUnitResult[];
  // Offered when a validator refused the package because its version did not change.
  bump: WatchBumpOffer | null;
}

export type DpmStatus = { found: true; path: string; from: "PATH" | "home" } | { found: false; message: string };

export interface WatchStatus {
  on: boolean;
  // When it was turned on.
  since: string | null;
  dpm: DpmStatus;
  // While it is on, the DARs it watches, as found when it was turned on. While it is off, what it would
  // watch now.
  dars: WatchedDar[];
  // Newest first, at most WATCH_HISTORY_LIMIT.
  builds: WatchBuild[];
  // Things the person should know, such as a spec that changed since watch mode was turned on.
  notes: string[];
}

export interface WatchBumpResponse {
  // daml.yaml, relative to the spec's folder.
  file: string;
  from: string;
  to: string;
  // Whether watch mode is on, and so rebuilds the project because daml.yaml changed.
  rebuilds: boolean;
}

// ---------------------------------------------------------------------------------------------
// Rules

// A Daml package version: numbers separated by dots, as daml.yaml requires.
export const DAML_VERSION = /^\d+(?:\.\d+)*$/;

// The next patch version: "0.1.0" -> "0.1.1", "1.2" -> "1.2.1", "1" -> "1.0.1". A version with more
// than three parts has its last part increased. Null for a version that is not numbers and dots, such
// as one that interpolates an environment variable.
export function bumpPatch(version: string): string | null {
  if (!DAML_VERSION.test(version)) return null;
  const parts = version.split(".").map((part) => BigInt(part));
  while (parts.length < 3) parts.push(0n);
  const last = parts.length - 1;
  parts[last] = (parts[last] ?? 0n) + 1n;
  return parts.join(".");
}

// "sandtable-hello-0.1.0" -> { name: "sandtable-hello", version: "0.1.0" }: a DAR's manifest names its
// main package "<name>-<version>". A version is numbers and dots, so the split is at the last hyphen.
export function splitNameVersion(text: string): { name: string; version: string } | null {
  const at = text.lastIndexOf("-");
  if (at <= 0) return null;
  const name = text.slice(0, at);
  const version = text.slice(at + 1);
  return DAML_VERSION.test(version) ? { name, version } : null;
}

// Error codes a participant answers a changed package with an unchanged name and version with. The
// smart contract upgrade guide on docs.canton.network names KNOWN_DAR_VERSION for a DAR upload, and its
// error code reference names KNOWN_PACKAGE_VERSION for the upgrade check at vetting. Which of the two
// the pinned participant answers through the JSON Ledger API is not checked against a live node yet.
export const SAME_VERSION_CODES = ["KNOWN_DAR_VERSION", "KNOWN_PACKAGE_VERSION"] as const;
// The error code reference's code for a package that does not upgrade the vetted versions it claims to.
export const NOT_UPGRADE_CODES = ["NOT_VALID_UPGRADE_PACKAGE"] as const;

// What a failed upload means, from the node's code, or the code at the start of its message, as Canton
// writes "KNOWN_DAR_VERSION(…): …".
export function refusalOf(code: string | null, message: string): WatchRefusal | null {
  const said = (codes: readonly string[]): boolean => codes.some((known) => code === known || new RegExp(`\\b${known}\\b`).test(message));
  if (said(SAME_VERSION_CODES)) return "same-version";
  if (said(NOT_UPGRADE_CODES)) return "not-upgrade";
  return null;
}

// Why validators refused a build, and what to do, from what the nodes said. The build's summary says
// which validators refused.
export function refusalText(refusal: WatchRefusal, bump: WatchBumpOffer | null): string {
  if (refusal === "same-version") {
    const fix = bump === null ? "give it a new version in daml.yaml" : `for example ${bump.to} in ${bump.file}`;
    return `A participant never replaces a package of the same name and version, so a changed package needs a new version: ${fix}. Sandtable never changes the version by itself.`;
  }
  return "A new version of a package must keep the templates and choices of the versions already there compatible. Change the model so it does, or give the package a new name.";
}

// "a", "a and b", "a, b, and c".
export function listNames(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

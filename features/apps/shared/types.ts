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
  // ./dars/x.dar", "UI file ui/app.js", "guide GUIDE.md". Empty unless the state is changed.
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
  // As the spec writes it, relative to the spec.
  path: string;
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
  uiDir: string;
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
  path: string;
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

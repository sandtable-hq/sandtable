// What the deploy routes answer. Our own shapes on top of the model's domain types. Every list is
// read per validator, and a validator that could not be read is reported as unknown with the reason,
// never as one with nothing on it (PLAN.md section 2, principle 5).

import type { LedgerRight, LedgerUpdate, NetworkChange, NodeError, PackageRef, Party, Plan } from "@sandtable/model";

// The largest DAR the control API accepts, before base64. DARs built by dpm are a few megabytes.
export const MAX_DAR_BYTES = 32 * 1024 * 1024;

// The user Sandtable acts as on every participant. Upstream LocalNet makes it an admin on every
// participant (PLAN.md section 6.6). Admin rights do not include acting as a party, so allocating a
// party grants it act-as, which lets the command form submit for that party.
export const SANDTABLE_USER = "ledger-api-user";

export type NodeErrorReason = NodeError["reason"];

// ---------------------------------------------------------------------------------------------
// DARs

// How the main package of a DAR was found. The Ledger API's upload answers nothing, and
// Sandtable does not read inside the DAR, so this is evidence from what the node lists:
// "file-name": a package whose name and version match the file name, as dpm names its output.
// "only-new-package": the upload added exactly one package to a node.
// "lock": the lock file records it for a DAR in the spec.
// "dar": read from the DAR itself, for a DAR watch mode built: its manifest names the main package's
// archive, whose name carries the package's name, version, and id.
export type MainPackageBasis = "file-name" | "only-new-package" | "lock" | "dar";

export interface MainPackage {
  packageId: string;
  name: string | null;
  version: string | null;
  basis: MainPackageBasis;
}

// A DAR uploaded through Sandtable. Its bytes are kept under the network's state directory by
// checksum (PLAN.md section 7.6).
export interface StoredDar {
  sha256: string;
  size: number;
  fileName: string;
  // Where the bytes came from: the browser, or a file on the daemon's host, as the CLI sends it.
  source: { kind: "upload" } | { kind: "path"; path: string };
  // The stored copy, relative to the directory of the spec file.
  storedPath: string;
  // The path "add to spec" records: the source path when it is inside the spec's directory, the
  // stored copy otherwise.
  specPath: string;
  firstUploadedAt: string;
  lastUploadedAt: string;
  // Validators an upload succeeded on. "Add to spec" lists these unless told otherwise.
  uploadedTo: string[];
  mainPackage: MainPackage | null;
  // Packages that first appeared on a node after an upload of this DAR, across every upload.
  packages: PackageRef[];
}

// Vetting of a DAR's known packages by one participant on one synchronizer, read after the upload.
export interface VettingOutcome {
  synchronizerId: string;
  vetted: number;
  of: number;
}

export type DarUnitOutcome =
  | {
      unit: string;
      outcome: "uploaded";
      // Packages the node lists now and did not list before the upload. Empty when it had them all.
      // Null when a listing failed, so what was added cannot be told.
      added: PackageRef[] | null;
      // How many packages the node lists after the upload. Null when the listing failed.
      packageCount: number | null;
      // Null when vetting could not be read, with the reason in `vettingUnknown`.
      vetting: VettingOutcome[] | null;
      vettingUnknown: string | null;
    }
  | {
      unit: string;
      outcome: "failed";
      reason: NodeErrorReason | "error";
      code: string | null;
      message: string;
      // True when the node may have taken the DAR before the failure. Uploading again is safe.
      mayHaveUploaded: boolean;
    };

export interface UploadDarResponse {
  dar: StoredDar;
  vetAllPackages: boolean;
  units: DarUnitOutcome[];
  // Units whose spec entry already names this DAR.
  inSpecOn: string[];
}

export type OnNode = "yes" | "no" | "unknown";

export interface DarOnUnit {
  unit: string;
  // A spec entry that names this DAR lists the unit.
  inSpec: boolean;
  // Whether the node lists the DAR's main package.
  onNode: OnNode;
  // Why onNode is unknown.
  reason: string | null;
}

export interface DarRow {
  // The checksum, or "path:<spec path>" for a spec entry whose file could not be read.
  key: string;
  sha256: string | null;
  fileName: string;
  mainPackage: MainPackage | null;
  stored: StoredDar | null;
  // Entries of the spec's seed that name this DAR.
  specEntries: { path: string; on: string[] }[];
  units: DarOnUnit[];
}

export interface DarListResponse {
  dars: DarRow[];
  // Validators of the spec, in spec order. Every row has one entry per validator.
  validators: string[];
  // Spec DAR files or a lock that could not be read, so their rows are incomplete.
  notes: string[];
}

export interface UnitPackagesResponse {
  unit: string;
  packages: PackageRef[];
}

// ---------------------------------------------------------------------------------------------
// Parties

export interface PartyRow extends Party {
  // The validator that hosts it. Always one of ours here.
  unit: string;
  // The part of the party id before "::". Sandtable allocates with the alias as the hint.
  hint: string;
  // Whether "add to spec" can take it, and why not.
  adoptable: boolean;
  notAdoptable: string | null;
}

export type UnitParties =
  | {
      unit: string;
      status: "ok";
      // Parties local to the validator.
      parties: PartyRow[];
      // Aliases the spec places on this validator that the node does not host yet.
      missing: string[];
    }
  // Nothing is said about what the spec places there: the node could not be asked.
  | { unit: string; status: "unknown"; reason: string };

export interface PartyListResponse {
  units: UnitParties[];
}

export interface AllocatePartyResponse {
  // False when a local party with that hint already existed.
  created: boolean;
  party: PartyRow;
  // The user given act-as for the party by this call, if any.
  grantedActAsTo: string | null;
  notes: string[];
}

// ---------------------------------------------------------------------------------------------
// Users

export interface UserRow {
  id: string;
  unit: string;
  primaryParty: string | null;
  rights: LedgerRight[];
  inSpec: boolean;
  // A user Sandtable creates for itself on every participant.
  sandtable: boolean;
  adoptable: boolean;
  notAdoptable: string | null;
}

export type UnitUsers = { unit: string; status: "ok"; users: UserRow[] } | { unit: string; status: "unknown"; reason: string };

export interface UserListResponse {
  units: UnitUsers[];
}

export interface CreateUserResponse {
  // False when the user existed. Its missing rights were granted.
  created: boolean;
  user: UserRow;
}

// ---------------------------------------------------------------------------------------------
// Command submission

interface SubmissionFacts {
  unit: string;
  commandId: string;
  // The user whose token signed the request.
  userId: string;
  // Party ids, after aliases were resolved.
  actAs: string[];
  readAs: string[];
}

export type SubmitResponse =
  | (SubmissionFacts & { outcome: "committed"; update: LedgerUpdate })
  // The node refused the command: a Daml error, a missing right, an unknown template, contention.
  | (SubmissionFacts & { outcome: "rejected"; reason: NodeErrorReason; code: string | null; message: string })
  // The node could not be reached or answered something unreadable. The command may or may not have
  // been committed. Submitting again with the same command id returns the earlier outcome.
  | (SubmissionFacts & { outcome: "uncertain"; reason: NodeErrorReason | "error"; message: string });

// ---------------------------------------------------------------------------------------------
// Adding to the spec

export interface AdoptResponse {
  // The changes written into the spec, or that would be with `preview`.
  changes: NetworkChange[];
  // One sentence per change, for the UI and the CLI.
  summary: string[];
  // The plan for the new spec revision. Null for a preview.
  plan: Plan | null;
}

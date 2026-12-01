// The deploy feature's routes, under /api/deploy (PLAN.md section 10.6). One declaration serves the
// web client, the server handlers, and the CLI.

import { route, type NoParams } from "@sandtable/model";
import type { DamlTypesResponse } from "./dar-types.ts";
import type { AdoptRequest, AllocatePartyRequest, CreateUserRequest, SubmitRequest, UploadDarRequest } from "./requests.ts";
import type { WatchBuildRequest, WatchBumpRequest, WatchBumpResponse, WatchStatus, WatchToggleRequest } from "./watch.ts";
import type {
  AdoptResponse,
  AllocatePartyResponse,
  CreateUserResponse,
  DarListResponse,
  PartyListResponse,
  SubmitResponse,
  UnitPackagesResponse,
  UploadDarResponse,
  UserListResponse,
} from "./types.ts";

export const DEPLOY_FEATURE = "deploy";

export const deployRoutes = {
  // DARs Sandtable knows, from its store and the spec, with where each one is.
  dars: route<NoParams, undefined, DarListResponse>("GET", "/api/deploy/dars"),
  // Uploads one DAR to one or more validators and vets its packages. Safe: adds packages, interrupts
  // nothing, and writes nothing into the spec.
  uploadDar: route<NoParams, UploadDarRequest, UploadDarResponse>("POST", "/api/deploy/dars"),
  // The main package's templates, choices, and the types they use, read from a DAR Sandtable
  // stored or the spec names. "unknown" with the reason when the DAR or the protos cannot be read.
  darTypes: route<{ sha256: string }, undefined, DamlTypesResponse>("GET", "/api/deploy/dars/:sha256/types"),
  // The same for one package, from whichever stored or spec DAR holds it. not-found when none does.
  packageTypes: route<{ packageId: string }, undefined, DamlTypesResponse>("GET", "/api/deploy/packages/:packageId/types"),
  // Packages one validator lists, with names and versions where the node reports them.
  packages: route<{ unit: string }, undefined, UnitPackagesResponse>("GET", "/api/deploy/units/:unit/packages"),
  // Local parties of every validator.
  parties: route<NoParams, undefined, PartyListResponse>("GET", "/api/deploy/parties"),
  // Allocates a party with its alias as the hint and grants Sandtable's user act-as for it.
  allocateParty: route<NoParams, AllocatePartyRequest, AllocatePartyResponse>("POST", "/api/deploy/parties"),
  // Users of every validator, with their rights.
  users: route<NoParams, undefined, UserListResponse>("GET", "/api/deploy/users"),
  // Creates a user with party rights, or grants the missing rights to one that exists.
  createUser: route<NoParams, CreateUserRequest, CreateUserResponse>("POST", "/api/deploy/users"),
  // Submits one create or exercise command and waits for the transaction.
  submit: route<NoParams, SubmitRequest, SubmitResponse>("POST", "/api/deploy/submit"),
  // Adds a party, user, or DAR made through Sandtable to the spec's seed.
  adopt: route<NoParams, AdoptRequest, AdoptResponse>("POST", "/api/deploy/adopt"),
  // Watch mode: whether it is on, what it watches, whether dpm was found, and the last builds. Any
  // agent may read it.
  watch: route<NoParams, undefined, WatchStatus>("GET", "/api/deploy/watch"),
  // Watch mode runs the person's dpm on their machine after every change, so only their own session
  // turns it on, builds, or edits daml.yaml. Agents never do (PLAN.md section 12).
  watchStart: route<NoParams, WatchToggleRequest, WatchStatus>("POST", "/api/deploy/watch/start", "session"),
  watchStop: route<NoParams, WatchToggleRequest, WatchStatus>("POST", "/api/deploy/watch/stop", "session"),
  // Builds now, without waiting for a change: one seed DAR's project, or every watched one.
  watchBuild: route<NoParams, WatchBuildRequest, WatchStatus>("POST", "/api/deploy/watch/build", "session"),
  // Changes the version in a project's daml.yaml to the next patch version. Only on request, never by
  // itself.
  watchBump: route<NoParams, WatchBumpRequest, WatchBumpResponse>("POST", "/api/deploy/watch/bump", "session"),
} as const;

// Event topics this feature publishes, "<feature>/<name>". Each message says what changed; screens
// refetch on it.
export const DEPLOY_TOPICS = {
  // Data: { sha256: string; units: string[] }.
  dars: "deploy/dars",
  // Data: { unit: string; party: string }.
  parties: "deploy/parties",
  // Data: { unit: string; userId: string }.
  users: "deploy/users",
  // Data: { unit: string; commandId: string; outcome: SubmitResponse["outcome"] }.
  submissions: "deploy/submissions",
  // Data: WatchStatus, the same as GET /api/deploy/watch, each time it changes.
  watch: "deploy/watch",
} as const;

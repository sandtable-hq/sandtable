// The permissions feature's routes, under /api/permissions (PLAN.md section 10.6). One declaration
// serves the web client, the server handlers, and the CLI.

import { route, type NoParams } from "@sandtable/model";
import type { AdoptUserRequest, CheckRequest, CreateUserRequest, DeleteUserRequest, GrantRequest, RevokeRequest } from "./requests.ts";
import type {
  AdoptUserResponse,
  CheckResponse,
  CreateUserResponse,
  DeleteUserResponse,
  GrantResponse,
  PartiesResponse,
  RevokeResponse,
  UsersResponse,
} from "./types.ts";

export const PERMISSIONS_FEATURE = "permissions";

export const permissionsRoutes = {
  // Users of every validator with their rights, read as Sandtable's admin user. Query `unit`
  // keeps one validator, `app` the validators of those apps (model apps.ts).
  users: route<NoParams, undefined, UsersResponse>("GET", "/api/permissions/users"),
  // Creates a user with rights, or grants the rights it lacks to one that exists. Safe: adds access,
  // interrupts nothing, and writes nothing into the spec.
  createUser: route<NoParams, CreateUserRequest, CreateUserResponse>("POST", "/api/permissions/users"),
  // Grants rights to a user. Safe: adds access.
  grant: route<NoParams, GrantRequest, GrantResponse>("POST", "/api/permissions/grant"),
  // Revokes rights from a user. Without `confirm`, revokes nothing and says what would stop working.
  revoke: route<NoParams, RevokeRequest, RevokeResponse>("POST", "/api/permissions/revoke"),
  // Deletes a user and its rights. Without `confirm`, deletes nothing and says what would stop
  // working. Sandtable's own users and the validator's wallet user are never deleted from here.
  deleteUser: route<NoParams, DeleteUserRequest, DeleteUserResponse>("POST", "/api/permissions/users/delete"),
  // Whether a user can act, read, or execute as a party, or administer the participant, from its
  // rights, and with `prove` from a harmless read as the user. Changes nothing.
  check: route<NoParams, CheckRequest, CheckResponse>("POST", "/api/permissions/check", "read"),
  // Which users can act, read, or execute as each party, on each validator. Query `party` (alias or
  // id) keeps one party, `unit` the parties hosted on one validator, `app` the parties of those apps.
  parties: route<NoParams, undefined, PartiesResponse>("GET", "/api/permissions/parties"),
  // Adds a user made through Sandtable to the spec's seed, with the parties its rights name.
  adoptUser: route<NoParams, AdoptUserRequest, AdoptUserResponse>("POST", "/api/permissions/adopt"),
} as const;

// Event topics this feature publishes, "<feature>/<name>". Screens refetch on them.
export const PERMISSIONS_TOPICS = {
  // Data: { unit: string; userId: string }, after a user is created, its rights change, or it is deleted.
  users: "permissions/users",
} as const;

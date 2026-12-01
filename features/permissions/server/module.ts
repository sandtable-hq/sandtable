// The permissions feature's server module: its routes and their handlers. The daemon checks each
// request body with the schema given here before the handler runs.

import { handler, type ServerModule } from "@sandtable/model";
import {
  AdoptUserRequestSchema,
  CheckRequestSchema,
  CreateUserRequestSchema,
  DeleteUserRequestSchema,
  GrantRequestSchema,
  RevokeRequestSchema,
} from "../shared/requests.ts";
import { PERMISSIONS_FEATURE, permissionsRoutes } from "../shared/routes.ts";
import { listPartyAccess } from "./access.ts";
import { adoptUser } from "./adopt.ts";
import { check } from "./check.ts";
import { deleteUser } from "./delete.ts";
import { grant, revoke } from "./rights.ts";
import { createUser, listUsers } from "./users.ts";

export function createPermissionsModule(): ServerModule {
  return {
    name: PERMISSIONS_FEATURE,
    routes: [
      handler(permissionsRoutes.users, undefined, (request, ctx) => listUsers(ctx, request.query.unit)),
      handler(permissionsRoutes.createUser, CreateUserRequestSchema, (request, ctx) => createUser(request.body, ctx)),
      handler(permissionsRoutes.grant, GrantRequestSchema, (request, ctx) => grant(request.body, ctx)),
      handler(permissionsRoutes.revoke, RevokeRequestSchema, (request, ctx) => revoke(request.body, ctx)),
      handler(permissionsRoutes.deleteUser, DeleteUserRequestSchema, (request, ctx) => deleteUser(request.body, ctx)),
      handler(permissionsRoutes.check, CheckRequestSchema, (request, ctx) => check(request.body, ctx)),
      handler(permissionsRoutes.parties, undefined, (request, ctx) => listPartyAccess(ctx, { party: request.query.party, unit: request.query.unit })),
      handler(permissionsRoutes.adoptUser, AdoptUserRequestSchema, (request, ctx) => adoptUser(request.body, ctx)),
    ],
  };
}

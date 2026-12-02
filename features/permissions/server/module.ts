// The permissions feature's server module: its routes and their handlers. The daemon checks each
// request body with the schema given here before the handler runs.

import { appFilterFor, handler, type ServerModule } from "@sandtable/model";
import { partiesOfApps, usersOfApps } from "../shared/apps.ts";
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
      handler(permissionsRoutes.users, undefined, async (request, ctx) => {
        // `app` (PLAN.md v6, phase A8): the selected apps' validators and their users.
        const filter = await appFilterFor(ctx.network, request.query.app);
        const users = await listUsers(ctx, request.query.unit);
        return filter === null ? users : usersOfApps(users, filter);
      }),
      handler(permissionsRoutes.createUser, CreateUserRequestSchema, (request, ctx) => createUser(request.body, ctx)),
      handler(permissionsRoutes.grant, GrantRequestSchema, (request, ctx) => grant(request.body, ctx)),
      handler(permissionsRoutes.revoke, RevokeRequestSchema, (request, ctx) => revoke(request.body, ctx)),
      handler(permissionsRoutes.deleteUser, DeleteUserRequestSchema, (request, ctx) => deleteUser(request.body, ctx)),
      handler(permissionsRoutes.check, CheckRequestSchema, (request, ctx) => check(request.body, ctx)),
      handler(permissionsRoutes.parties, undefined, async (request, ctx) => {
        const filter = await appFilterFor(ctx.network, request.query.app);
        const parties = await listPartyAccess(ctx, { party: request.query.party, unit: request.query.unit });
        return filter === null ? parties : partiesOfApps(parties, filter);
      }),
      handler(permissionsRoutes.adoptUser, AdoptUserRequestSchema, (request, ctx) => adoptUser(request.body, ctx)),
    ],
  };
}

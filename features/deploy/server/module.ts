// The deploy feature's server module: its routes and their handlers, and watch mode's service. The
// daemon validates each request body with the schema given here before the handler runs.

import { handler, type ServerModule } from "@sandtable/model";
import { AdoptRequestSchema, AllocatePartyRequestSchema, CreateUserRequestSchema, SubmitRequestSchema, UploadDarRequestSchema } from "../shared/requests.ts";
import { DEPLOY_FEATURE, deployRoutes } from "../shared/routes.ts";
import { WatchBuildRequestSchema, WatchBumpRequestSchema, WatchToggleRequestSchema } from "../shared/watch.ts";
import { adopt } from "./adopt.ts";
import { resolveDeps, type DeployOptions } from "./context.ts";
import { createDarTypes, type DarTypesOptions } from "./dar-types.ts";
import { listDars, unitPackages, uploadDar } from "./dars.ts";
import { allocateParty, listParties } from "./parties.ts";
import { submit } from "./submit.ts";
import { createUser, listUsers } from "./users.ts";
import { WatchService } from "./watch.ts";

export function createDeployModule(options: DeployOptions = {}, typeOptions: DarTypesOptions = {}): ServerModule {
  const deps = resolveDeps(options);
  const types = createDarTypes(deps, typeOptions);
  const watch = new WatchService(deps, options.watch);
  return {
    name: DEPLOY_FEATURE,
    routes: [
      handler(deployRoutes.dars, undefined, (_request, ctx) => listDars(ctx, deps)),
      handler(deployRoutes.uploadDar, UploadDarRequestSchema, (request, ctx) => uploadDar(request.body, ctx, deps)),
      handler(deployRoutes.darTypes, undefined, (request, ctx) => types.darTypes(request.params.sha256, ctx)),
      handler(deployRoutes.packageTypes, undefined, (request, ctx) => types.packageTypes(request.params.packageId, ctx)),
      handler(deployRoutes.packages, undefined, (request, ctx) => unitPackages(request.params.unit, ctx)),
      handler(deployRoutes.parties, undefined, (_request, ctx) => listParties(ctx)),
      handler(deployRoutes.allocateParty, AllocatePartyRequestSchema, (request, ctx) => allocateParty(request.body, ctx)),
      handler(deployRoutes.users, undefined, (_request, ctx) => listUsers(ctx)),
      handler(deployRoutes.createUser, CreateUserRequestSchema, (request, ctx) => createUser(request.body, ctx)),
      handler(deployRoutes.submit, SubmitRequestSchema, (request, ctx) => submit(request.body, ctx, deps)),
      handler(deployRoutes.adopt, AdoptRequestSchema, (request, ctx) => adopt(request.body, ctx, deps)),
      handler(deployRoutes.watch, undefined, (_request, ctx) => watch.status(ctx)),
      handler(deployRoutes.watchStart, WatchToggleRequestSchema, (_request, ctx) => watch.start(ctx)),
      handler(deployRoutes.watchStop, WatchToggleRequestSchema, (_request, ctx) => watch.stop(ctx)),
      handler(deployRoutes.watchBuild, WatchBuildRequestSchema, (request, ctx) => watch.build(ctx, request.body?.dar)),
      handler(deployRoutes.watchBump, WatchBumpRequestSchema, (request, ctx) => watch.bump(ctx, request.body)),
    ],
    // Watch mode stays off until the person turns it on. The service only stops it, and waits for a
    // running dpm, when the daemon stops.
    services: [{ name: "watch", start: async (ctx, signal) => watch.run(ctx, signal) }],
  };
}

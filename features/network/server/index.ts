// The network feature's server module. The core owns the network's own routes: the snapshot, env,
// changes, plans, approvals, cancel, and unit logs. The screen needs nothing beyond them. This module
// adds what the CLI needs on top: a memory estimate, and changes made with plain arguments, taking a
// validator offline and bringing it online included.

import { handler, type ServerModule } from "@sandtable/model";
import { AddValidatorsBodySchema, ConfirmBodySchema, networkRoutes } from "../shared/routes.ts";
import { addValidators, bringOnline, estimate, removeValidator, setIntent, takeOffline } from "./handlers.ts";

const networkModule: ServerModule = {
  name: "network",
  routes: [
    handler(networkRoutes.estimate, undefined, (request, ctx) => estimate(ctx.network, request.query)),
    handler(networkRoutes.addValidators, AddValidatorsBodySchema, (request, ctx) => addValidators(ctx.network, request.body)),
    handler(networkRoutes.parkUnit, undefined, (request, ctx) => setIntent(ctx.network, request.params.id, "stopped")),
    handler(networkRoutes.resumeUnit, undefined, (request, ctx) => setIntent(ctx.network, request.params.id, "running")),
    handler(networkRoutes.offlineUnit, ConfirmBodySchema, (request, ctx) => takeOffline(ctx.network, request.params.id, request.body)),
    handler(networkRoutes.onlineUnit, undefined, (request, ctx) => bringOnline(ctx.network, request.params.id)),
    handler(networkRoutes.removeUnit, undefined, (request, ctx) => removeValidator(ctx.network, request.params.id)),
  ],
};

export default networkModule;

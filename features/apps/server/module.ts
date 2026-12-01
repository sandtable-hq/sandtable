// The apps feature's ServerModule: its routes, and the service that runs one gateway per app.

import { handler, RouteError, type ServerModule } from "@sandtable/model";
import { appRoutes, APPS_FEATURE } from "../shared/routes.ts";
import { ApproveRequestSchema } from "../shared/types.ts";
import { ApproveError, AppsService, type AppsOptions } from "./apps.ts";

export function createAppsModule(options: AppsOptions = {}): ServerModule {
  let service: AppsService | null = null;

  function started(): AppsService {
    if (service === null) throw new RouteError("internal", "The apps feature has not started.");
    return service;
  }

  return {
    name: APPS_FEATURE,
    async init(ctx) {
      service = new AppsService(ctx, options);
      await service.load();
    },
    routes: [
      handler(appRoutes.list, undefined, () => started().list()),
      handler(appRoutes.review, undefined, () => started().review()),
      handler(appRoutes.approve, ApproveRequestSchema, async ({ body }) => {
        try {
          return await started().approve(body.fingerprint);
        } catch (error) {
          if (!(error instanceof ApproveError)) throw error;
          if (error.kind === "changed") throw new RouteError("stale-revision", error.message);
          if (error.kind === "problems") throw new RouteError("invalid-request", error.message, error.details);
          throw new RouteError("internal", error.message);
        }
      }),
    ],
    services: [
      {
        name: "gateways",
        start: (_ctx, signal) => started().start(signal),
      },
    ],
  };
}

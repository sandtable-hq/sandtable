// The apps feature's ServerModule: its routes, the service that runs one gateway per app, and the one
// that follows the guide.

import { handler, RouteError, type ServerModule } from "@sandtable/model";
import { appRoutes, APPS_FEATURE } from "../shared/routes.ts";
import { ApproveRequestSchema, PrepareRequestSchema } from "../shared/types.ts";
import { ApproveError, AppsService, type AppsOptions } from "./apps.ts";
import { ExamplesService, PrepareError, type ExamplesOptions } from "./examples.ts";
import { GuideError, GuideService, type GuideOptions } from "./guide.ts";

export interface AppsModuleOptions extends AppsOptions {
  guide?: GuideOptions;
  // The Examples screen: the Sandtable home, git, and downloads. `home` defaults to SANDTABLE_HOME or
  // ~/Sandtable.
  examples?: Omit<ExamplesOptions, "home">;
  home?: string;
}

export function createAppsModule(options: AppsModuleOptions = {}): ServerModule {
  let service: AppsService | null = null;
  let guide: GuideService | null = null;
  let examples: ExamplesService | null = null;

  function started(): AppsService {
    if (service === null) throw new RouteError("internal", "The apps feature has not started.");
    return service;
  }

  function guideStarted(): GuideService {
    if (guide === null) throw new RouteError("internal", "The apps feature has not started.");
    return guide;
  }

  function examplesStarted(): ExamplesService {
    if (examples === null) throw new RouteError("internal", "The apps feature has not started.");
    return examples;
  }

  return {
    name: APPS_FEATURE,
    async init(ctx) {
      service = new AppsService(ctx, options);
      await service.load();
      guide = new GuideService(ctx, service, options.guide ?? {});
      await guide.load();
      examples = new ExamplesService(ctx, { ...options.examples, ...(options.home === undefined ? {} : { home: options.home }) });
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
      handler(appRoutes.guide, undefined, () => guideStarted().answer()),
      handler(appRoutes.startStep, undefined, async ({ params }) => {
        try {
          return await guideStarted().start(params.step);
        } catch (error) {
          if (!(error instanceof GuideError)) throw error;
          if (error.kind === "no-step") throw new RouteError("not-found", error.message);
          if (error.kind === "no-guide") throw new RouteError("invalid-request", error.message);
          throw new RouteError("internal", error.message);
        }
      }),
      handler(appRoutes.calls, undefined, async ({ query }) => ({
        calls: started().calls.list(query["app"] === undefined || query["app"] === "" ? undefined : query["app"]),
      })),
      handler(appRoutes.examples, undefined, () => examplesStarted().list()),
      handler(appRoutes.prepare, PrepareRequestSchema, async ({ body, signal }) => {
        try {
          return await examplesStarted().prepare(body, signal);
        } catch (error) {
          if (error instanceof PrepareError) throw new RouteError("invalid-request", error.message);
          throw error;
        }
      }),
    ],
    services: [
      {
        name: "gateways",
        start: (_ctx, signal) => started().start(signal),
      },
      {
        name: "guide",
        start: (_ctx, signal) => guideStarted().follow(signal),
      },
    ],
  };
}

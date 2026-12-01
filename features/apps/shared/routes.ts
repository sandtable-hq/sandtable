// The apps feature's routes and event topic. Reading the apps and the review is for any caller that
// may read. Approving is for the person's own session only: an agent never approves an example.

import { route, type NoParams } from "@sandtable/model";
import type { AppList, ApproveAnswer, ApproveRequest, Review } from "./types.ts";

export const APPS_FEATURE = "apps";

export const appRoutes = {
  list: route<NoParams, undefined, AppList>("GET", "/api/apps"),
  review: route<NoParams, undefined, Review>("GET", "/api/apps/review"),
  approve: route<NoParams, ApproveRequest, ApproveAnswer>("POST", "/api/apps/approve", "session"),
} as const;

export const APPS_TOPICS = {
  // Data: AppList, the same as GET /api/apps, each time it changes.
  apps: "apps/apps",
} as const;

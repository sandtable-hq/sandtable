// The apps feature's routes and event topics. Reading the apps, the review, the guide, and the call
// log is for any caller that may read. Starting a guide's step changes its marks, so it is a change.
// Approving is for the person's own session only: an agent never approves an example. The examples
// routes are the person's too: the list is their own history, and preparing clones or downloads into
// their home with their git.

import { route, type NoParams } from "@sandtable/model";
import type { AppList, ApproveAnswer, ApproveRequest, CallLogAnswer, ExampleList, GuideAnswer, PreparedExample, PrepareRequest, Review } from "./types.ts";

export const APPS_FEATURE = "apps";

export const appRoutes = {
  list: route<NoParams, undefined, AppList>("GET", "/api/apps"),
  review: route<NoParams, undefined, Review>("GET", "/api/apps/review"),
  approve: route<NoParams, ApproveRequest, ApproveAnswer>("POST", "/api/apps/approve", "session"),
  guide: route<NoParams, undefined, GuideAnswer>("GET", "/api/apps/guide"),
  // Records the step's mark, the offset each unit has reached, and makes it the current step.
  startStep: route<{ step: string }, undefined, GuideAnswer>("POST", "/api/apps/guide/steps/:step/start"),
  // The query parameter `app` keeps one app's calls.
  calls: route<NoParams, undefined, CallLogAnswer>("GET", "/api/apps/calls"),
  // The recent examples, the current one marked.
  examples: route<NoParams, undefined, ExampleList>("GET", "/api/apps/examples", "session"),
  // Clones or downloads an example into the home, or reads a folder, and answers its review. Starts
  // nothing: switching to it is `sandtable open <folder>`.
  prepare: route<NoParams, PrepareRequest, PreparedExample>("POST", "/api/apps/examples/prepare", "session"),
} as const;

export const APPS_TOPICS = {
  // Data: AppList, the same as GET /api/apps, each time it changes.
  apps: "apps/apps",
  // Data: GuideAnswer, the same as GET /api/apps/guide, each time it changes.
  guide: "apps/guide",
  // Data: one AppCall, each time a gateway records one.
  calls: "apps/calls",
} as const;

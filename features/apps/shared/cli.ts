// The apps feature's CLI commands. Approving has none of its own: `sandtable open` shows the review
// and approves it, and so does the Apps screen.

import type { CliCommand } from "@sandtable/model";
import { appRoutes } from "./routes.ts";

export const cliCommands: CliCommand[] = [
  {
    name: "apps",
    summary: "List the example's apps, each with its address, its gateway's status, and whether the example is approved",
    route: appRoutes.list,
    arguments: [],
  },
  {
    name: "apps review",
    summary:
      "Show what the example brings before anything of it is served: units, DARs with their checksums and main packages, apps with their UI files, parties, users, the guide, and the fingerprint to approve",
    route: appRoutes.review,
    arguments: [],
  },
];

// The apps feature's CLI commands, which the MCP server also offers as tools. Approving has none of
// its own: `sandtable open` shows the review and approves it, and so does the Apps screen.

import { guideFileOf, type CliCommand, type ExampleCheck } from "@sandtable/model";
import { guideLinkProblems } from "./guide.ts";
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
  {
    name: "apps guide",
    summary:
      "Show the example's guide: its text, its steps, the step started last, each started step's mark (the offset each validator had reached), and how many updates each validator has received since",
    route: appRoutes.guide,
    arguments: [],
  },
  {
    name: "apps guide start",
    summary:
      "Start a step of the guide: record the offset each validator's collector has reached as the step's mark, and make it the current step. Starting it again moves the mark. Links in the step with since=step then show what happened after it",
    route: appRoutes.startStep,
    arguments: [
      { name: "step", description: "The step's id, the anchor of its heading, such as 2-the-issuer-gives-alice-a-token", required: true, in: "path" },
    ],
  },
  {
    name: "apps calls",
    summary:
      "Show the ledger calls the apps made through their gateways, newest first, the last 500 per app: user, validator, method, path, status, duration, the template and choice of a submission, its update id, and the node's error for a failure",
    route: appRoutes.calls,
    arguments: [{ name: "app", description: "Only this app's calls", required: false, in: "query" }],
  },
];

// What `sandtable check` also checks in an example: the guide's `sandtable:` links.
export const exampleChecks: ExampleCheck[] = [
  {
    name: "guide links",
    async run({ spec, readText }) {
      const file = guideFileOf(spec);
      if (file === undefined) return [];
      // A guide that cannot be read is a problem the check's own file rules already report.
      const source = await readText(file);
      if (source === null) return [];
      return guideLinkProblems(source, {
        units: spec.units.map((unit) => unit.id),
        apps: (spec.apps ?? []).map((app) => app.id),
        parties: spec.seed.parties.map((party) => party.alias),
      });
    },
  },
];

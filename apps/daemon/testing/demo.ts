// Runs the demo daemon: the real daemon on the testkit's fakes, with a network of an SV and three
// validators brought up through its own API and ledger activity on it. No Docker. See demo-daemon.ts.
//
//   npm run demo [-- --scenario busy] [--port <n>] [--dev-origin <origin>] [--still]
//
// --scenario busy  also parks a validator and leaves a plan that adds one waiting for approval.
// --port           the daemon's port, 4600 by default; 0 picks a free one.
// --dev-origin     the web dev server's origin, http://127.0.0.1:5173 by default; "none" for none.
// --still          no new ledger activity after the start.
// --app-ui <dir>   also an app "hello" in the spec that serves this folder of UI files, as alice-app
//                  on bank-a and bob-app on bank-b. Approve it on the Apps screen. The fake nodes have
//                  no JSON Ledger API, so its ledger calls answer 502.
// --guide <file>   also the spec's guide: the file is copied into the project as GUIDE.md, for the
//                  guide panel, such as examples/hello/GUIDE.md.
// --daml <dir>     also a Daml project, such as examples/hello/daml: the folder is copied into the
//                  project as daml/, and the seed uploads its DAR to bank-a and bank-b, so the Watch
//                  tab has a project to rebuild with your dpm. Edit the copy under the printed folder.
//
// The session token is SANDTABLE_SESSION_TOKEN when that is set, and a new random one otherwise. The
// project folder is temporary and removed when the demo stops (Ctrl-C).

import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { SCENARIOS, startDemo, type Scenario } from "./demo-daemon.ts";

const { values } = parseArgs({
  options: {
    scenario: { type: "string", default: "default" },
    port: { type: "string", default: "4600" },
    "dev-origin": { type: "string", default: "http://127.0.0.1:5173" },
    still: { type: "boolean", default: false },
    "app-ui": { type: "string" },
    guide: { type: "string" },
    daml: { type: "string" },
  },
});

const scenario = values.scenario as Scenario;
if (!SCENARIOS.includes(scenario)) {
  console.error(`--scenario is one of ${SCENARIOS.join(", ")}, not ${values.scenario}`);
  process.exit(2);
}
const port = Number(values.port);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error(`--port must be a port number, not ${values.port}`);
  process.exit(2);
}
const token = process.env["SANDTABLE_SESSION_TOKEN"] || undefined;
if (token !== undefined && token.length < 16) {
  console.error("SANDTABLE_SESSION_TOKEN must be at least 16 characters");
  process.exit(2);
}
const devOrigin = values["dev-origin"] === "none" ? null : values["dev-origin"];

const started = Date.now();
let demo;
try {
  demo = await startDemo({
    scenario,
    port,
    devOrigin,
    ...(token !== undefined ? { token } : {}),
    trickleMs: values.still ? null : 20_000,
    appUi: values["app-ui"] === undefined ? null : resolve(values["app-ui"]),
    guide: values.guide === undefined ? null : resolve(values.guide),
    daml: values.daml === undefined ? null : resolve(values.daml),
    // The daemon's own lines are for debugging; the demo prints what to do.
    log: (message) => {
      if (message.startsWith("demo:") || /failed|error/i.test(message)) console.error(message);
    },
  });
} catch (error) {
  const text = error instanceof Error ? error.message : String(error);
  console.error(`the demo did not start: ${text}`);
  if (/EADDRINUSE/.test(text)) console.error(`port ${port} is taken: pass --port 0 for any free port`);
  process.exit(1);
}

const seconds = ((Date.now() - started) / 1000).toFixed(1);
const lines = [
  "",
  `Sandtable demo: network ${demo.network} on fake nodes, no Docker (${scenario} scenario, up in ${seconds} s, ${demo.transactions()} transactions)`,
  "",
  demo.webDist === null
    ? `  Daemon:  ${demo.sessionUrl}  (API only: no apps/web/dist; build it with npm run build -w apps/web)`
    : `  Open:    ${demo.sessionUrl}`,
  ...(devOrigin === null
    ? []
    : [
        "",
        "  With the web dev server, in another terminal:",
        `    SANDTABLE_DAEMON_URL=${demo.url} npm run dev -w apps/web`,
        `    then open ${devOrigin}/#token=${encodeURIComponent(demo.token)}`,
      ]),
  "",
  `  CLI:     npx sandtable status --root ${demo.dir}`,
  "",
  "  Ctrl-C stops the demo and removes its temporary folder.",
  "",
];
console.log(lines.join("\n"));

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    demo.stop().then(
      () => process.exit(0),
      (error: unknown) => {
        console.error(`the demo did not stop cleanly: ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
      },
    );
  });
}

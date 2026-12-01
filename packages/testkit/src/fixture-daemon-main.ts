// Runs the fixture daemon for the web app's development.
//
//   node packages/testkit/src/fixture-daemon-main.ts [--port 4600] [--token <token>] [--step-ms 1500]
//        [--dev-origin http://127.0.0.1:5173]... [--fixture <file.json>] [--spec <path>]
//
// Serves the default fixture unless --fixture names a JSON file holding FixtureData. Prints the URL
// with the token in its fragment, as the daemon does. --dev-origin allows the web dev server's
// origin and may be repeated; it defaults to Vite's http://127.0.0.1:5173. --spec is accepted and
// ignored, so the qualification harness can start this in place of the daemon to test itself.

import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { DEV_ORIGIN_FLAG } from "@sandtable/model";
import { startFixtureDaemon, type FixtureData } from "./fixture-daemon.ts";

const devOrigin = DEV_ORIGIN_FLAG.replace(/^--/, "");
const { values } = parseArgs({
  options: {
    port: { type: "string", default: "4600" },
    token: { type: "string" },
    "step-ms": { type: "string", default: "1500" },
    [devOrigin]: { type: "string", multiple: true },
    fixture: { type: "string" },
    spec: { type: "string" },
  },
});

const token = values.token ?? randomBytes(24).toString("base64url");
const origins = (values[devOrigin] as string[] | undefined) ?? ["http://127.0.0.1:5173"];
const fixtures = values.fixture === undefined ? undefined : (JSON.parse(await readFile(values.fixture, "utf8")) as FixtureData);
const daemon = await startFixtureDaemon({
  port: Number(values.port),
  token,
  stepMs: Number(values["step-ms"]),
  allowedOrigins: origins,
  ...(fixtures ? { fixtures } : {}),
});

console.log(`Fixture daemon on ${daemon.url}/#token=${token}`);
console.log(`Allowed dev origins: ${origins.join(", ")}`);
console.log(`Web app: SANDTABLE_DAEMON_URL=${daemon.url} npm run dev -w apps/web, then open http://127.0.0.1:5173/#token=${token}`);

const stop = (): void => {
  void daemon.close().then(() => process.exit(0));
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

// Setup shared by the suites: write the suite's spec, start the daemon on it, follow its events, and
// at the end stop the network (data kept) and the daemon.

import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { EventLog, buildNetworkFile, buildSpecInput, validSpec, type SpecOptions } from "@sandtable/testkit";
import { qualificationContext, type QualificationContext } from "./context.ts";
import { stopAll } from "./control.ts";
import { DaemonProcess } from "./daemon.ts";
import { freePort } from "./faults.ts";

export const MINUTE = 60_000;
// A cold SV start took 135 s and a change to the set of validators 100 to 230 s in the spike (F14 to
// F16). Plans get generous deadlines; the daemon's own deadlines fail them first.
export const PLAN_TIMEOUT = 15 * MINUTE;

export interface Suite {
  ctx: QualificationContext;
  daemon: DaemonProcess;
  // Reopened after every daemon start.
  events: EventLog;
  // Restarts the daemon and reopens the event stream. With `kill`, the daemon gets SIGKILL first.
  restartDaemon(options?: { kill?: boolean }): Promise<void>;
  close(): Promise<void>;
}

// Writes the spec (network name, port base, validators) into the suite's folder and starts the
// daemon on it. Nothing is brought up yet.
export async function openSuite(name: string, spec: SpecOptions): Promise<Suite> {
  const ctx = qualificationContext(name);
  await mkdir(ctx.workdir, { recursive: true });
  validSpec(buildSpecInput({ ...spec, stack: ctx.stack }));
  const specPath = join(ctx.workdir, "sandtable.json");
  await writeFile(specPath, `${JSON.stringify(buildNetworkFile({ ...spec, stack: ctx.stack }), null, 2)}\n`);
  return openSuiteAt(name, specPath);
}

// Starts the daemon on a spec file the suite has written itself, such as a copy of an example with
// its own network name and port base. Nothing is brought up yet.
export async function openSuiteAt(name: string, specPath: string): Promise<Suite> {
  const ctx = qualificationContext(name);
  await mkdir(ctx.workdir, { recursive: true });
  const daemon = new DaemonProcess({
    command: ctx.daemonCommand,
    cwd: ctx.root,
    specPath,
    port: await freePort(),
    token: randomBytes(24).toString("base64url"),
    logFile: join(ctx.workdir, "daemon.log"),
  });
  await daemon.start();
  const suite: Suite = {
    ctx,
    daemon,
    events: await EventLog.open(daemon.client),
    async restartDaemon(options = {}) {
      await suite.events.close();
      if (options.kill) await daemon.kill("SIGKILL");
      else await daemon.stop();
      await daemon.start();
      suite.events = await EventLog.open(daemon.client);
    },
    async close() {
      await suite.events.close();
      if (!ctx.keep && daemon.running) {
        try {
          await stopAll(daemon.client, PLAN_TIMEOUT);
        } catch (error) {
          console.error(`could not stop the network: ${String(error)}`);
        }
      }
      await daemon.stop();
    },
  };
  return suite;
}

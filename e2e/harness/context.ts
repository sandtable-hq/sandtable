// What a qualification suite needs to know, passed from the harness in environment variables so a
// suite file also runs alone with `node --test e2e/<suite>/<file>.qual.ts`.

import { join, resolve } from "node:path";

export const QUAL_ENV = {
  root: "SANDTABLE_QUAL_ROOT",
  stack: "SANDTABLE_QUAL_STACK",
  workdir: "SANDTABLE_QUAL_WORKDIR",
  // Leave the network running at the end. By default a suite stops it, keeping its data.
  keep: "SANDTABLE_QUAL_KEEP",
  // The command that starts the daemon, split on spaces. The harness appends --spec and --port.
  daemon: "SANDTABLE_DAEMON_COMMAND",
  // A shell command that restarts Docker and returns once it answers again. Without it, the
  // recovery suite's Docker restart is skipped, so recovery cannot pass.
  dockerRestart: "SANDTABLE_QUAL_DOCKER_RESTART",
  // Set to 1 to also bring up the ten-validators network in the lifecycle suite.
  tenValidators: "SANDTABLE_QUAL_TEN_VALIDATORS",
} as const;

export interface QualificationContext {
  root: string;
  stack: string;
  // A folder for this suite's spec and logs.
  workdir: string;
  keep: boolean;
  daemonCommand: string[];
  dockerRestartCommand: string | null;
  tenValidators: boolean;
}

// The default daemon entry, apps/daemon (workstream D).
export const DEFAULT_DAEMON_COMMAND = ["node", "apps/daemon/src/main.ts"];

export function qualificationContext(suite: string, env: NodeJS.ProcessEnv = process.env): QualificationContext {
  const root = resolve(env[QUAL_ENV.root] ?? join(import.meta.dirname, "..", ".."));
  const stack = env[QUAL_ENV.stack];
  if (!stack) throw new Error(`${QUAL_ENV.stack} is not set. Run suites with npm run qualify -- ${suite}`);
  const command = env[QUAL_ENV.daemon]?.trim();
  return {
    root,
    stack,
    workdir: env[QUAL_ENV.workdir] ?? join(root, ".sandtable", "qualification", suite),
    keep: env[QUAL_ENV.keep] === "1",
    daemonCommand: command ? command.split(/\s+/) : DEFAULT_DAEMON_COMMAND,
    dockerRestartCommand: env[QUAL_ENV.dockerRestart]?.trim() || null,
    tenValidators: env[QUAL_ENV.tenValidators] === "1",
  };
}

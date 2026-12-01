// The built-in way `npm run a0` restarts Docker on macOS for the recovery suite's last test, run as
// SANDTABLE_QUAL_DOCKER_RESTART only after the maintainer said yes to it at the prompt. Restarting
// Docker stops every container on the machine, Sandtable's or not.
//
// With Docker Desktop's CLI plugin it runs `docker desktop restart`. Without it, it quits Docker Desktop
// (osascript), waits until `docker info` stops answering, and opens it again. Either way it returns
// once `docker info` answers again, or fails after ten minutes.
//
//   node e2e/a0/docker-restart.ts

import { execFile } from "node:child_process";
import type { CommandRunner } from "../harness/record.ts";

const run: CommandRunner = (command, args) =>
  new Promise((resolve, reject) => {
    execFile(command, args, { timeout: 11 * 60_000 }, (error, stdout, stderr) =>
      error ? reject(new Error(`${command} ${args.join(" ")}: ${stderr || error.message}`)) : resolve(stdout),
    );
  });

export interface RestartDeps {
  run: CommandRunner;
  sleep(ms: number): Promise<void>;
  log(line: string): void;
  now(): number;
}

async function answers(deps: RestartDeps): Promise<boolean> {
  try {
    const text = await deps.run("docker", ["info", "--format", "{{.ServerVersion}}"]);
    return text.trim() !== "";
  } catch {
    return false;
  }
}

async function until(deps: RestartDeps, want: boolean, timeoutMs: number): Promise<boolean> {
  const deadline = deps.now() + timeoutMs;
  while (deps.now() < deadline) {
    if ((await answers(deps)) === want) return true;
    await deps.sleep(3000);
  }
  return false;
}

export async function restartDockerDesktop(deps: RestartDeps): Promise<void> {
  let plugin = true;
  try {
    await deps.run("docker", ["desktop", "version"]);
  } catch {
    plugin = false;
  }
  if (plugin) {
    deps.log("restarting Docker Desktop with docker desktop restart");
    await deps.run("docker", ["desktop", "restart", "--timeout", "600"]);
  } else {
    deps.log("quitting Docker Desktop");
    await deps.run("osascript", ["-e", 'quit app "Docker"']);
    if (!(await until(deps, false, 2 * 60_000))) throw new Error("Docker still answered two minutes after Docker Desktop was asked to quit");
    deps.log("opening Docker Desktop");
    await deps.run("open", ["-a", "Docker"]);
  }
  if (!(await until(deps, true, 10 * 60_000))) throw new Error("docker info did not answer within ten minutes of the restart");
  deps.log("Docker answers again");
}

if (process.argv[1] === import.meta.filename) {
  await restartDockerDesktop({
    run,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: (line) => console.error(line),
    now: () => Date.now(),
  }).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}

// `sandtable open <folder>` and `sandtable check [folder]`: the two commands the CLI runs itself,
// without a daemon to call first (PLAN.md section 18, phase A2).
//
// open   checks the example, starts the daemon for its folder as a child process and stays in the
//        foreground, shows the review, asks (or takes --yes), approves, brings the network up as
//        `sandtable up` does, and prints Sandtable's address and each app's. Ctrl-C stops the daemon,
//        and with it the app gateways.
// check  for example authors: the spec is valid, every file it names exists, and every app's users
//        are seeded on its units. Then the checks features declare (model ExampleCheck), such as the
//        apps feature's check of the guide's links, whose findings are warnings. No daemon.
//
// open reads the apps feature's routes, GET /api/apps/review, POST /api/apps/approve, and GET
// /api/apps. A daemon without that feature answers 404, which open reports as such.

import { randomBytes } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { TOKEN_FRAGMENT_PARAM, TOKEN_HEADER, appsOf, tokenHeaderValue, type ExampleCheck, type NetworkSpec, type Problem } from "@sandtable/model";
import { SPEC_FILE, networkPaths, readDaemonInfo, readSpec, type DaemonInfo } from "@sandtable/store";
import { ApiFailure, CliError, connect, type DaemonClient, type FetchLike } from "./client.ts";

export const APPS_PATHS = { list: "/api/apps", review: "/api/apps/review", approve: "/api/apps/approve" } as const;

// A daemon `open` started, running as a child process.
export interface DaemonProcess {
  // Settles when the process ends, with its exit code.
  exited: Promise<number | null>;
  // Stops it, and resolves once it has ended.
  stop(): Promise<void>;
}

export interface StartDaemonOptions {
  root: string;
  spec: string;
  // A new session token for it, unless the environment already gives one (SANDTABLE_SESSION_TOKEN).
  token: string;
  // Each line it prints.
  log(line: string): void;
}

// ---------------------------------------------------------------------------------------------
// Where the example is

// A folder holds the spec as sandtable.json; a .json file is the spec itself.
export async function specOf(cwd: string, given: string | undefined): Promise<{ root: string; spec: string }> {
  const target = resolve(cwd, given ?? ".");
  const isFile = await lstat(target).then(
    (info) => info.isFile(),
    () => {
      throw new CliError(`${target} does not exist`);
    },
  );
  if (isFile) return { root: dirname(target), spec: target };
  return { root: target, spec: join(target, SPEC_FILE) };
}

// ---------------------------------------------------------------------------------------------
// check

async function kindOf(path: string): Promise<"file" | "folder" | "link" | "other" | null> {
  try {
    const info = await lstat(path);
    return info.isSymbolicLink() ? "link" : info.isFile() ? "file" : info.isDirectory() ? "folder" : "other";
  } catch {
    return null;
  }
}

// What the spec names that is not where it says. Paths are relative to the spec's folder.
export async function fileProblems(spec: NetworkSpec, root: string): Promise<Problem[]> {
  const problems: Problem[] = [];
  const file = async (path: string, at: string): Promise<void> => {
    const kind = await kindOf(join(root, path));
    if (kind === null) problems.push({ path: at, message: `${path} does not exist` });
    else if (kind !== "file") problems.push({ path: at, message: `${path} is not a file` });
  };
  for (const [index, dar] of spec.seed.dars.entries()) await file(dar.path, `seed.dars.${index}.path`);
  for (const [index, app] of appsOf(spec).entries()) {
    const kind = await kindOf(join(root, app.ui.dir));
    if (kind === null) problems.push({ path: `apps.${index}.ui.dir`, message: `${app.ui.dir} does not exist` });
    else if (kind !== "folder") problems.push({ path: `apps.${index}.ui.dir`, message: `${app.ui.dir} is not a folder` });
    else if ((await kindOf(join(root, app.ui.dir, "index.html"))) !== "file")
      problems.push({ path: `apps.${index}.ui.dir`, message: `${app.ui.dir} has no index.html` });
  }
  if (spec.guide !== undefined) await file(spec.guide, "guide");
  return problems;
}

export interface CheckResult {
  spec: NetworkSpec | null;
  problems: Problem[];
  // What the features' checks found. They do not stop the example from opening.
  warnings: Problem[];
}

// A text file of the example for a feature's check: a regular file inside its folder, reached without
// a symbolic link, at most 1 MiB. Null otherwise.
export async function readExampleText(root: string, path: string): Promise<string | null> {
  try {
    const base = await realpath(root);
    const target = resolve(base, path);
    if (!target.startsWith(`${base}${sep}`) || (await realpath(target)) !== target) return null;
    const info = await lstat(target);
    if (!info.isFile() || info.size > 1024 * 1024) return null;
    return await readFile(target, "utf8");
  } catch {
    return null;
  }
}

// The spec's own rules first; the files only once it is valid, since its paths mean nothing before;
// then the features' checks.
export async function checkExample(root: string, specPath: string, checks: readonly ExampleCheck[] = []): Promise<CheckResult> {
  const read = await readSpec(specPath);
  if (!read.ok) return { spec: null, problems: read.problems, warnings: [] };
  const warnings: Problem[] = [];
  for (const check of checks) {
    try {
      warnings.push(...(await check.run({ spec: read.spec, readText: (path) => readExampleText(root, path) })));
    } catch (error) {
      warnings.push({ path: "", message: `the check "${check.name}" could not run: ${error instanceof Error ? error.message : String(error)}` });
    }
  }
  return { spec: read.spec, problems: await fileProblems(read.spec, root), warnings };
}

function problemLines(file: string, problems: readonly Problem[]): string[] {
  return problems.map((problem) => `  ${file}${problem.path === "" ? "" : ` ${problem.path}`}: ${problem.message}`);
}

function summaryOf(spec: NetworkSpec): string {
  const apps = appsOf(spec);
  const parts = [
    `${spec.units.length} unit${spec.units.length === 1 ? "" : "s"}`,
    `${spec.seed.dars.length} DAR${spec.seed.dars.length === 1 ? "" : "s"}`,
    `${apps.length} app${apps.length === 1 ? "" : "s"}`,
    spec.guide === undefined ? "no guide" : `guide ${spec.guide}`,
  ];
  return parts.join(", ");
}

export interface LocalIo {
  cwd: string;
  out(text: string): void;
  err(text: string): void;
}

export async function runCheck(io: LocalIo, folder: string | undefined, checks: readonly ExampleCheck[] = []): Promise<number> {
  const { root, spec } = await specOf(io.cwd, folder);
  const result = await checkExample(root, spec, checks);
  const shown = basename(spec);
  const warn = (): void => {
    if (result.warnings.length === 0) return;
    const one = result.warnings.length === 1;
    io.err(`${result.warnings.length} warning${one ? "" : "s"}, which ${one ? "does" : "do"} not stop it from opening:`);
    for (const line of problemLines(shown, result.warnings)) io.err(line);
  };
  if (result.problems.length > 0) {
    io.err(`${spec} has ${result.problems.length} problem${result.problems.length === 1 ? "" : "s"}:`);
    for (const line of problemLines(shown, result.problems)) io.err(line);
    warn();
    return 1;
  }
  io.out(`${spec} is ready to open: ${result.spec === null ? "" : summaryOf(result.spec)}. Every file it names is there.`);
  warn();
  return 0;
}

// ---------------------------------------------------------------------------------------------
// open

// What open prints of the review. The apps feature's Review, as far as open reads it.
interface ReviewView {
  network: string;
  units: { id: string; kind: string }[];
  dars: {
    path: string;
    on: string[];
    sha256: string | null;
    bytes: number | null;
    mainPackage: { name: string; version: string | null; id: string | null } | null;
  }[];
  apps: { id: string; title: string; uiDir: string; files: number | null; bytes: number | null; links: number; on: string[]; users: string[] }[];
  parties: { alias: string; on: string }[];
  users: { id: string; on: string; rights: string[]; primaryParty: string | null }[];
  guide: { path: string; sha256: string | null; bytes: number | null } | null;
  problems: Problem[];
  approval: { state: string; fingerprint: string | null; approvedAt: string | null; changed: string[]; problem: string | null };
}

interface AppsView {
  apps: { id: string; title: string; url: string | null; status: string; detail: string }[];
}

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kib = bytes / 1024;
  return kib < 1024 ? `${kib < 10 ? kib.toFixed(1) : Math.round(kib)} KiB` : `${(kib / 1024).toFixed(1)} MiB`;
}

export function formatReview(review: ReviewView): string {
  const lines = [`Example: network ${review.network}`, "", "Units"];
  for (const unit of review.units) lines.push(`  ${unit.id}  ${unit.kind === "sv" ? "super validator" : unit.kind}`);
  lines.push("", "DARs");
  if (review.dars.length === 0) lines.push("  none");
  for (const dar of review.dars) {
    const main =
      dar.mainPackage === null ? "no main package named" : `${dar.mainPackage.name}${dar.mainPackage.version === null ? "" : ` ${dar.mainPackage.version}`}`;
    lines.push(`  ${dar.path}  ${main}${dar.bytes === null ? "" : `, ${size(dar.bytes)}`}, to ${dar.on.join(", ")}`);
    if (dar.sha256 !== null) lines.push(`    sha256 ${dar.sha256}`);
  }
  lines.push("", "Apps");
  if (review.apps.length === 0) lines.push("  none");
  for (const app of review.apps) {
    const files = app.files === null || app.bytes === null ? "cannot be read" : `${app.files} file${app.files === 1 ? "" : "s"}, ${size(app.bytes)}`;
    lines.push(
      `  ${app.id}${app.title === app.id ? "" : ` (${app.title})`}  UI ${app.uiDir}: ${files}${app.links > 0 ? `, ${app.links} links never served` : ""}`,
    );
    lines.push(`    reaches ${app.on.join(", ")}; acts as ${app.users.length === 0 ? "no user" : app.users.join(", ")}`);
  }
  lines.push("", "Parties");
  if (review.parties.length === 0) lines.push("  none");
  for (const party of review.parties) lines.push(`  ${party.alias} on ${party.on}`);
  lines.push("", "Users");
  if (review.users.length === 0) lines.push("  none");
  for (const user of review.users) lines.push(`  ${user.id} on ${user.on}: ${user.rights.length === 0 ? "no rights" : user.rights.join(", ")}`);
  lines.push("", `Guide: ${review.guide === null ? "none" : review.guide.path}`);
  lines.push(`Fingerprint: ${review.approval.fingerprint ?? "unknown while files cannot be read"}`);
  return lines.join("\n");
}

export function sessionUrlOf(info: Pick<DaemonInfo, "url" | "token">): string {
  return `${info.url}/#${TOKEN_FRAGMENT_PARAM}=${encodeURIComponent(info.token)}`;
}

// A daemon that answers for this project, or null.
async function runningDaemon(root: string, network: string, fetchImpl: FetchLike): Promise<DaemonInfo | null> {
  let info: DaemonInfo | null;
  try {
    info = await readDaemonInfo(networkPaths(root, network).daemon);
  } catch {
    return null;
  }
  if (info === null) return null;
  try {
    const answer = await fetchImpl(`${info.url}/api/access`, { headers: { [TOKEN_HEADER]: tokenHeaderValue(info.token) } });
    return answer.ok ? info : null;
  } catch {
    return null;
  }
}

export interface OpenIo extends LocalIo {
  fetch: FetchLike;
  sleep(ms: number): Promise<void>;
  ask?: (question: string) => Promise<string>;
  startDaemon?: (options: StartDaemonOptions) => Promise<DaemonProcess>;
  // Resolves when the person asks to stop, with Ctrl-C. Absent: open returns once it is done.
  untilInterrupted?: () => Promise<void>;
  // How long to wait for a daemon to answer. Default 2 minutes: the first start fetches the stack's
  // upstream files.
  daemonStartMs?: number;
}

export interface OpenFlags {
  yes: boolean;
}

// The network up, as `sandtable up` does it. Given by run.ts, which owns the plan runners.
export type BringUp = (client: DaemonClient) => Promise<number>;

const INTERRUPTED = 130;

export async function runOpen(io: OpenIo, folder: string | undefined, flags: OpenFlags, bringUp: BringUp): Promise<number> {
  if (folder === undefined) throw new CliError('"open" needs <folder>: the example\'s folder, with its sandtable.json', 2);
  const { root, spec } = await specOf(io.cwd, folder);
  const checked = await checkExample(root, spec);
  if (checked.spec === null || checked.problems.length > 0) {
    io.err(`${spec} cannot be opened:`);
    for (const line of problemLines(basename(spec), checked.problems)) io.err(line);
    io.err("Nothing was started.");
    return 1;
  }
  const network = checked.spec.name;

  // A daemon that already runs for this network is used as it is, and keeps running afterwards.
  let child: DaemonProcess | null = null;
  const early: string[] = [];
  let live = false;
  const existing = await runningDaemon(root, network, io.fetch);
  if (existing !== null) io.out(`Using the daemon that already runs for network ${network}. It keeps running afterwards.`);
  else {
    if (io.startDaemon === undefined) throw new CliError("this CLI cannot start a daemon here");
    io.out(`Starting Sandtable for network ${network} in ${root} ...`);
    child = await io.startDaemon({
      root,
      spec,
      token: randomBytes(32).toString("base64url"),
      log: (line) => {
        if (live) io.err(`  daemon: ${line}`);
        else early.push(line);
      },
    });
  }
  const stop = async (): Promise<void> => {
    if (child !== null) await child.stop();
  };

  // Whether the person said no to the review, so nothing of the example keeps running.
  let declined = false;
  const flow = async (): Promise<number> => {
    let client: DaemonClient;
    try {
      client = child === null ? await connect(root, io.fetch, spec) : await waitForDaemon(io, root, spec, network, child);
    } catch (error) {
      for (const line of early) io.err(`  daemon: ${line}`);
      throw error;
    }
    const review = await call<ReviewView>(client, "GET", APPS_PATHS.review);
    io.out("");
    io.out(formatReview(review));
    io.out("");
    if (review.problems.length > 0) {
      io.err("The example cannot be approved:");
      for (const line of problemLines(basename(spec), review.problems)) io.err(line);
      return 1;
    }
    if (review.approval.state === "unknown") throw new CliError(review.approval.problem ?? "the approval on record cannot be read");
    if (review.approval.state === "approved")
      io.out(`You approved this example${review.approval.approvedAt === null ? "" : ` on ${review.approval.approvedAt}`}, and it has not changed since.`);
    else {
      if (review.approval.state === "changed") io.out(`It changed since you approved it: ${review.approval.changed.join(", ")}.`);
      io.out(
        "Approving lets its apps be served on their own addresses, acting as the users they declare, and the network is brought up next. If a file of the example changes, it asks again.",
      );
      const yes = flags.yes || (io.ask !== undefined && /^y(es)?$/i.test((await io.ask("Approve this example? [y/N] ")).trim()));
      if (!yes) {
        io.out(io.ask === undefined ? "Nothing was approved: give --yes to approve without being asked." : "Nothing was approved.");
        declined = true;
        return 3;
      }
      await call(client, "POST", APPS_PATHS.approve, { fingerprint: review.approval.fingerprint });
      io.out("Approved.");
    }
    io.out("");
    io.out("Bringing the network up:");
    const code = await bringUp(client);
    const apps = await call<AppsView>(client, "GET", APPS_PATHS.list);
    io.out("");
    io.out(`Sandtable: ${sessionUrlOf(client.info)}`);
    for (const app of apps.apps) io.out(`  ${app.title}: ${app.url ?? "no address yet"} (${app.status}). ${app.detail}`);
    return code;
  };

  const interrupted = io.untilInterrupted?.().then(() => "interrupted" as const);
  let code: number;
  try {
    const result = await (interrupted === undefined ? flow() : Promise.race([flow(), interrupted]));
    if (result === "interrupted") {
      io.out("Stopping.");
      await stop();
      return INTERRUPTED;
    }
    code = result;
  } catch (error) {
    await stop();
    throw error;
  }
  if (child === null) return code;
  if (declined || interrupted === undefined) {
    await stop();
    io.out("Sandtable stopped.");
    return code;
  }
  io.out("");
  io.out(
    "Sandtable runs until you press Ctrl-C, which stops it and the app gateways. The network's containers keep running: stop them first with sandtable down.",
  );
  live = true;
  const ended = await Promise.race([interrupted, child.exited.then((exit) => ({ exit }))]);
  if (ended === "interrupted") {
    io.out("Stopping Sandtable.");
    await stop();
    return code;
  }
  io.err(`The daemon ended by itself, with exit code ${ended.exit ?? "unknown"}.`);
  return 1;
}

async function call<T>(client: DaemonClient, method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  try {
    return await client.call<T>(method, path, body);
  } catch (error) {
    if (error instanceof ApiFailure && error.status === 404 && /no route/.test(error.message))
      throw new CliError("This daemon has no apps feature, so it cannot review or serve an example. Its features are in features/.");
    throw error;
  }
}

// Waits until the daemon the child process runs writes its daemon file and answers.
async function waitForDaemon(io: OpenIo, root: string, spec: string, network: string, child: DaemonProcess): Promise<DaemonClient> {
  let ended: number | null | undefined;
  void child.exited.then((exit) => (ended = exit));
  const deadline = Date.now() + (io.daemonStartMs ?? 120_000);
  for (;;) {
    if (ended !== undefined) throw new CliError(`the daemon did not start: it ended with exit code ${ended ?? "unknown"}`);
    if ((await runningDaemon(root, network, io.fetch)) !== null) return connect(root, io.fetch, spec);
    if (Date.now() > deadline) throw new CliError(`the daemon did not answer within ${Math.round((io.daemonStartMs ?? 120_000) / 1000)} seconds`);
    await io.sleep(200);
  }
}

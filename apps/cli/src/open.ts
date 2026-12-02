// `sandtable open`, `sandtable check`, and `sandtable examples`: the commands the CLI runs itself,
// without a daemon to call first (PLAN.md section 18, phases A2 and A4).
//
// open      gets the example's folder (packages/home fetchExample): a folder in place, a git URL
//           cloned into the home, a spec URL downloaded into it, or an example that ships with
//           Sandtable, such as hello, copied into it, and the files its spec names by URL, each
//           checked against its sha256. Then it checks the example, records it in the
//           recent list, starts the daemon for its folder as a child process and stays in the
//           foreground, shows the review, asks (or takes --yes), approves, brings the network up as
//           `sandtable up` does, and prints Sandtable's address and each app's. Ctrl-C stops the
//           daemon, and with it the app gateways. Without an argument it offers the recent list.
// check     for example authors: the spec is valid, every file it names exists (a file named by URL
//           is downloaded and checked first), every DAR has the sha256 its entry gives, and every
//           app's users are seeded on its units. Then the checks features declare (model
//           ExampleCheck), such as the apps feature's check of the guide's links, whose findings are
//           warnings. No daemon.
// examples  the recent list.
//
// open reads the apps feature's routes, GET /api/apps/review, POST /api/apps/approve, and GET
// /api/apps. A daemon without that feature answers 404, which open reports as such.

import { createHash, randomBytes } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import {
  TOKEN_FRAGMENT_PARAM,
  TOKEN_HEADER,
  appsOf,
  darFieldOf,
  darFileOf,
  darKeyOf,
  guideFileOf,
  guideNameOf,
  tokenHeaderValue,
  uiArchiveOf,
  uiDirOf,
  type ExampleCheck,
  type NetworkSpec,
  type Problem,
} from "@sandtable/model";
import {
  HomeError,
  RecentUnreadable,
  classifySource,
  ensureDownloads,
  fetchExample,
  homePaths,
  openCommand,
  readRecent,
  recordRecent,
  type GitRunner,
  type RecentExample,
} from "@sandtable/home";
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

// What a problem says of a file named by URL whose checked copy is not in the example's folder.
function notDownloaded(url: string): string {
  return `${url} has not been downloaded yet: sandtable open and sandtable check download it and check its sha256`;
}

// What the spec names that is not where it says, and a DAR whose sha256 is not the one its entry
// gives. Paths are relative to the spec's folder; a file named by URL is looked for as its checked
// copy (model darFileOf, uiDirOf, guideFileOf).
export async function fileProblems(spec: NetworkSpec, root: string): Promise<Problem[]> {
  const problems: Problem[] = [];
  const file = async (path: string, shown: string, at: string, byUrl: boolean): Promise<boolean> => {
    const kind = await kindOf(join(root, path));
    if (kind === null) problems.push({ path: at, message: byUrl ? notDownloaded(shown) : `${shown} does not exist` });
    else if (kind !== "file") problems.push({ path: at, message: `${shown} is not a file` });
    return kind === "file";
  };
  for (const [index, dar] of spec.seed.dars.entries()) {
    const key = darKeyOf(dar);
    const found = await file(darFileOf(dar), key, `seed.dars.${index}.${darFieldOf(dar)}`, "url" in dar);
    if (!found || dar.sha256 === undefined) continue;
    const actual = await sha256OfFile(join(root, darFileOf(dar)));
    if (actual !== dar.sha256) problems.push({ path: `seed.dars.${index}.sha256`, message: `${key} has sha256 ${actual}, but the spec says ${dar.sha256}` });
  }
  for (const [index, app] of appsOf(spec).entries()) {
    const dir = uiDirOf(app);
    const archive = uiArchiveOf(app);
    const at = archive === null ? `apps.${index}.ui.dir` : `apps.${index}.ui.archive`;
    const shown = archive === null ? dir : archive.url;
    const kind = await kindOf(join(root, dir));
    if (kind === null) problems.push({ path: at, message: archive === null ? `${dir} does not exist` : notDownloaded(archive.url) });
    else if (kind !== "folder") problems.push({ path: at, message: `${shown} is not a folder` });
    else if ((await kindOf(join(root, dir, "index.html"))) !== "file")
      problems.push({
        path: at,
        message:
          archive === null
            ? `${dir} has no index.html`
            : `the archive ${archive.url} has no index.html at its root: zip the files inside the UI folder, not the folder itself`,
      });
  }
  const guide = guideFileOf(spec);
  const guideName = guideNameOf(spec);
  if (guide !== undefined && guideName !== undefined) await file(guide, guideName, guide === guideName ? "guide" : "guide.url", guide !== guideName);
  return problems;
}

async function sha256OfFile(path: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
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

// Where files named by URL are cached, and how they are fetched. Absent: a spec that names a file by
// URL cannot be checked or opened, and says so.
export interface DownloadIo {
  home?: string | undefined;
  fetch?: FetchLike;
  say?: (line: string) => void;
}

// Puts the files the spec names by URL in the example's folder (packages/home ensureDownloads).
async function downloadProblems(spec: NetworkSpec, root: string, io: DownloadIo): Promise<Problem[]> {
  const needed =
    spec.seed.dars.some((dar) => "url" in dar) ||
    appsOf(spec).some((app) => uiArchiveOf(app) !== null) ||
    (spec.guide !== undefined && typeof spec.guide !== "string");
  if (!needed) return [];
  if (io.home === undefined) return [{ path: "", message: "the spec names files by URL, and this CLI has no Sandtable home to keep them in" }];
  const result = await ensureDownloads(spec, root, {
    cacheDir: homePaths(io.home).cache,
    ...(io.fetch === undefined ? {} : { fetch: io.fetch }),
    ...(io.say === undefined ? {} : { say: io.say }),
  });
  return result.problems;
}

// The spec's own rules first; then the files it names by URL, downloaded and checked; the files only
// once it is valid, since its paths mean nothing before; then the features' checks.
export async function checkExample(root: string, specPath: string, checks: readonly ExampleCheck[] = [], downloads: DownloadIo = {}): Promise<CheckResult> {
  const read = await readSpec(specPath);
  if (!read.ok) return { spec: null, problems: read.problems, warnings: [] };
  const fetched = await downloadProblems(read.spec, root, downloads);
  if (fetched.length > 0) return { spec: read.spec, problems: fetched, warnings: [] };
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
  const guide = guideNameOf(spec);
  const parts = [
    `${spec.units.length} unit${spec.units.length === 1 ? "" : "s"}`,
    `${spec.seed.dars.length} DAR${spec.seed.dars.length === 1 ? "" : "s"}`,
    `${apps.length} app${apps.length === 1 ? "" : "s"}`,
    guide === undefined ? "no guide" : `guide ${guide}`,
  ];
  return parts.join(", ");
}

export interface LocalIo {
  cwd: string;
  out(text: string): void;
  err(text: string): void;
  // The Sandtable home (packages/home sandtableHome): examples fetched from URLs, the download cache,
  // and the recent list. Absent: nothing is fetched and nothing is recorded.
  home?: string | undefined;
  // The person's git, for a git URL. Default: the git on the PATH.
  git?: GitRunner;
  // The examples that ship with Sandtable (packages/install): the folder that holds them, the names
  // `open` takes for them, such as hello, and the template `new` copies. Absent: neither works.
  bundled?: { dir: string; names: readonly string[]; template: string } | undefined;
}

export async function runCheck(io: LocalIo & { fetch?: FetchLike }, folder: string | undefined, checks: readonly ExampleCheck[] = []): Promise<number> {
  const { root, spec } = await specOf(io.cwd, folder);
  const result = await checkExample(root, spec, checks, { home: io.home, ...(io.fetch === undefined ? {} : { fetch: io.fetch }), say: (line) => io.out(line) });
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
    url?: string | null;
    expectedSha256?: string | null;
    on: string[];
    sha256: string | null;
    bytes: number | null;
    mainPackage: { name: string; version: string | null; id: string | null } | null;
  }[];
  apps: {
    id: string;
    title: string;
    uiDir: string;
    archive?: { url: string; sha256: string } | null;
    files: number | null;
    bytes: number | null;
    links: number;
    on: string[];
    users: string[];
  }[];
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
    if (dar.sha256 !== null) lines.push(`    sha256 ${dar.sha256}${dar.expectedSha256 === dar.sha256 ? ", as the spec says" : ""}`);
  }
  lines.push("", "Apps");
  if (review.apps.length === 0) lines.push("  none");
  for (const app of review.apps) {
    const files = app.files === null || app.bytes === null ? "cannot be read" : `${app.files} file${app.files === 1 ? "" : "s"}, ${size(app.bytes)}`;
    const ui = app.archive === undefined || app.archive === null ? `UI ${app.uiDir}` : `UI from the archive ${app.archive.url}`;
    lines.push(`  ${app.id}${app.title === app.id ? "" : ` (${app.title})`}  ${ui}: ${files}${app.links > 0 ? `, ${app.links} links never served` : ""}`);
    if (app.archive !== undefined && app.archive !== null) lines.push(`    sha256 ${app.archive.sha256}, unpacked into ${app.uiDir}`);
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
  // What to say when the web UI the daemon serves is older than its sources, or null. Absent: nothing.
  webBuildWarning?: () => Promise<string | null>;
}

export interface OpenFlags {
  yes: boolean;
  // A git URL or a spec URL: the folder to clone or download into, instead of the home.
  into?: string | undefined;
  // A git URL or a spec URL that was fetched before: pull it, or download the spec again.
  update?: boolean | undefined;
}

// The network up, as `sandtable up` does it. Given by run.ts, which owns the plan runners.
export type BringUp = (client: DaemonClient) => Promise<number>;

const INTERRUPTED = 130;

export async function runOpen(io: OpenIo, given: string | undefined, flags: OpenFlags, bringUp: BringUp): Promise<number> {
  let source = given;
  if (source === undefined) {
    const picked = await pickRecent(io);
    if (typeof picked === "number") return picked;
    source = picked;
  }
  let fetched;
  try {
    if (io.home === undefined && classifySource(source, io.cwd).kind !== "folder")
      throw new CliError("this CLI has no Sandtable home to fetch an example into");
    fetched = await fetchExample(source, {
      cwd: io.cwd,
      home: io.home ?? io.cwd,
      into: flags.into,
      update: flags.update,
      // `open hello` copies the hello example into the home, when no folder named hello is here.
      ...(io.home === undefined || io.bundled === undefined ? {} : { bundled: { dir: io.bundled.dir, names: io.bundled.names } }),
      ...(io.git === undefined ? {} : { git: io.git }),
      fetch: io.fetch,
      say: (line) => io.out(line),
    });
  } catch (error) {
    if (error instanceof HomeError) throw new CliError(error.message, error.kind === "usage" ? 2 : 1);
    throw error;
  }
  const { folder: root, spec } = fetched;
  const checked = await checkExample(root, spec, [], { home: io.home, fetch: io.fetch, say: (line) => io.out(line) });
  if (checked.spec === null || checked.problems.length > 0) {
    io.err(`${spec} cannot be opened:`);
    for (const line of problemLines(basename(spec), checked.problems)) io.err(line);
    io.err("Nothing was started.");
    return 1;
  }
  const network = checked.spec.name;
  if (io.home !== undefined) {
    try {
      await recordRecent(io.home, { folder: root, source: fetched.source.kind === "folder" ? root : fetched.source.text, network, event: "opened" });
    } catch (error) {
      io.err(`It is not added to your recent examples: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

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
    // Printed at once, so the person can watch the network come up in Sandtable while this runs.
    const stale = await io.webBuildWarning?.().catch(() => null);
    if (stale) io.err(stale);
    io.out(`Sandtable is at ${sessionUrlOf(client.info)}`);
    io.out("Open it to watch the network come up. The example's apps are served once it is up.");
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

  // Inside the try: once the daemon has started, anything that fails stops it again.
  let interrupted: Promise<"interrupted"> | undefined;
  let code: number;
  try {
    interrupted = io.untilInterrupted?.().then(() => "interrupted" as const);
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

// ---------------------------------------------------------------------------------------------
// The recent list

// "just now", "5 minutes ago", "3 hours ago", "on 2026-12-01".
export function ago(iso: string, now: number): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (!Number.isFinite(seconds)) return `at ${iso}`;
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  return `on ${iso.slice(0, 10)}`;
}

async function folderExists(folder: string): Promise<boolean> {
  try {
    return (await lstat(folder)).isDirectory();
  } catch {
    return false;
  }
}

// The list as the person reads it: a number, the network, when, the folder, and where it came from.
export function formatRecent(examples: readonly (RecentExample & { exists: boolean })[], now: number): string {
  const lines: string[] = [];
  examples.forEach((example, index) => {
    const name = example.network ?? basename(example.folder);
    const when = `${example.event === "opened" ? "opened" : "fetched, not opened yet,"} ${ago(example.at, now)}`;
    lines.push(`  ${String(index + 1).padStart(2)}. ${name}  ${when}${example.exists ? "" : "  (its folder is gone)"}`);
    lines.push(`      ${openCommand(example.folder)}`);
    if (example.source !== example.folder) lines.push(`      from ${example.source}`);
  });
  return lines.join("\n");
}

async function recentWithFolders(home: string): Promise<(RecentExample & { exists: boolean })[]> {
  const examples = await readRecent(home);
  return Promise.all(examples.map(async (example) => ({ ...example, exists: await folderExists(example.folder) })));
}

// `sandtable open` without an argument: the recent list, and at a terminal, a question. The folder
// picked, or the exit code to end with.
async function pickRecent(io: OpenIo): Promise<string | number> {
  const usage = '"open" needs a folder, a git URL, or a spec URL: sandtable open <folder | git URL | spec URL>';
  if (io.home === undefined) throw new CliError(usage, 2);
  let examples;
  try {
    examples = await recentWithFolders(io.home);
  } catch (error) {
    if (error instanceof RecentUnreadable) throw new CliError(`${usage}. Your recent examples are unknown: ${error.message}`, 2);
    throw error;
  }
  if (examples.length === 0) throw new CliError(`${usage}. You have opened no example yet.`, 2);
  io.out("Your recent examples, newest first:");
  io.out(formatRecent(examples, Date.now()));
  if (io.ask === undefined) {
    io.err(`${usage}. Run one of the commands above.`);
    return 2;
  }
  for (;;) {
    const answer = (await io.ask(`Open which one? A number from 1 to ${examples.length}, or Enter for none: `)).trim();
    if (answer === "") {
      io.out("Nothing was opened.");
      return 0;
    }
    const chosen = /^\d+$/.test(answer) ? examples[Number(answer) - 1] : undefined;
    if (chosen === undefined) io.out(`${answer} is not a number from 1 to ${examples.length}.`);
    else if (!chosen.exists) io.out(`${chosen.folder} is gone. Open it again from its source: sandtable open ${chosen.source}`);
    else return chosen.folder;
  }
}

// `sandtable examples`: the recent list, for people or, with --json, as recent.json holds it.
export async function runExamples(io: LocalIo, json: boolean): Promise<number> {
  if (io.home === undefined) throw new CliError("this CLI has no Sandtable home, so it keeps no recent examples");
  let examples;
  try {
    examples = await recentWithFolders(io.home);
  } catch (error) {
    if (error instanceof RecentUnreadable) throw new CliError(`Your recent examples are unknown: ${error.message}`);
    throw error;
  }
  if (json) {
    io.out(JSON.stringify({ home: io.home, examples }, null, 2));
    return 0;
  }
  if (examples.length === 0) {
    io.out(`You have opened no example yet. Open one with: sandtable open <folder | git URL | spec URL>. They are kept in ${io.home}.`);
    return 0;
  }
  io.out("Your recent examples, newest first:");
  io.out(formatRecent(examples, Date.now()));
  return 0;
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

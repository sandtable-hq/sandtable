// `sandtable start` and `sandtable check`: the commands the CLI runs itself, without a daemon to call
// first (PLAN.md section 18, milestone A, phase A6).
//
// start   for a project folder on this machine: checks its spec, puts the app specs and DARs it names
//         by URL in place, each checked against its sha256, starts the daemon for the folder as a child process
//         and stays in the foreground, prints Sandtable's address at once, and brings the network up as
//         `sandtable up` does, asking before it approves. Ctrl-C stops the daemon, and says what of the
//         network keeps running.
// check   the spec is valid, and with it every app spec a v2 network spec lists, every file it names
//         exists (an app spec or DAR named by URL is downloaded and checked first), and every DAR has
//         the sha256 its entry gives. No daemon.

import { createHash, randomBytes } from "node:crypto";
import { lstat, readFile, rm } from "node:fs/promises";
import { basename, dirname, join, posix, resolve } from "node:path";
import {
  NETWORK_API_VERSION,
  NETWORK_FILE,
  SPEC_API_VERSION,
  TOKEN_FRAGMENT_PARAM,
  TOKEN_HEADER,
  apiVersionOf,
  coreRoutes,
  darFieldOf,
  darFileOf,
  darKeyOf,
  networkFileOf,
  parseNetworkFile,
  parseSpec,
  tokenHeaderValue,
  type AppDef,
  type NetworkSnapshot,
  type NetworkSpec,
  type Problem,
  type SeedDar,
} from "@sandtable/model";
import { ensureAppSpecs, ensureDownloads, homePaths } from "@sandtable/home";
import { SPEC_FILE, networkPaths, readDaemonInfo, readSpec, readTextIfExists, readWorkflows, type DaemonInfo } from "@sandtable/store";
import { CliError, connect, type DaemonClient, type FetchLike } from "./client.ts";

// A daemon `start` started, running as a child process.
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
// Where the project is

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

// What the spec names that is not where it says, and a DAR whose sha256 is not the one its entry
// gives. Paths are relative to the spec's folder; a DAR named by URL is looked for as its checked copy
// (model darFileOf). `nameOf` names a DAR as its file writes it; a missing file also gives the full
// path Sandtable looked for, so a path relative to the wrong folder shows at once.
export async function fileProblems(spec: NetworkSpec, root: string, nameOf: (dar: SeedDar) => string = darKeyOf): Promise<Problem[]> {
  const problems: Problem[] = [];
  for (const [index, dar] of spec.seed.dars.entries()) {
    const key = nameOf(dar);
    const at = `seed.dars.${index}.${darFieldOf(dar)}`;
    const kind = await kindOf(join(root, darFileOf(dar)));
    if (kind === null) {
      problems.push({
        path: at,
        message:
          "url" in dar
            ? `${key} has not been downloaded yet: sandtable start and sandtable check download it and check its sha256`
            : `${key} does not exist: Sandtable looked for ${join(root, darFileOf(dar))}`,
      });
      continue;
    }
    if (kind !== "file") {
      problems.push({ path: at, message: `${key} is not a file` });
      continue;
    }
    if (dar.sha256 === undefined) continue;
    const actual = await sha256OfFile(join(root, darFileOf(dar)));
    if (actual !== dar.sha256) problems.push({ path: `seed.dars.${index}.sha256`, message: `${key} has sha256 ${actual}, but the spec says ${dar.sha256}` });
  }
  return problems;
}

async function sha256OfFile(path: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}

export interface CheckResult {
  spec: NetworkSpec | null;
  apps: AppDef[];
  problems: Problem[];
  // For a valid v1 spec, which is refused: the same network as a v2 sandtable.json, to copy.
  v2Form: string | null;
  // The workflow specs the apps list, and their problems. Apart from the network's problems: a
  // workflow spec never changes the network, so a broken one stops nothing from starting.
  workflows: number;
  workflowProblems: Problem[];
}

// Where files named by URL are cached, and how they are fetched. Absent: a spec that names a file by
// URL cannot be checked or started, and says so.
export interface DownloadIo {
  home?: string | undefined;
  fetch?: FetchLike;
  say?: (line: string) => void;
}

function cacheOptions(io: DownloadIo & { home: string }) {
  return {
    cacheDir: homePaths(io.home).cache,
    ...(io.fetch === undefined ? {} : { fetch: io.fetch }),
    ...(io.say === undefined ? {} : { say: io.say }),
  };
}

const NO_HOME = "the spec names files by URL, and this CLI has no Sandtable home to keep them in";

// Puts the DARs the spec names by URL in the project's folder (packages/home ensureDownloads).
async function downloadProblems(spec: NetworkSpec, root: string, io: DownloadIo): Promise<Problem[]> {
  if (!spec.seed.dars.some((dar) => "url" in dar)) return [];
  if (io.home === undefined) return [{ path: "", message: NO_HOME }];
  return (await ensureDownloads(spec, root, cacheOptions({ ...io, home: io.home }))).problems;
}

// A v2 network spec's app specs named by URL, put in the project's folder before the network is read
// (packages/home ensureAppSpecs). Nothing for a v1 spec, or one whose shape is wrong: reading it says
// why.
async function appSpecProblems(specPath: string, root: string, io: DownloadIo): Promise<Problem[]> {
  const text = await readTextIfExists(specPath);
  if (text === null) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return [];
  }
  if (apiVersionOf(raw) !== NETWORK_API_VERSION) return [];
  const head = parseNetworkFile(raw);
  if (!head.ok || !head.value.apps.some((ref) => "url" in ref)) return [];
  if (io.home === undefined) return [{ file: NETWORK_FILE, path: "", message: NO_HOME }];
  const result = await ensureAppSpecs(head.value, root, cacheOptions({ ...io, home: io.home }));
  return result.problems.map((problem) => ({ ...problem, file: NETWORK_FILE }));
}

// The app specs named by URL first, so the network can be read; then the network's own rules, across
// every file; then the DARs it names by URL, downloaded and checked; the files only once it is valid,
// since its paths mean nothing before. With apps, DARs come from several files, so their problems
// name the DAR, not a place in one file.
export async function checkProject(root: string, specPath: string, downloads: DownloadIo = {}): Promise<CheckResult> {
  const none = { workflows: 0, workflowProblems: [] };
  const apps = await appSpecProblems(specPath, root, downloads);
  if (apps.length > 0) return { spec: null, apps: [], problems: apps, v2Form: null, ...none };
  const read = await readSpec(specPath);
  if (!read.ok) return { spec: null, apps: [], problems: read.problems, v2Form: v2FormOf(read.raw), ...none };
  // With apps, the merged seed's DARs come from several files: a DAR's problem names the first app spec
  // that lists it, with the path as that file writes it, and the others that list it too.
  const composed = read.apps.length > 0;
  const owners = (dar: SeedDar): AppDef[] => read.apps.filter((app) => app.dars.includes(darKeyOf(dar)));
  const nameOf = (dar: SeedDar): string => {
    const owner = owners(dar)[0];
    return owner === undefined || owner.source.kind !== "path" || "url" in dar ? darKeyOf(dar) : posix.relative(posix.dirname(owner.source.path), dar.path);
  };
  const placed = (problems: Problem[]): Problem[] =>
    composed
      ? problems.map((problem) => {
          const index = /^seed\.dars\.(\d+)\./.exec(problem.path)?.[1];
          const dar = index === undefined ? undefined : read.spec.seed.dars[Number(index)];
          const [first, ...others] = dar === undefined ? [] : owners(dar);
          if (first === undefined) return { path: "", message: problem.message };
          const also = others.length === 0 ? "" : `. ${others.map(appFileOf).join(" and ")} ${others.length === 1 ? "lists" : "list"} it too`;
          return { file: appFileOf(first), path: "", message: `${problem.message}${also}` };
        })
      : problems;
  const fetched = await downloadProblems(read.spec, root, downloads);
  if (fetched.length > 0) return { spec: read.spec, apps: read.apps, problems: placed(fetched), v2Form: null, ...none };
  const workflows = await readWorkflows(dirname(specPath), read);
  return {
    spec: read.spec,
    apps: read.apps,
    problems: placed(await fileProblems(read.spec, root, composed ? nameOf : darKeyOf)),
    v2Form: null,
    workflows: read.workflows.length,
    workflowProblems: workflows.ok ? [] : workflows.problems,
  };
}

// An app spec as the network spec names it: its path or its URL.
function appFileOf(app: AppDef): string {
  return app.source.kind === "path" ? app.source.path : app.source.url;
}

// A valid v1 spec as a v2 sandtable.json, or null for anything else.
function v2FormOf(raw: unknown): string | null {
  if (apiVersionOf(raw) !== SPEC_API_VERSION) return null;
  const parsed = parseSpec(raw);
  if (!parsed.ok) return null;
  try {
    return JSON.stringify(networkFileOf(raw as Parameters<typeof networkFileOf>[0]), null, 2);
  } catch {
    return null;
  }
}

function printV2Form(io: Pick<LocalIo, "err">, result: CheckResult): void {
  if (result.v2Form === null) return;
  io.err("");
  io.err("The same network as sandtable/v2, to write over sandtable.json:");
  io.err(result.v2Form);
}

function problemLines(file: string, problems: readonly Problem[]): string[] {
  return problems.map((problem) => `  ${problem.file ?? file}${problem.path === "" ? "" : ` ${problem.path}`}: ${problem.message}`);
}

function summaryOf(spec: NetworkSpec, apps: readonly AppDef[]): string {
  const validators = spec.units.filter((unit) => unit.kind === "validator").length;
  return [
    ...(apps.length === 0 ? [] : [`${apps.length} app${apps.length === 1 ? "" : "s"} (${apps.map((app) => app.id).join(", ")})`]),
    `an SV and ${validators} validator${validators === 1 ? "" : "s"}`,
    `${spec.seed.parties.length} part${spec.seed.parties.length === 1 ? "y" : "ies"}`,
    `${spec.seed.users.length} user${spec.seed.users.length === 1 ? "" : "s"}`,
    `${spec.seed.dars.length} DAR${spec.seed.dars.length === 1 ? "" : "s"}`,
  ].join(", ");
}

export interface LocalIo {
  cwd: string;
  out(text: string): void;
  err(text: string): void;
  // The Sandtable home (packages/home sandtableHome): the download cache. Absent: nothing named by
  // URL can be fetched.
  home?: string | undefined;
}

export async function runCheck(io: LocalIo & { fetch?: FetchLike }, folder: string | undefined): Promise<number> {
  const { root, spec } = await specOf(io.cwd, folder);
  const result = await checkProject(root, spec, { home: io.home, ...(io.fetch === undefined ? {} : { fetch: io.fetch }), say: (line) => io.out(line) });
  if (result.problems.length > 0) {
    io.err(`${spec} has ${result.problems.length} problem${result.problems.length === 1 ? "" : "s"}:`);
    for (const line of problemLines(basename(spec), result.problems)) io.err(line);
    printV2Form(io, result);
    return 1;
  }
  io.out(`${spec} is ready to start: ${result.spec === null ? "" : summaryOf(result.spec, result.apps)}. Every file it names is there.`);
  if (result.workflowProblems.length > 0) {
    io.err(workflowProblemsLine(result));
    for (const line of problemLines(basename(spec), result.workflowProblems)) io.err(line);
    return 1;
  }
  if (result.workflows > 0) io.out(`Its ${result.workflows === 1 ? "workflow spec is" : `${result.workflows} workflow specs are`} sound.`);
  return 0;
}

function workflowProblemsLine(result: CheckResult): string {
  const count = result.workflowProblems.length;
  return `Its workflow specs have ${count} problem${count === 1 ? "" : "s"}. They change nothing on the network, which starts without them, but the Workflows screen shows only the sound ones:`;
}

// ---------------------------------------------------------------------------------------------
// start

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

export interface StartIo extends LocalIo {
  fetch: FetchLike;
  sleep(ms: number): Promise<void>;
  startDaemon?: (options: StartDaemonOptions) => Promise<DaemonProcess>;
  // Resolves when the person asks to stop, with Ctrl-C. Absent: start returns once it is done.
  untilInterrupted?: () => Promise<void>;
  // How long to wait for a daemon to answer. Default 2 minutes: the first start fetches the stack's
  // upstream files.
  daemonStartMs?: number;
  // What to say when the web UI the daemon serves is older than its sources, or null. Absent: nothing.
  webBuildWarning?: () => Promise<string | null>;
}

// The network up, as `sandtable up` does it. Given by run.ts, which owns the plan runners.
export type BringUp = (client: DaemonClient) => Promise<number>;

const INTERRUPTED = 130;

// Statuses of a unit whose containers are up.
const UP: ReadonlySet<string> = new Set(["running", "degraded", "creating", "joining", "removing", "orphaned", "stray"]);

// Statuses of a host whose container is up. A stray host runs although the network is stopped.
const HOST_UP: ReadonlySet<string> = new Set(["running", "degraded", "creating", "stray"]);

// What of the network keeps running once the daemon stops: its containers, which nothing stops but a
// plan. The shared processes count even when no unit runs in them, as after a first start stopped
// before the SV was ready. Null when the daemon cannot say.
export async function stillRunning(client: DaemonClient): Promise<string | null> {
  try {
    const network = await client.call<NetworkSnapshot>("GET", coreRoutes.network.path);
    const running = network.units.filter((unit) => UP.has(unit.status));
    const hosts = network.hosts.filter((host) => HOST_UP.has(host.status)).map((host) => host.name);
    if (running.length === 0 && hosts.length === 0) {
      const unknown = network.units.some((unit) => unit.status === "unknown") || network.hosts.some((host) => host.status === "unknown");
      return unknown ? null : `Network ${network.name} is not running.`;
    }
    const what =
      running.length > 0
        ? `with its ${running.length} unit${running.length === 1 ? "" : "s"}`
        : `with its shared processes ${hosts.join(", ")}, though no unit runs`;
    return `Network ${network.name} keeps running, ${what}: their containers stay up and hold their memory. To stop them, keeping their data, run sandtable down while Sandtable runs: start it again with sandtable start.`;
  } catch {
    return null;
  }
}

export async function runStart(io: StartIo, given: string | undefined, bringUp: BringUp): Promise<number> {
  const { root, spec } = await specOf(io.cwd, given);
  const checked = await checkProject(root, spec, { home: io.home, fetch: io.fetch, say: (line) => io.out(line) });
  if (checked.spec === null || checked.problems.length > 0) {
    io.err(`${spec} cannot be started:`);
    for (const line of problemLines(basename(spec), checked.problems)) io.err(line);
    printV2Form(io, checked);
    io.err("Nothing was started.");
    return 1;
  }
  const network = checked.spec.name;
  if (checked.workflowProblems.length > 0) {
    io.err(workflowProblemsLine(checked));
    for (const line of problemLines(basename(spec), checked.workflowProblems)) io.err(line);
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
  let client: DaemonClient | null = null;
  const stop = async (): Promise<void> => {
    if (child === null) return;
    const left = client === null ? null : await stillRunning(client);
    await child.stop();
    if (left !== null) io.out(left);
  };

  const flow = async (): Promise<number> => {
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
    io.out("Open it to watch the network come up.");
    io.out("");
    io.out("Bringing the network up:");
    const code = await bringUp(client);
    io.out("");
    io.out(`Sandtable: ${sessionUrlOf(client.info)}`);
    io.out("Connect your apps from its Connect screen, or with sandtable env.");
    return code;
  };

  // Inside the try: once the daemon has started, anything that fails stops it again.
  let interrupted: Promise<"interrupted"> | undefined;
  let code: number;
  try {
    interrupted = io.untilInterrupted?.().then(() => "interrupted" as const);
    const result = await (interrupted === undefined ? flow() : Promise.race([flow(), interrupted]));
    if (result === "interrupted") {
      io.out("Stopping Sandtable.");
      await stop();
      return INTERRUPTED;
    }
    code = result;
  } catch (error) {
    await stop();
    throw error;
  }
  if (child === null) return code;
  if (interrupted === undefined) {
    await stop();
    io.out("Sandtable stopped.");
    return code;
  }
  io.out("");
  io.out(
    "Sandtable runs until you press Ctrl-C, which stops it. The network's containers keep running: to stop them, run sandtable down in another terminal first.",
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

// Waits until the daemon the child process runs writes its daemon file and answers.
// ---------------------------------------------------------------------------------------------
// destroy

// The plan that deletes the network, through the daemon: given by run.ts, which owns the plan runners.
export type DestroyFlow = (client: DaemonClient, network: string) => Promise<number>;

// `sandtable destroy`: deletes a project folder's network through its daemon, so the same plan,
// ownership check, and journal run as for every other change. With no daemon running, one is started
// for it and stopped afterwards, and then the network's folder in .sandtable/ is removed as well, so
// nothing of the network is left. While the person's own daemon runs, that folder stays.
export async function runDestroy(io: StartIo, given: string | undefined, destroy: DestroyFlow): Promise<number> {
  const { root, spec } = await specOf(io.cwd, given);
  const read = await readSpec(spec);
  if (!read.ok) {
    io.err(`${spec} does not parse, so the network it names is not known:`);
    for (const line of problemLines(basename(spec), read.problems)) io.err(line);
    io.err("sandtable list finds networks by what Docker holds, and sandtable destroy --orphaned deletes those whose folder is gone.");
    return 1;
  }
  const network = read.spec.name;
  const paths = networkPaths(root, network);
  const existing = await runningDaemon(root, network, io.fetch);
  if (existing === null && (await readTextIfExists(paths.state)) === null) {
    io.out(
      `Sandtable records no network ${network} in ${root}: it was never created here, or it was destroyed already. sandtable list shows the networks on this machine.`,
    );
    return 0;
  }
  let child: DaemonProcess | null = null;
  const early: string[] = [];
  if (existing !== null) io.out(`Using the daemon that already runs for network ${network}. It keeps running afterwards.`);
  else {
    if (io.startDaemon === undefined) throw new CliError("this CLI cannot start a daemon here");
    io.out(`Starting Sandtable for network ${network} in ${root} ...`);
    child = await io.startDaemon({ root, spec, token: randomBytes(32).toString("base64url"), log: (line) => early.push(line) });
  }
  let code: number;
  try {
    let client: DaemonClient;
    try {
      client = child === null ? await connect(root, io.fetch, spec) : await waitForDaemon(io, root, spec, network, child);
    } catch (error) {
      for (const line of early) io.err(`  daemon: ${line}`);
      throw error;
    }
    code = await destroy(client, network);
  } finally {
    if (child !== null) await child.stop();
  }
  if (code !== 0) return code;
  if (child === null) {
    io.out(`Sandtable still runs for this folder, so ${paths.dir} stays. Once you stop it with Ctrl-C, you can delete that folder.`);
    return code;
  }
  // The network's own folder: its rendered configuration, plans, and journal. The spec, the lock, and
  // .sandtable/cache are left: they are the project's, and the next network uses them.
  await rm(paths.dir, { recursive: true, force: true });
  io.out(`Removed ${paths.dir}.`);
  return code;
}

async function waitForDaemon(io: StartIo, root: string, spec: string, network: string, child: DaemonProcess): Promise<DaemonClient> {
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

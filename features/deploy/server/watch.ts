// Watch mode (PLAN.md section 18, phase A4). Off until the person turns it on from their own session.
// While it is on, it watches the Daml project of each seed DAR, rebuilds it with the author's dpm when
// its sources change, writes the new DAR to the path the spec names, and uploads and vets it on the
// validators the seed entry names, through the same upload as `deploy dar`. It keeps a short history
// of builds: what triggered each, how long it took, dpm's output when it failed, the new main
// package, and what each validator answered.
//
// - A build that fails uploads nothing, and leaves the DAR on disk as it was: dpm writes into the
//   network's state folder, and the DAR is replaced only after a build that worked.
// - One build runs at a time. A change during a build is remembered, and one more build follows.
// - A participant refuses a changed package whose name and version it already has. The refusal is
//   explained from the node's error, and a new patch version in daml.yaml is offered as a separate
//   action. It is never made by itself. Which code the pinned participant answers with is to be
//   checked on a live network (shared/watch.ts, SAME_VERSION_CODES).
// - It is off again after the daemon restarts.

import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { ServerContext } from "@sandtable/model";
import { DEPLOY_TOPICS } from "../shared/routes.ts";
import { joinNames } from "../shared/view.ts";
import {
  bumpPatch,
  refusalOf,
  WATCH_HISTORY_LIMIT,
  type DpmStatus,
  type WatchActivity,
  type WatchBuild,
  type WatchBumpOffer,
  type WatchBumpRequest,
  type WatchBumpResponse,
  type WatchedDar,
  type WatchOutcome,
  type WatchPackage,
  type WatchStatus,
  type WatchTrigger,
  type WatchUnitResult,
} from "../shared/watch.ts";
import { errorText, type DeployDeps } from "./context.ts";
import { sha256Of } from "./dar-store.ts";
import { uploadDar } from "./dars.ts";
import { invalid, notFound } from "./errors.ts";
import { Debouncer, isSourceChange, realTimers, watchFolder, type FolderWatcher, type SourceRules, type Timers, type WatchFolder } from "./watch-files.ts";
import {
  bumpVersion,
  DarReadError,
  findProject,
  nestedProjects,
  normalizeSource,
  parseDamlYaml,
  projectAnswer,
  readDarPackage,
  seedDarsOf,
  specRelative,
  VersionEditError,
  type Discovery,
  type FoundProject,
  type SeedDar,
} from "./watch-project.ts";
import { cleanOutput, DPM_MISSING, errorLine, findDpm, runDpmBuild, type BuildRunner, type DpmLocation } from "./watch-runner.ts";

export interface WatchOptions {
  // Runs dpm. Tests pass a function that writes a DAR.
  runner?: BuildRunner;
  findDpm?: () => Promise<DpmLocation | null>;
  watchFolder?: WatchFolder;
  // How long sources must stay unchanged before a build starts. Defaults to 300 ms.
  debounceMs?: number;
  timers?: Timers;
  // A build that takes longer is stopped. Defaults to 10 minutes.
  buildTimeoutMs?: number;
  newId?: () => string;
}

// How many changed files a trigger names.
const TRIGGER_FILES = 5;

interface Entry {
  seed: SeedDar;
  project: FoundProject | null;
  problem: string | null;
  current: WatchPackage | null;
  rules: SourceRules | null;
  watcher: FolderWatcher | null;
  debouncer: Debouncer | null;
  activity: WatchActivity;
  // The trigger of the build that waits in the queue.
  queued: WatchTrigger | null;
  // A change that arrived during this entry's build: one more build follows.
  pending: WatchTrigger | null;
}

interface Running {
  entry: Entry;
  controller: AbortController;
  done: Promise<void>;
}

function merged(a: WatchTrigger | null, b: WatchTrigger): WatchTrigger {
  if (a === null) return b;
  if (a.kind === "request" || b.kind === "request") return { kind: "request" };
  const files = [...new Set([...a.files, ...b.files])].sort();
  return { kind: "change", files: files.slice(0, TRIGGER_FILES), more: a.more + b.more + Math.max(0, files.length - TRIGGER_FILES) };
}

function changeTrigger(files: string[]): WatchTrigger {
  return { kind: "change", files: files.slice(0, TRIGGER_FILES), more: Math.max(0, files.length - TRIGGER_FILES) };
}

function dpmStatus(dpm: DpmLocation | null): DpmStatus {
  return dpm === null ? { found: false, message: DPM_MISSING } : { found: true, path: dpm.path, from: dpm.from };
}

// What the spec's seed says about DARs, to tell when it changed since watch mode was turned on.
function seedKey(seeds: readonly SeedDar[]): string {
  return JSON.stringify(seeds.map((seed) => [seed.file, [...seed.on].sort()]));
}

function label(main: WatchPackage): string {
  return `${main.name} ${main.version}`;
}

// Replaces a file in one step, so nothing reads half a DAR.
async function writeAtomically(file: string, bytes: Uint8Array): Promise<void> {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, bytes);
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

export class WatchService {
  readonly #deps: DeployDeps;
  readonly #runner: BuildRunner;
  readonly #findDpm: () => Promise<DpmLocation | null>;
  readonly #watchFolder: WatchFolder;
  readonly #debounceMs: number;
  readonly #timers: Timers;
  readonly #buildTimeoutMs: number;
  readonly #newId: () => string;

  #ctx: ServerContext | null = null;
  #on = false;
  #since: string | null = null;
  #dpm: DpmLocation | null = null;
  #seedKey: string | null = null;
  #entries: Entry[] = [];
  #history: WatchBuild[] = [];
  #queue: Entry[] = [];
  #running: Running | null = null;
  #publishing: Promise<void> = Promise.resolve();
  #toggling: Promise<unknown> = Promise.resolve();

  constructor(deps: DeployDeps, options: WatchOptions = {}) {
    this.#deps = deps;
    this.#runner = options.runner ?? runDpmBuild;
    this.#findDpm = options.findDpm ?? (() => findDpm());
    this.#watchFolder = options.watchFolder ?? watchFolder;
    this.#debounceMs = options.debounceMs ?? 300;
    this.#timers = options.timers ?? realTimers;
    this.#buildTimeoutMs = options.buildTimeoutMs ?? 10 * 60 * 1000;
    this.#newId = options.newId ?? (() => randomUUID());
  }

  get on(): boolean {
    return this.#on;
  }

  async status(ctx: ServerContext): Promise<WatchStatus> {
    const { specDir } = await this.#deps.paths(ctx);
    const spec = await ctx.network.spec();
    const seeds = seedDarsOf(spec, specDir);
    const notes: string[] = [];
    let dars: WatchedDar[];
    let dpm: DpmLocation | null;
    if (this.#on) {
      dars = this.#entries.map((entry) => this.#answer(entry, specDir));
      dpm = this.#dpm;
      if (seedKey(seeds) !== this.#seedKey)
        notes.push("The spec's seed DARs changed since watch mode was turned on. Turn it off and on again to watch what the spec names now.");
    } else {
      dars = await Promise.all(
        seeds.map(async (seed) => {
          const found = await findProject(seed, specDir);
          return this.#answer(this.#entryOf(seed, found), specDir);
        }),
      );
      dpm = await this.#findDpm();
    }
    if (seeds.length === 0)
      notes.push(
        "The spec's seed names no DAR file, so watch mode has nothing to watch. Add one under seed.dars by its path, built from a Daml project inside the spec's folder.",
      );
    return { on: this.#on, since: this.#since, dpm: dpmStatus(dpm), dars, builds: structuredClone(this.#history), notes };
  }

  // Turning on and off happen one at a time, so two requests at once never watch a folder twice.
  start(ctx: ServerContext): Promise<WatchStatus> {
    return this.#oneAtATime(() => this.#start(ctx));
  }

  stop(ctx: ServerContext): Promise<WatchStatus> {
    return this.#oneAtATime(() => this.#stop(ctx));
  }

  #oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#toggling.then(work, work);
    this.#toggling = next.catch(() => undefined);
    return next;
  }

  async #start(ctx: ServerContext): Promise<WatchStatus> {
    this.#ctx = ctx;
    if (this.#on) return this.status(ctx);
    const dpm = await this.#findDpm();
    if (dpm === null) throw invalid(DPM_MISSING);
    const { specDir } = await this.#deps.paths(ctx);
    const seeds = seedDarsOf(await ctx.network.spec(), specDir);
    if (seeds.length === 0)
      throw invalid(
        "The spec's seed names no DAR file, so there is nothing to watch. Add one under seed.dars by its path, built from a Daml project inside the spec's folder",
      );
    const entries = await Promise.all(seeds.map(async (seed) => this.#entryOf(seed, await findProject(seed, specDir))));
    if (entries.every((entry) => entry.project === null))
      throw invalid(`No seed DAR has a Daml project watch mode can find. ${entries.map((entry) => entry.problem).join(". ")}`);

    for (const entry of entries) {
      const project = entry.project;
      if (project === null) continue;
      entry.rules = { source: project.source, nested: await nestedProjects(project.dir) };
      entry.debouncer = new Debouncer(this.#debounceMs, (files) => this.#enqueue(entry, changeTrigger(files)), this.#timers);
      try {
        entry.watcher = this.#watchFolder(
          project.dir,
          (path) => this.#changed(entry, path),
          (error) => this.#watchFailed(entry, error),
        );
      } catch (error) {
        entry.problem = `Its folder cannot be watched: ${errorText(error)}`;
        entry.debouncer = null;
      }
    }
    this.#entries = entries;
    this.#dpm = dpm;
    this.#seedKey = seedKey(seeds);
    this.#on = true;
    this.#since = this.#deps.now().toISOString();
    const watched = entries.filter((entry) => entry.watcher !== null).map((entry) => specRelative(specDir, entry.project?.dir ?? specDir));
    ctx.log(`deploy: watch mode on, watching ${watched.join(", ") || "nothing"} with ${dpm.path}`);
    this.#publish();
    return this.status(ctx);
  }

  async #stop(ctx: ServerContext): Promise<WatchStatus> {
    this.#ctx = ctx;
    if (this.#on) {
      await this.#halt();
      ctx.log("deploy: watch mode off");
      this.#publish();
    }
    return this.status(ctx);
  }

  // Builds now: one seed DAR's project, or every watched one.
  async build(ctx: ServerContext, dar: string | undefined): Promise<WatchStatus> {
    this.#ctx = ctx;
    if (!this.#on) throw invalid("Watch mode is off. Turn it on first: it builds with dpm and uploads to the validators the spec names");
    const { specDir } = await this.#deps.paths(ctx);
    let targets = this.#entries;
    if (dar !== undefined) {
      const file = resolve(specDir, dar);
      targets = this.#entries.filter((entry) => entry.seed.file === file);
      if (targets.length === 0) throw notFound(`${dar} is not a seed DAR that watch mode watches`);
    }
    const buildable = targets.filter((entry) => entry.project !== null && entry.watcher !== null);
    if (buildable.length === 0) throw invalid(targets.map((entry) => entry.problem ?? `${entry.seed.dar} cannot be built`).join(". "));
    for (const entry of buildable) this.#enqueue(entry, { kind: "request" });
    return this.status(ctx);
  }

  // The next patch version in the daml.yaml of a seed DAR's project. Only on request.
  async bump(ctx: ServerContext, request: WatchBumpRequest): Promise<WatchBumpResponse> {
    this.#ctx = ctx;
    const { specDir } = await this.#deps.paths(ctx);
    const file = resolve(specDir, request.dar);
    const entry = this.#entries.find((candidate) => candidate.seed.file === file);
    let project: FoundProject | null;
    let problem: string | null;
    if (entry !== undefined) {
      project = entry.project;
      problem = entry.problem;
    } else {
      const seed = seedDarsOf(await ctx.network.spec(), specDir).find((candidate) => candidate.file === file);
      if (seed === undefined) throw notFound(`${request.dar} is not a DAR the spec's seed names`);
      const found = await findProject(seed, specDir);
      project = found.found ? found.project : null;
      problem = found.found ? null : found.problem;
    }
    if (project === null) throw invalid(problem ?? `${request.dar} has no Daml project watch mode can find`);
    let bumped: { from: string; to: string };
    try {
      bumped = await bumpVersion(project.yamlFile, request.from);
    } catch (error) {
      if (error instanceof VersionEditError) throw invalid(error.message);
      throw invalid(`${specRelative(specDir, project.yamlFile)} cannot be changed: ${errorText(error)}`);
    }
    project.version = bumped.to;
    const yaml = specRelative(specDir, project.yamlFile);
    ctx.log(`deploy: watch: ${yaml} version ${bumped.from} -> ${bumped.to}`);
    this.#publish();
    return { file: yaml, from: bumped.from, to: bumped.to, rebuilds: this.#on && entry !== undefined && entry.watcher !== null };
  }

  // The deploy module's service: watch mode stops when the daemon stops, and the daemon waits for a
  // running dpm to end.
  run(ctx: ServerContext, signal: AbortSignal): { stopped: Promise<void> } {
    this.#ctx ??= ctx;
    const stopped = new Promise<void>((done) => {
      const halt = (): void => {
        this.#halt().then(done, done);
      };
      if (signal.aborted) halt();
      else signal.addEventListener("abort", halt, { once: true });
    });
    return { stopped };
  }

  // Resolves once no build runs or waits and every event is published. For tests and for stopping.
  async settled(): Promise<void> {
    for (;;) {
      const running = this.#running;
      if (running !== null) {
        await running.done;
        continue;
      }
      const publishing = this.#publishing;
      await publishing;
      if (this.#running === null && this.#publishing === publishing) return;
    }
  }

  // ---------------------------------------------------------------------------------------------

  #entryOf(seed: SeedDar, found: Discovery): Entry {
    return {
      seed,
      project: found.found ? found.project : null,
      problem: found.found ? null : found.problem,
      current: found.current,
      rules: null,
      watcher: null,
      debouncer: null,
      activity: "idle",
      queued: null,
      pending: null,
    };
  }

  #answer(entry: Entry, specDir: string): WatchedDar {
    return {
      dar: entry.seed.dar,
      on: [...entry.seed.on],
      project: entry.project === null ? null : projectAnswer(specDir, entry.project),
      problem: entry.problem,
      current: entry.current === null ? null : { ...entry.current },
      activity: entry.activity,
      pending: entry.pending !== null,
    };
  }

  async #halt(): Promise<void> {
    this.#on = false;
    this.#since = null;
    for (const entry of this.#entries) {
      entry.debouncer?.cancel();
      entry.watcher?.close();
      entry.watcher = null;
      entry.queued = null;
      entry.pending = null;
      if (entry.activity === "waiting" || entry.activity === "queued") entry.activity = "idle";
    }
    this.#queue = [];
    const running = this.#running;
    running?.controller.abort();
    await running?.done;
    this.#entries = [];
  }

  #changed(entry: Entry, path: string | null): void {
    if (!this.#on || path === null || entry.rules === null || entry.debouncer === null) return;
    if (!isSourceChange(path, entry.rules)) return;
    const first = entry.debouncer.add(path.replace(/\\/g, "/"));
    if (first && entry.activity === "idle") {
      entry.activity = "waiting";
      this.#publish();
    }
  }

  #watchFailed(entry: Entry, error: Error): void {
    entry.debouncer?.cancel();
    entry.watcher?.close();
    entry.watcher = null;
    entry.problem = `Watching its folder stopped: ${error.message}. Turn watch mode off and on again`;
    if (entry.activity === "waiting") entry.activity = "idle";
    this.#ctx?.log(`deploy: watch: ${entry.seed.dar}: ${entry.problem}`);
    this.#publish();
  }

  #enqueue(entry: Entry, trigger: WatchTrigger): void {
    if (!this.#on || entry.project === null) return;
    if (this.#running?.entry === entry) {
      entry.pending = merged(entry.pending, trigger);
      this.#publish();
      return;
    }
    if (entry.queued !== null) {
      entry.queued = merged(entry.queued, trigger);
      return;
    }
    entry.queued = trigger;
    entry.activity = "queued";
    this.#queue.push(entry);
    this.#pump();
    this.#publish();
  }

  #pump(): void {
    if (this.#running !== null) return;
    const entry = this.#queue.shift();
    if (entry === undefined) return;
    const trigger = entry.queued ?? { kind: "request" };
    entry.queued = null;
    const running: Running = { entry, controller: new AbortController(), done: Promise.resolve() };
    this.#running = running;
    running.done = this.#build(entry, trigger, running.controller.signal)
      .catch((error: unknown) => this.#ctx?.log(`deploy: watch: ${entry.seed.dar}: the build failed: ${errorText(error)}`))
      .finally(() => {
        this.#running = null;
        entry.activity = entry.debouncer?.waiting ? "waiting" : "idle";
        const pending = entry.pending;
        entry.pending = null;
        if (pending !== null && this.#on) this.#enqueue(entry, pending);
        this.#pump();
        this.#publish();
      });
  }

  async #build(entry: Entry, trigger: WatchTrigger, signal: AbortSignal): Promise<void> {
    const ctx = this.#ctx;
    const project = entry.project;
    const dpm = this.#dpm;
    if (ctx === null || project === null || dpm === null) return;
    const paths = await this.#deps.paths(ctx);
    const record: WatchBuild = {
      id: this.#newId(),
      dar: entry.seed.dar,
      project: specRelative(paths.specDir, project.dir),
      trigger,
      startedAt: this.#deps.now().toISOString(),
      finishedAt: null,
      durationMs: null,
      outcome: null,
      summary: null,
      output: null,
      sha256: null,
      mainPackage: null,
      units: [],
      bump: null,
    };
    this.#history.unshift(record);
    this.#history.splice(WATCH_HISTORY_LIMIT);
    entry.activity = "building";
    this.#publish();
    const started = performance.now();
    const finish = (outcome: WatchOutcome, summary: string, output: string | null = null): void => {
      record.outcome = outcome;
      record.summary = summary;
      record.output = output;
      record.finishedAt = this.#deps.now().toISOString();
      record.durationMs = Math.round(performance.now() - started);
      ctx.log(`deploy: watch: ${record.project}: ${summary}`);
    };

    // daml.yaml may have changed since watch mode started: its version, after a bump, or its source.
    const yaml = await readFile(project.yamlFile, "utf8")
      .then(parseDamlYaml)
      .catch(() => null);
    if (yaml !== null) {
      project.version = yaml.version;
      project.sdkVersion = yaml.sdkVersion;
      project.source = normalizeSource(yaml.source);
      if (entry.rules !== null) entry.rules = { ...entry.rules, source: project.source };
    }

    const outDir = join(paths.stateDir, "watch");
    const output = join(outDir, `${createHash("sha256").update(entry.seed.file).digest("hex").slice(0, 16)}.dar`);
    try {
      await mkdir(outDir, { recursive: true });
      await rm(output, { force: true });
    } catch (error) {
      finish("build-failed", `Sandtable cannot write its build folder ${outDir}: ${errorText(error)}. Nothing was built or uploaded.`);
      return;
    }
    const result = await this.#runner({ dpm: dpm.path, dir: project.dir, output, signal, timeoutMs: this.#buildTimeoutMs });
    const text = cleanOutput(result.output);
    if (result.aborted || signal.aborted) {
      finish("cancelled", "Watch mode stopped during the build. Nothing was uploaded, and the DAR on disk is as it was.");
      return;
    }
    if (result.error !== null) {
      finish("build-failed", `dpm could not be started: ${result.error}. Nothing was uploaded.`, text || null);
      return;
    }
    if (result.timedOut) {
      finish(
        "build-failed",
        `dpm did not finish within ${Math.round(this.#buildTimeoutMs / 60000)} minutes and was stopped. Nothing was uploaded.`,
        text || null,
      );
      return;
    }
    if (result.exitCode !== 0) {
      const line = errorLine(text);
      finish(
        "build-failed",
        `dpm build failed${result.exitCode === null ? "" : ` with exit code ${result.exitCode}`}${line === null ? "" : `: ${line}`}. Nothing was uploaded, and the DAR on disk is as it was.`,
        text,
      );
      return;
    }
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await readFile(output));
    } catch {
      finish("build-failed", "dpm finished without an error but wrote no DAR. Nothing was uploaded.", text || null);
      return;
    }
    let main: WatchPackage;
    try {
      main = readDarPackage(bytes);
    } catch (error) {
      const reason = error instanceof DarReadError ? error.message : errorText(error);
      finish("build-failed", `dpm wrote a file Sandtable cannot read as a DAR: ${reason}. Nothing was uploaded.`, text || null);
      return;
    }
    const sha256 = sha256Of(bytes);
    record.sha256 = sha256;
    record.mainPackage = main;
    try {
      await writeAtomically(entry.seed.file, bytes);
    } catch (error) {
      finish("build-failed", `Built ${label(main)}, but ${entry.seed.dar} cannot be written: ${errorText(error)}. Nothing was uploaded.`);
      return;
    }
    await rm(output, { force: true }).catch(() => undefined);
    entry.current = main;

    // The validators the spec names now.
    const on = seedDarsOf(await ctx.network.spec(), paths.specDir).find((seed) => seed.file === entry.seed.file)?.on ?? [];
    if (on.length === 0) {
      finish("no-validators", `Built ${label(main)} into ${entry.seed.dar}. The spec's seed no longer names it, so it was not uploaded.`);
      return;
    }
    entry.activity = "uploading";
    this.#publish();
    let units: WatchUnitResult[];
    let uploaded: string;
    try {
      const response = await uploadDar(
        { path: entry.seed.file, on },
        ctx,
        this.#deps,
        main.packageId === null ? {} : { mainPackage: { packageId: main.packageId, name: main.name, version: main.version, basis: "dar" } },
      );
      units = response.units.map((unit): WatchUnitResult => ({ ...unit, refusal: unit.outcome === "failed" ? refusalOf(unit.code, unit.message) : null }));
      uploaded = response.dar.sha256;
    } catch (error) {
      finish("upload-failed", `Built ${label(main)} into ${entry.seed.dar}, and the upload was refused: ${errorText(error)}.`);
      return;
    }
    record.units = units;
    if (units.some((unit) => unit.refusal === "same-version")) record.bump = await this.#bumpOffer(project, paths.specDir);
    const took = units.filter((unit) => unit.outcome === "uploaded").map((unit) => unit.unit);
    const sameVersion = units.filter((unit) => unit.refusal === "same-version").map((unit) => unit.unit);
    const notUpgrade = units.filter((unit) => unit.refusal === "not-upgrade").map((unit) => unit.unit);
    const otherwise = units.filter((unit) => unit.outcome === "failed" && unit.refusal === null).map((unit) => unit.unit);
    const changed = uploaded === sha256 ? "" : ` The DAR changed on disk during the upload, so what was uploaded is not this build.`;
    const parts = [
      took.length > 0 ? `Uploaded to ${joinNames(took)}.` : "",
      sameVersion.length > 0
        ? `${joinNames(sameVersion)} refused it: ${sameVersion.length === 1 ? "it has" : "they have"} ${label(main)} with other contents.`
        : "",
      notUpgrade.length > 0 ? `${joinNames(notUpgrade)} refused it: it is not a valid upgrade of the version already there.` : "",
      otherwise.length > 0 ? `${joinNames(otherwise)} refused it or could not be reached.` : "",
    ].filter((part) => part !== "");
    const outcome: WatchOutcome = took.length === units.length ? "uploaded" : took.length === 0 ? "upload-failed" : "partly-uploaded";
    finish(outcome, `Built ${label(main)}. ${parts.join(" ")}${changed}`);
  }

  async #bumpOffer(project: FoundProject, specDir: string): Promise<WatchBumpOffer | null> {
    const version = await readFile(project.yamlFile, "utf8")
      .then((text) => parseDamlYaml(text).version)
      .catch(() => null);
    const to = version === null ? null : bumpPatch(version);
    return version === null || to === null ? null : { file: specRelative(specDir, project.yamlFile), from: version, to };
  }

  #publish(): void {
    const ctx = this.#ctx;
    if (ctx === null) return;
    this.#publishing = this.#publishing.then(async () => {
      try {
        ctx.events.publish(DEPLOY_TOPICS.watch, await this.status(ctx));
      } catch (error) {
        ctx.log(`deploy: watch: the status could not be published: ${errorText(error)}`);
      }
    });
  }
}

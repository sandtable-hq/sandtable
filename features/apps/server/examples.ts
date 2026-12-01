// The Examples screen's server side (phase A4): the recent examples, and preparing another example
// without starting it. Preparing gets the example's folder the way `sandtable open` does
// (packages/home fetchExample): a folder where it is, a git URL cloned into the home with the person's
// git, a spec URL downloaded into it, or an example that ships with Sandtable, such as hello, copied
// into it; puts the files its spec names by URL in place, each checked
// against its sha256; records it in the recent list as prepared; and answers its review, read from
// its folder with the approval on record there. Nothing of it runs: one network runs at a time, and
// switching to it is `sandtable open <folder>` after this one stops.

import { lstat, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { BUNDLED_EXAMPLES, install } from "@sandtable/install";
import { parseSpec, type NetworkSpec, type Problem, type ServerContext } from "@sandtable/model";
import {
  HomeError,
  RecentUnreadable,
  classifySource,
  ensureDownloads,
  fetchExample,
  homePaths,
  messageOf,
  openCommand,
  readRecent,
  recordRecent,
  sandtableHome,
  type BundledExamples,
  type FetchLike,
  type GitRunner,
} from "@sandtable/home";
import type { ExampleList, PreparedExample, PrepareRequest, Review } from "../shared/types.ts";
import { HashCache } from "./files.ts";
import { approvalFrom, readExample } from "./review.ts";
import { TrustStore } from "./trust.ts";

export interface ExamplesOptions {
  // The Sandtable home. Default: SANDTABLE_HOME or ~/Sandtable, as the daemon's environment says.
  home?: string;
  // The person's git. Default: the git on the daemon's PATH.
  git?: GitRunner;
  // The examples that ship with Sandtable, which a name such as hello prepares. Default: the ones in
  // the repository or the installed package this daemon runs from (packages/install).
  bundled?: BundledExamples;
  fetch?: FetchLike;
  // How long preparing may take, clone and downloads included. Default 5 minutes.
  prepareTimeoutMs?: number;
  now?: () => Date;
}

// Why the request cannot be taken as it is: a source that is not a folder or a URL Sandtable takes.
export class PrepareError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PrepareError";
  }
}

const STATE_ROOT = ".sandtable";
const SPEC_TEXT_LIMIT = 1024 * 1024;

async function realOrSame(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return path;
  }
}

async function isFolder(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory();
  } catch {
    return false;
  }
}

export class ExamplesService {
  readonly #ctx: ServerContext;
  readonly #options: ExamplesOptions;
  readonly #cache = new HashCache();

  constructor(ctx: ServerContext, options: ExamplesOptions = {}) {
    this.#ctx = ctx;
    this.#options = options;
  }

  get home(): string {
    return this.#options.home ?? sandtableHome(process.env);
  }

  async list(): Promise<ExampleList> {
    const home = this.home;
    const current = this.#ctx.paths.specDir;
    const here = await realOrSame(current);
    let recent;
    try {
      recent = await readRecent(home);
    } catch (error) {
      if (!(error instanceof RecentUnreadable)) throw error;
      return { home, current, examples: [], problem: error.message };
    }
    const examples = await Promise.all(
      recent.map(async (example) => ({
        ...example,
        current: (await realOrSame(example.folder)) === here,
        exists: await isFolder(example.folder),
        command: openCommand(example.folder),
      })),
    );
    return { home, current, examples, problem: null };
  }

  async prepare(request: PrepareRequest, signal: AbortSignal): Promise<PreparedExample> {
    const home = this.home;
    const steps: string[] = [];
    const say = (line: string): void => {
      steps.push(line);
    };
    const timeout = AbortSignal.timeout(this.#options.prepareTimeoutMs ?? 300_000);
    const bounded = AbortSignal.any([signal, timeout]);
    const answer = (fields: Partial<PreparedExample>): PreparedExample => ({
      source: request.source,
      steps,
      folder: null,
      how: null,
      review: null,
      problems: [],
      command: null,
      current: false,
      ...fields,
    });

    let fetched;
    try {
      // Updating means something only for what was cloned or downloaded.
      const update = request.update === true && classifySource(request.source, this.#ctx.paths.specDir).kind !== "folder";
      fetched = await fetchExample(request.source, {
        // A relative folder is taken from the current example's folder.
        cwd: this.#ctx.paths.specDir,
        home,
        update,
        bundled: this.#options.bundled ?? { dir: install.examples, names: BUNDLED_EXAMPLES },
        ...(this.#options.git === undefined ? {} : { git: this.#options.git }),
        ...(this.#options.fetch === undefined ? {} : { fetch: this.#options.fetch }),
        say,
        signal: bounded,
        ...(this.#options.now === undefined ? {} : { now: this.#options.now }),
      });
    } catch (error) {
      if (error instanceof HomeError && error.kind === "usage") throw new PrepareError(error.message);
      if (!(error instanceof HomeError)) throw error;
      const message = timeout.aborted
        ? `It took longer than ${Math.round((this.#options.prepareTimeoutMs ?? 300_000) / 1000)} seconds: ${error.message}`
        : error.message;
      this.#ctx.log(`examples: ${request.source} could not be prepared: ${message}`);
      return answer({ problems: [{ path: "", message }] });
    }
    const { folder } = fetched;
    const current = (await realOrSame(folder)) === (await realOrSame(this.#ctx.paths.specDir));
    const base = { folder, how: fetched.how, command: openCommand(folder), current };

    const read = await this.#readSpec(fetched.spec);
    if ("problems" in read) return answer({ ...base, problems: read.problems });
    const spec = read.spec;

    let problems: Problem[];
    try {
      const downloads = await ensureDownloads(spec, folder, {
        cacheDir: homePaths(home).cache,
        ...(this.#options.fetch === undefined ? {} : { fetch: this.#options.fetch }),
        signal: bounded,
        say,
      });
      problems = downloads.problems;
    } catch (error) {
      problems = [{ path: "", message: `the files the spec names by URL cannot be put in ${folder}: ${messageOf(error)}` }];
    }

    let review: Review | null = null;
    try {
      const example = await readExample(spec, folder, this.#cache);
      const trust = new TrustStore(join(folder, STATE_ROOT, spec.name));
      await trust.load();
      review = { ...example.review, approval: approvalFrom(trust, example) };
    } catch (error) {
      problems.push({ path: "", message: `what the example brings cannot be read: ${messageOf(error)}` });
    }

    try {
      await recordRecent(
        home,
        { folder, source: fetched.source.kind === "folder" ? folder : fetched.source.text, network: spec.name, event: "prepared" },
        this.#now(),
      );
    } catch (error) {
      steps.push(`It is not added to your recent examples: ${messageOf(error)}`);
    }
    this.#ctx.log(`examples: prepared ${request.source} in ${folder} (${fetched.how})`);
    return answer({ ...base, review, problems });
  }

  #now(): Date {
    return (this.#options.now ?? (() => new Date()))();
  }

  async #readSpec(file: string): Promise<{ spec: NetworkSpec } | { problems: Problem[] }> {
    let text: string;
    try {
      const info = await lstat(file);
      if (!info.isFile()) return { problems: [{ path: "", message: `${file} is not a file` }] };
      if (info.size > SPEC_TEXT_LIMIT) return { problems: [{ path: "", message: `${file} is larger than 1 MiB` }] };
      text = await readFile(file, "utf8");
    } catch (error) {
      return { problems: [{ path: "", message: `${file} cannot be read: ${messageOf(error)}` }] };
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return { problems: [{ path: "", message: `${file} is not JSON` }] };
    }
    const parsed = parseSpec(json);
    return parsed.ok ? { spec: parsed.value } : { problems: parsed.problems };
  }
}

// The guide service (phase A3): reads the spec's guide file, says what changed since each started
// step, and records a step's mark when it starts. It follows the collectors every few seconds and
// publishes the guide whenever what it says changes.
//
// The guide is read as data: only a regular file inside the spec's folder, reached without a
// symbolic link, at most GUIDE_MAX_BYTES, as UTF-8 text. The panel parses it into a tree and renders
// that; no HTML in it is ever interpreted.

import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { canonicalJson, guideFileOf, guideNameOf, type CollectorService, type NetworkSpec, type ServerContext } from "@sandtable/model";
import { GUIDE_MAX_BYTES, parseGuide } from "../shared/guide.ts";
import { APPS_TOPICS } from "../shared/routes.ts";
import type { ApprovalState, GuideAnswer, GuideChange, GuideMark } from "../shared/types.ts";
import { fileInside, realFolder } from "./files.ts";
import { MarksStore } from "./marks.ts";

// What the guide needs from the apps service: each app's address, and whether the example is approved.
export interface GuideApps {
  facts(): Promise<{ apps: Record<string, string | null>; approval: ApprovalState }>;
}

export interface GuideOptions {
  now?: () => Date;
  // How often the guide looks at the collectors and the file again. Default 2 seconds.
  pollMs?: number;
}

// Counting stops here; a count that reaches it is shown as "at least".
export const CHANGE_LIMIT = 1000;

// Why a step cannot be started.
export class GuideError extends Error {
  readonly kind: "no-guide" | "no-step" | "marks";
  constructor(kind: "no-guide" | "no-step" | "marks", message: string) {
    super(message);
    this.name = "GuideError";
    this.kind = kind;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// The guide's text, or why it cannot be read. `spec` names it by path, or by URL: then the checked
// copy of the download is read.
export async function readSpecGuide(specDir: string, spec: Pick<NetworkSpec, "guide">): Promise<{ source: string } | { problem: string }> {
  const file = guideFileOf(spec);
  const shown = guideNameOf(spec);
  if (file === undefined || shown === undefined) return { problem: "the spec names no guide" };
  const byUrl = file !== shown;
  return readGuide(specDir, file, shown, byUrl ? `${shown} has not been downloaded yet: open the example with sandtable open, which downloads it` : undefined);
}

// The text of a guide file, relative to the example's folder. `shown` names it in a problem.
export async function readGuide(
  specDir: string,
  path: string,
  shown = path,
  missing = `${shown} does not exist`,
): Promise<{ source: string } | { problem: string }> {
  const real = await realFolder(specDir);
  if (real === null) return { problem: `the example's folder ${specDir} cannot be read` };
  try {
    await lstat(join(specDir, path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { problem: missing };
    return { problem: `${shown} cannot be read: ${messageOf(error)}` };
  }
  const file = await fileInside(real, path);
  if (file === null) return { problem: `${shown} is not a regular file inside the example's folder, or is reached through a symbolic link` };
  let bytes: Buffer;
  try {
    const info = await lstat(file);
    if (info.size > GUIDE_MAX_BYTES) return { problem: `${shown} is larger than ${GUIDE_MAX_BYTES / 1024} KiB` };
    bytes = await readFile(file);
  } catch (error) {
    return { problem: `${shown} cannot be read: ${messageOf(error)}` };
  }
  if (bytes.length > GUIDE_MAX_BYTES) return { problem: `${shown} is larger than ${GUIDE_MAX_BYTES / 1024} KiB` };
  try {
    // The decoder drops a byte order mark at the start.
    return { source: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { problem: `${shown} is not UTF-8 text` };
  }
}

// The offset each unit's update collector has reached now: a step's mark.
export function markNow(collectors: CollectorService, at: Date): GuideMark {
  const offsets: Record<string, number> = {};
  for (const status of collectors.status()) {
    if (status.source !== "updates" || status.lastOffset === null || Object.hasOwn(offsets, status.unit)) continue;
    offsets[status.unit] = status.lastOffset;
  }
  return { at: at.toISOString(), offsets };
}

// What each unit received since the mark, as far as its collector's index tells.
export function changesSince(mark: GuideMark, collectors: CollectorService): GuideChange[] {
  const statuses = collectors.status().filter((status) => status.source === "updates");
  return Object.entries(mark.offsets)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([unit, after]) => {
      const status = statuses.find((candidate) => candidate.unit === unit);
      if (status === undefined) return { unit, after, updates: 0, atLeast: false, lag: "unknown" };
      const above = collectors.headers({ unit, limit: CHANGE_LIMIT }).filter((header) => header.offset > after);
      const coverageStart = status.coverageStartOffset;
      const atLeast = above.length >= CHANGE_LIMIT || (coverageStart !== null && coverageStart > after + 1);
      return { unit, after, updates: above.length, atLeast, lag: status.state === "live" ? null : status.state };
    });
}

export class GuideService {
  readonly #ctx: ServerContext;
  readonly #apps: GuideApps;
  readonly #options: GuideOptions;
  readonly #marks: MarksStore;
  #published: string | null = null;

  constructor(ctx: ServerContext, apps: GuideApps, options: GuideOptions = {}) {
    this.#ctx = ctx;
    this.#apps = apps;
    this.#options = options;
    this.#marks = new MarksStore(ctx.paths.stateDir);
  }

  async load(): Promise<void> {
    await this.#marks.load();
    if (this.#marks.problem !== null) this.#ctx.log(`the guide's steps cannot be started: ${this.#marks.problem}`);
  }

  // The guide as it is now: its text, its steps, their marks, and what changed since each.
  async answer(): Promise<GuideAnswer> {
    const spec = await this.#ctx.network.spec();
    const { apps, approval } = await this.#apps.facts();
    const base = { apps, approval, marksProblem: this.#marks.problem };
    const path = guideNameOf(spec);
    if (path === undefined) return { ...base, path: null, source: null, problem: null, steps: [], current: null, marks: {}, changes: {} };
    const read = await readSpecGuide(this.#ctx.paths.specDir, spec);
    if ("problem" in read) return { ...base, path, source: null, problem: read.problem, steps: [], current: null, marks: {}, changes: {} };
    const steps = parseGuide(read.source).steps.map((step) => ({ id: step.id, title: step.title }));
    const ids = new Set(steps.map((step) => step.id));
    const recorded = this.#marks.marks;
    const marks: Record<string, GuideMark> = {};
    const changes: Record<string, GuideChange[]> = {};
    for (const [id, mark] of Object.entries(recorded.marks)) {
      if (!ids.has(id)) continue;
      marks[id] = mark;
      changes[id] = changesSince(mark, this.#ctx.collectors);
    }
    const current = recorded.current !== null && ids.has(recorded.current) ? recorded.current : null;
    return { ...base, path, source: read.source, problem: null, steps, current, marks, changes };
  }

  // Records where the ledger is now as the step's mark, and makes it the current step.
  async start(step: string): Promise<GuideAnswer> {
    const before = await this.answer();
    if (before.path === null) throw new GuideError("no-guide", "The spec names no guide.");
    if (before.source === null) throw new GuideError("no-guide", `The guide cannot be read: ${before.problem ?? "unknown problem"}`);
    if (!before.steps.some((candidate) => candidate.id === step))
      throw new GuideError("no-step", `The guide has no step ${step}. Its steps: ${before.steps.map((candidate) => candidate.id).join(", ") || "none"}`);
    const mark = markNow(this.#ctx.collectors, (this.#options.now ?? (() => new Date()))());
    try {
      await this.#marks.start(step, mark);
    } catch (error) {
      throw new GuideError("marks", `The step's mark cannot be recorded: ${messageOf(error)}`);
    }
    this.#ctx.log(
      `guide: step ${step} started at ${
        Object.entries(mark.offsets)
          .map(([unit, offset]) => `${unit} ${offset}`)
          .join(", ") || "no offsets"
      }`,
    );
    const answer = await this.answer();
    this.#publish(answer);
    return answer;
  }

  // Looks at the guide every `pollMs` and publishes it when it changed. Returns once it runs.
  async follow(signal: AbortSignal): Promise<{ stopped: Promise<void> }> {
    const poll = async (): Promise<void> => {
      try {
        this.#publish(await this.answer());
      } catch (error) {
        // A guide that cannot be read now is not published: the last one stands until it can.
        this.#ctx.log(`guide: not published: ${messageOf(error)}`);
      }
    };
    await poll();
    let running: Promise<void> = Promise.resolve();
    const timer = setInterval(() => {
      running = running.then(poll);
    }, this.#options.pollMs ?? 2_000);
    const stopped = new Promise<void>((resolve) => {
      const stop = (): void => {
        clearInterval(timer);
        void running.then(resolve);
      };
      if (signal.aborted) stop();
      else signal.addEventListener("abort", stop, { once: true });
    });
    return { stopped };
  }

  #publish(answer: GuideAnswer): void {
    const text = canonicalJson(answer);
    if (text === this.#published) return;
    this.#published = text;
    this.#ctx.events.publish(APPS_TOPICS.guide, answer);
  }
}

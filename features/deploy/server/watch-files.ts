// Watching a Daml project's sources: which changed paths count, the debounce that turns an editor's
// burst of writes into one build, and the file watcher itself, behind an interface so tests drive it.

import { watch as fsWatch } from "node:fs";

// What counts as a source change in one project.
export interface SourceRules {
  // The source folder daml.yaml names, relative to the project, with forward slashes. "." for all.
  source: string;
  // Folders inside the project that hold Daml projects of their own, such as a test package.
  nested: readonly string[];
}

// Whether a changed path, relative to the project's folder, is one of its sources: daml.yaml itself, or
// a .daml file inside its source folder. Never anything under a hidden folder or file, which covers
// .daml/ where dpm keeps its build state and editors' lock and swap files, nor node_modules, nor a
// nested project, nor the DAR a build writes.
export function isSourceChange(path: string, rules: SourceRules): boolean {
  const normalized = path.replace(/\\/g, "/").replace(/^(\.\/)+/, "");
  if (normalized === "") return false;
  const segments = normalized.split("/");
  if (segments.some((segment) => segment.startsWith(".") || segment === "node_modules")) return false;
  if (normalized === "daml.yaml") return true;
  if (!normalized.endsWith(".daml")) return false;
  if (rules.nested.some((dir) => normalized.startsWith(`${dir}/`))) return false;
  return rules.source === "." || normalized.startsWith(`${rules.source}/`);
}

export interface Timers {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export const realTimers: Timers = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

// Collects changed paths and calls `fire` once with all of them after `ms` without another change.
export class Debouncer {
  readonly #ms: number;
  readonly #fire: (files: string[]) => void;
  readonly #timers: Timers;
  #files = new Set<string>();
  #handle: unknown = null;

  constructor(ms: number, fire: (files: string[]) => void, timers: Timers = realTimers) {
    this.#ms = ms;
    this.#fire = fire;
    this.#timers = timers;
  }

  // True for the first change of a burst.
  add(file: string): boolean {
    const first = this.#handle === null;
    this.#files.add(file);
    if (!first) this.#timers.clear(this.#handle);
    this.#handle = this.#timers.set(() => {
      this.#handle = null;
      const files = [...this.#files].sort();
      this.#files.clear();
      this.#fire(files);
    }, this.#ms);
    return first;
  }

  get waiting(): boolean {
    return this.#handle !== null;
  }

  cancel(): void {
    if (this.#handle !== null) this.#timers.clear(this.#handle);
    this.#handle = null;
    this.#files.clear();
  }
}

export interface FolderWatcher {
  close(): void;
}

// Watches a folder and everything in it. `onChange` gets each changed path relative to the folder, or
// null when the platform does not say which. `onError` gets a failure that ends the watch.
export type WatchFolder = (dir: string, onChange: (path: string | null) => void, onError: (error: Error) => void) => FolderWatcher;

// node:fs.watch, recursive. macOS and Windows have always supported it; Linux since Node 20.
export const watchFolder: WatchFolder = (dir, onChange, onError) => {
  const watcher = fsWatch(dir, { recursive: true, persistent: false }, (_event, filename) => {
    onChange(filename === null ? null : String(filename));
  });
  watcher.on("error", (error) => onError(error instanceof Error ? error : new Error(String(error))));
  return { close: () => watcher.close() };
};

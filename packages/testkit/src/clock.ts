// Deterministic time and ids for tests. Every fake takes a Clock, so two runs of a test produce the
// same ids, times, and call logs. Platform-neutral: no Node imports.

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

// The time fixtures start at, unless a test says otherwise.
export const FIXTURE_TIME = "2026-01-01T00:00:00.000Z";

// A clock that moves only when told to, or by a fixed step on every read.
export class FakeClock implements Clock {
  #ms: number;
  readonly #stepMs: number;

  constructor(start: string | Date = FIXTURE_TIME, options: { stepMs?: number } = {}) {
    this.#ms = new Date(start).getTime();
    if (Number.isNaN(this.#ms)) throw new Error(`not a time: ${String(start)}`);
    this.#stepMs = options.stepMs ?? 0;
  }

  now(): Date {
    const at = new Date(this.#ms);
    this.#ms += this.#stepMs;
    return at;
  }

  // The current time without moving the clock.
  peek(): Date {
    return new Date(this.#ms);
  }

  advance(ms: number): void {
    if (ms < 0) throw new Error("a clock does not go back");
    this.#ms += ms;
  }

  set(at: string | Date): void {
    this.#ms = new Date(at).getTime();
  }
}

export function isoAt(clock: Clock): string {
  return clock.now().toISOString();
}

// Numbered ids with a prefix: "plan-0001", "plan-0002", ...
export class IdSequence {
  readonly #prefix: string;
  #next = 1;

  constructor(prefix: string) {
    this.#prefix = prefix;
  }

  next(): string {
    const id = `${this.#prefix}-${String(this.#next).padStart(4, "0")}`;
    this.#next += 1;
    return id;
  }
}

// Lowercase hex of the given length, derived from a seed. The same seed always gives the same
// value. For ids that look like fingerprints and hashes, never for security.
export function fakeHex(seed: string, length = 64): string {
  let out = "";
  let round = 0;
  while (out.length < length) {
    // FNV-1a over the seed and the round number, 32 bits at a time.
    let hash = 0x811c9dc5;
    const text = `${round}:${seed}`;
    for (let index = 0; index < text.length; index++) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    out += hash.toString(16).padStart(8, "0");
    round += 1;
  }
  return out.slice(0, length);
}

// A Canton-style fingerprint: "1220" followed by 64 hex characters.
export function fakeFingerprint(seed: string): string {
  return `1220${fakeHex(seed, 64)}`;
}

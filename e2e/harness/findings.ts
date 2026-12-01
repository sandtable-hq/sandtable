// What an experiment found, kept apart from whether its tests passed. A qualification suite only
// passes or fails; an experiment of phase A0 (PLAN.md section 18) answers questions, and a "no" is
// as useful as a "yes". Each answer is one finding, appended as a JSON line to
// <findings dir>/<experiment>.jsonl, which `npm run a0` gathers into its report.
//
// Findings are read by people and pasted into docs/spike-findings.md, so nothing secret goes in:
// strings that look like tokens are replaced before anything is written.

import { appendFile, mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

// Where findings go. `npm run a0` sets it to its run's folder; alone, a suite writes under .sandtable.
export const FINDINGS_ENV = "SANDTABLE_QUAL_FINDINGS";

export interface Finding {
  // The experiment, as PLAN.md names it: "E15".
  experiment: string;
  // A short stable id for the question within the experiment, such as "websocket-updates".
  question: string;
  // The question, in a sentence.
  asked: string;
  // What was observed, in a sentence or two. A negative answer is still an answer.
  answer: string;
  // Whether the run answered the question. False when it could not, with why in `answer`.
  resolved: boolean;
  // Small JSON a reader can check the answer against: status codes, timings, versions, image names.
  evidence?: unknown;
  // When it was recorded. Filled in by recordFinding.
  at?: string;
}

export function findingsDir(root: string, env: NodeJS.ProcessEnv = process.env): string {
  return env[FINDINGS_ENV]?.trim() || join(root, ".sandtable", "qualification", "findings");
}

const JWT = /eyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]{6,}/g;
const AGENT_TOKEN = /\bsta_[\w-]{8,}/g;
const BEARER = /(Bearer\s+)[^\s"']+/gi;
const SUBPROTOCOL = /(jwt\.token\.)[^\s,"']+/g;
const URL_TOKEN = /(#token=)[^\s&"']+/g;

// Replaces anything that looks like a token in a string.
export function redact(text: string): string {
  return text
    .replace(JWT, "<token>")
    .replace(AGENT_TOKEN, "<token>")
    .replace(BEARER, "$1<token>")
    .replace(SUBPROTOCOL, "$1<token>")
    .replace(URL_TOKEN, "$1<token>");
}

// Redacts every string in a JSON value, and drops fields whose name says they hold a secret.
export function redactValue(value: unknown): unknown {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map(redactValue);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = /token|secret|password|authorization/i.test(key) ? "<redacted>" : redactValue(item);
    }
    return out;
  }
  return value;
}

export async function recordFinding(root: string, finding: Finding, env: NodeJS.ProcessEnv = process.env): Promise<Finding> {
  if (!/^E\d+$/.test(finding.experiment)) throw new Error(`"${finding.experiment}" is not an experiment name such as E15`);
  if (!/^[a-z][a-z0-9-]*$/.test(finding.question)) throw new Error(`"${finding.question}" is not a question id: lowercase letters, digits, hyphens`);
  const clean = redactValue({ ...finding, at: finding.at ?? new Date().toISOString() }) as Finding;
  const dir = findingsDir(root, env);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await appendFile(join(dir, `${finding.experiment}.jsonl`), `${JSON.stringify(clean)}\n`, { mode: 0o600 });
  return clean;
}

// Every finding in a folder, by experiment, in the order recorded. A question answered twice keeps
// its latest answer. Lines that are not findings are skipped and counted.
export async function readFindings(dir: string): Promise<{ findings: Map<string, Finding[]>; unreadable: number }> {
  const findings = new Map<string, Finding[]>();
  let unreadable = 0;
  let names: string[];
  try {
    names = (await readdir(dir)).filter((name) => /^E\d+\.jsonl$/.test(name)).sort((a, b) => Number(a.slice(1, -6)) - Number(b.slice(1, -6)));
  } catch {
    return { findings, unreadable };
  }
  for (const name of names) {
    const latest = new Map<string, Finding>();
    for (const line of (await readFile(join(dir, name), "utf8")).split("\n")) {
      if (line.trim() === "") continue;
      try {
        const item = JSON.parse(line) as Finding;
        if (typeof item.experiment !== "string" || typeof item.question !== "string" || typeof item.answer !== "string") throw new Error("not a finding");
        latest.delete(item.question);
        latest.set(item.question, item);
      } catch {
        unreadable += 1;
      }
    }
    findings.set(name.slice(0, -6), [...latest.values()]);
  }
  return { findings, unreadable };
}

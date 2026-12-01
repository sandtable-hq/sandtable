// A Runner for tests: records every call and answers from a list of rules, so a test asserts the
// exact argv and environment and feeds the driver recorded docker output.

import { readFileSync } from "node:fs";
import type { RunOptions, RunResult, Runner } from "./run.ts";

export interface RecordedCall {
  argv: string[];
  options: RunOptions;
}

export type Answer = RunResult | Error | ((call: RecordedCall) => RunResult | Promise<RunResult>);

export interface Rule {
  // Matches when the argv after the executable starts with these arguments.
  startsWith: string[];
  answer: Answer;
}

export interface FakeRunner {
  run: Runner;
  calls: RecordedCall[];
}

export function ok(stdout = "", stderr = ""): RunResult {
  return { code: 0, stdout, stderr };
}

export function failed(code: number, stderr: string, stdout = ""): RunResult {
  return { code, stdout, stderr };
}

// Rules are tried in order. A call no rule matches fails the test with the argv it was given.
export function fakeRunner(rules: Rule[]): FakeRunner {
  const calls: RecordedCall[] = [];
  const run: Runner = async (argv, options) => {
    const call = { argv: [...argv], options };
    calls.push(call);
    const rule = rules.find((candidate) => candidate.startsWith.every((arg, index) => argv[index + 1] === arg));
    if (rule === undefined) throw new Error(`no fake answer for: ${argv.join(" ")}`);
    if (rule.answer instanceof Error) throw rule.answer;
    return typeof rule.answer === "function" ? rule.answer(call) : rule.answer;
  };
  return { run, calls };
}

export function testdata(name: string): string {
  return readFileSync(new URL(`./testdata/${name}`, import.meta.url), "utf8");
}

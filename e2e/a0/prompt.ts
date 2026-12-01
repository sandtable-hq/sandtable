// Asking the maintainer before anything runs. Every question defaults to no. --yes accepts the plan
// and the choices in it, never a disruptive question, which is asked on the terminal or declined.

import { createInterface } from "node:readline";

export interface Terminal {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
  // Whether a person can answer: both ends are a TTY.
  interactive: boolean;
}

export interface Question {
  id: string;
  // The question, with what saying yes does, in plain words. "[y/N]" is added.
  text: string;
  // Disruptive questions are never answered by --yes, and declined without a terminal.
  disruptive: boolean;
}

export interface Decision {
  run: boolean;
  answers: Record<string, boolean>;
  // Why nothing runs, when run is false and nobody said no.
  refused: string | null;
}

export interface Asker {
  // One y/N question. Anything but y or yes is no, and so is a closed input.
  ask(text: string): Promise<boolean>;
  close(): void;
}

// Reads answers a line at a time from one reader, so answers typed ahead are kept in order.
export function asker(terminal: Terminal): Asker {
  const rl = createInterface({ input: terminal.input, terminal: false });
  const lines: string[] = [];
  const waiting: ((line: string | null) => void)[] = [];
  let closed = false;
  rl.on("line", (line) => {
    const next = waiting.shift();
    if (next) next(line);
    else lines.push(line);
  });
  rl.on("close", () => {
    closed = true;
    for (const next of waiting.splice(0)) next(null);
  });
  return {
    async ask(text) {
      terminal.output.write(`${text} [y/N] `);
      const buffered = lines.shift();
      const line = buffered !== undefined ? buffered : closed ? null : await new Promise<string | null>((resolve) => waiting.push(resolve));
      if (line === null) terminal.output.write("\n");
      return line !== null && /^\s*y(es)?\s*$/i.test(line);
    },
    close() {
      rl.close();
    },
  };
}

export async function decide(terminal: Terminal, questions: readonly Question[], steps: number, yes: boolean): Promise<Decision> {
  const answers: Record<string, boolean> = {};
  const say = (line: string): void => void terminal.output.write(`${line}\n`);
  if (!yes && !terminal.interactive) {
    return {
      run: false,
      answers,
      refused:
        "There is no terminal to ask, so nothing ran. Run it in a terminal, or add --yes to accept the plan (--yes never accepts a disruptive step: without a terminal those are declined).",
    };
  }
  const reader = terminal.interactive ? asker(terminal) : null;
  try {
    for (const question of questions) {
      if (question.disruptive && reader === null) {
        answers[question.id] = false;
        say(`${question.text} Not asked without a terminal: no.`);
      } else if (!question.disruptive && yes) {
        answers[question.id] = true;
        say(`${question.text} Yes, by --yes.`);
      } else if (reader !== null) {
        answers[question.id] = await reader.ask(question.text);
      }
    }
    if (yes) {
      say(`Running ${steps === 1 ? "this step" : `these ${steps} steps`}, by --yes.`);
      return { run: true, answers, refused: null };
    }
    return { run: reader !== null && (await reader.ask(steps === 1 ? "Run this step?" : `Run these ${steps} steps?`)), answers, refused: null };
  } finally {
    reader?.close();
  }
}

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { interruptWaiter, type SignalSource } from "../src/interrupt.ts";

test("main.ts declares nothing but functions after it awaits the command", async () => {
  // A `let` or `const` below the await is not initialized while the command runs, and a function the
  // command calls that reads it throws "Cannot access ... before initialization". `open` once did.
  const lines = (await readFile(join(import.meta.dirname, "..", "src", "main.ts"), "utf8")).split("\n");
  const awaited = lines.findIndex((line) => /^process\.exitCode = await runCli\(/.test(line));
  assert.ok(awaited > 0, "main.ts awaits runCli at its top level");
  const late = lines.slice(awaited).filter((line) => /^(export )?(let|const|var|class) /.test(line));
  assert.deepEqual(late, [], "declare these above the await");
});

test("the interrupt waiter adds its handlers once and settles on SIGINT or SIGTERM", async () => {
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    const emitter = new EventEmitter();
    const source: SignalSource = { once: (name, listener) => emitter.once(name, listener) };
    const until = interruptWaiter(source);
    const first = until();
    assert.equal(until(), first, "the same promise each time");
    assert.equal(emitter.listenerCount("SIGINT") + emitter.listenerCount("SIGTERM"), 2);
    let settled = false;
    void first.then(() => (settled = true));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(settled, false);
    emitter.emit(signal);
    await first;
  }
});

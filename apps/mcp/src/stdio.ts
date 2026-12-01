// The stdio transport: one JSON-RPC message per line on stdin, one per line on stdout, and nothing
// else on stdout. Diagnostics go to stderr. Requests are answered as they finish, so a slow tool
// does not hold up a quick one. The server exits once stdin closes and every answer is written.

import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { ERROR, handleMessage, type ToolServer } from "./protocol.ts";

export function serveStdio(server: ToolServer, input: Readable, output: Writable, log: (message: string) => void): Promise<void> {
  const lines = createInterface({ input, crlfDelay: Infinity });
  const pending = new Set<Promise<void>>();
  const send = (message: unknown): void => {
    output.write(`${JSON.stringify(message)}\n`);
  };
  lines.on("line", (line) => {
    if (line.trim() === "") return;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: ERROR.parse, message: "Not JSON" } });
      return;
    }
    const work = handleMessage(server, message)
      .then((answer) => {
        if (answer !== null) send(answer);
      })
      .catch((error: unknown) => log(`a message could not be answered: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => pending.delete(work));
    pending.add(work);
  });
  return new Promise((resolveDone) => {
    lines.once("close", () => {
      void Promise.allSettled([...pending]).then(() => resolveDone());
    });
  });
}

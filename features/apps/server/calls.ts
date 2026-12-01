// The call log (phase A3): every ledger call an app's gateway passes on or refuses, kept in memory,
// the last CALL_LOG_LIMIT per app, and published as it happens. What a call records is in
// shared/types.ts, AppCall: never a token, and of a request body only the commands' templates,
// choices, and the size of their arguments.
//
// The gateway reads a submission's body and a failed or submitted answer as they stream past, up to
// BODY_LIMIT bytes each, and this module says what they hold.

import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import type { EventPublisher } from "@sandtable/model";
import { APPS_TOPICS } from "../shared/routes.ts";
import { CALL_LOG_LIMIT, type AppCall, type AppCallCommand, type AppCallError } from "../shared/types.ts";

// The most of a body the gateway keeps to read. A body that is longer is passed on whole and read as
// far as this.
export const BODY_LIMIT = 256 * 1024;

// JSON Ledger API paths that submit commands, each with a body of JsCommands or one that holds it as
// `commands` (the JSON Ledger API's OpenAPI document, version 3.7.5, on docs.canton.network).
const SUBMIT_PATHS = ["/v2/commands/submit-and-wait", "/v2/commands/submit-and-wait-for-transaction", "/v2/commands/async/submit"];

export function isSubmission(method: string, path: string): boolean {
  return method === "POST" && SUBMIT_PATHS.includes(path.replace(/\/+$/, ""));
}

function object(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function sizeOf(value: unknown): number {
  return value === undefined ? 0 : new TextEncoder().encode(JSON.stringify(value)).length;
}

// The commands of a submission's body: `{ commands: [...] }` (JsCommands), or `{ commands: { commands:
// [...] } }` for submit-and-wait-for-transaction. Null when the body is not one.
export function commandsOf(body: unknown): AppCallCommand[] | null {
  const outer = object(body);
  const inner = object(outer?.["commands"]);
  const list = Array.isArray(outer?.["commands"]) ? outer["commands"] : Array.isArray(inner?.["commands"]) ? inner["commands"] : null;
  if (list === null) return null;
  const commands: AppCallCommand[] = [];
  for (const item of list) {
    const command = object(item);
    if (command === null) continue;
    const create = object(command["CreateCommand"]);
    const exercise = object(command["ExerciseCommand"]);
    const createAndExercise = object(command["CreateAndExerciseCommand"]);
    const byKey = object(command["ExerciseByKeyCommand"]);
    if (create !== null)
      commands.push({ kind: "create", templateId: text(create["templateId"]) ?? "?", choice: null, argumentsBytes: sizeOf(create["createArguments"]) });
    else if (exercise !== null)
      commands.push({
        kind: "exercise",
        templateId: text(exercise["templateId"]) ?? "?",
        choice: text(exercise["choice"]),
        argumentsBytes: sizeOf(exercise["choiceArgument"]),
      });
    else if (createAndExercise !== null)
      commands.push({
        kind: "create-and-exercise",
        templateId: text(createAndExercise["templateId"]) ?? "?",
        choice: text(createAndExercise["choice"]),
        argumentsBytes: sizeOf(createAndExercise["createArguments"]) + sizeOf(createAndExercise["choiceArgument"]),
      });
    else if (byKey !== null)
      commands.push({
        kind: "exercise-by-key",
        templateId: text(byKey["templateId"]) ?? "?",
        choice: text(byKey["choice"]),
        argumentsBytes: sizeOf(byKey["contractKey"]) + sizeOf(byKey["choiceArgument"]),
      });
  }
  return commands;
}

// The update id and offset a successful submission's answer names: SubmitAndWaitResponse,
// `{ updateId, completionOffset }`, or JsSubmitAndWaitForTransactionResponse, `{ transaction: {
// updateId, offset } }`. Async submissions answer neither.
export function outcomeOf(body: unknown): { updateId: string | null; offset: number | null } {
  const outer = object(body);
  const inner = object(outer?.["transaction"]) ?? outer;
  const updateId = text(inner?.["updateId"]) ?? text(outer?.["updateId"]);
  const offsetValue = inner?.["offset"] ?? outer?.["completionOffset"];
  const offset = typeof offsetValue === "number" && Number.isSafeInteger(offsetValue) ? offsetValue : null;
  return { updateId, offset };
}

// What a failed answer says. The JSON Ledger API answers JsCantonError, `{ code, cause, … }`, or for
// a request it cannot read, plain text; the gateway itself `{ error: { code, message } }`. Null when
// the body says none of these.
export function errorOf(body: unknown): AppCallError | null {
  const outer = object(body);
  const gateway = object(outer?.["error"]);
  if (gateway !== null && text(gateway["code"]) !== null)
    return { source: "gateway", code: text(gateway["code"]) ?? "", message: text(gateway["message"]) ?? "" };
  const code = text(outer?.["code"]);
  if (code !== null) return { source: "node", code, message: text(outer?.["cause"]) ?? text(outer?.["message"]) ?? "" };
  return null;
}

// A plain-text answer, such as "Invalid value for: body", as the error of its status.
export function textError(status: number, bytes: Buffer | null, complete: boolean): AppCallError | null {
  if (bytes === null) return null;
  const value = bytes.toString("utf8").trim();
  if (value === "" || value.startsWith("{") || value.startsWith("<")) return null;
  return { source: "node", code: `HTTP ${status}`, message: `${value.slice(0, 500)}${complete && value.length <= 500 ? "" : "…"}` };
}

// The bytes as the node sent them, decoded for reading. Null for an encoding this cannot read.
export function decodeBody(bytes: Buffer, encoding: string | undefined): Buffer | null {
  const name = (encoding ?? "identity").trim().toLowerCase();
  try {
    if (name === "" || name === "identity") return bytes;
    if (name === "gzip" || name === "x-gzip") return gunzipSync(bytes);
    if (name === "deflate") return inflateSync(bytes);
    if (name === "br") return brotliDecompressSync(bytes);
  } catch {
    return null;
  }
  return null;
}

// JSON from a body that was read whole. Null when it was cut at BODY_LIMIT or is not JSON.
export function jsonOf(bytes: Buffer | null, complete: boolean): unknown {
  if (bytes === null || !complete) return null;
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    return null;
  }
}

// What the gateway gathers about one call as it passes; the log turns it into an AppCall.
export type CallRecord = Omit<AppCall, "seq" | "app">;

export class CallLog {
  readonly #events: EventPublisher;
  readonly #byApp = new Map<string, AppCall[]>();
  #seq = 0;

  constructor(events: EventPublisher) {
    this.#events = events;
  }

  record(app: string, call: CallRecord): AppCall {
    this.#seq += 1;
    const entry: AppCall = { seq: this.#seq, app, ...call };
    const list = this.#byApp.get(app) ?? [];
    list.push(entry);
    if (list.length > CALL_LOG_LIMIT) list.splice(0, list.length - CALL_LOG_LIMIT);
    this.#byApp.set(app, list);
    this.#events.publish(APPS_TOPICS.calls, entry);
    return entry;
  }

  // Newest first: one app's calls, or every app's.
  list(app?: string): AppCall[] {
    const lists = app === undefined ? [...this.#byApp.values()] : [this.#byApp.get(app) ?? []];
    return lists.flat().sort((a, b) => b.seq - a.seq);
  }
}

// What experiment E20 (e20-completions.qual.ts) works out from the completions it read, kept apart
// from the live calls so it is tested without Docker: which of its commands each read saw, how they
// ended, and the sentences its findings say about Sandtable's call log and clients.

import { classifyItem, completionsIn, countKinds, type CompletionItem, type StreamItem } from "./ledger-wire.ts";

// gRPC status codes by number, for a completion's status (google.rpc.Code).
export const GRPC_CODES: Readonly<Record<number, string>> = {
  0: "OK",
  1: "CANCELLED",
  2: "UNKNOWN",
  3: "INVALID_ARGUMENT",
  4: "DEADLINE_EXCEEDED",
  5: "NOT_FOUND",
  6: "ALREADY_EXISTS",
  7: "PERMISSION_DENIED",
  8: "RESOURCE_EXHAUSTED",
  9: "FAILED_PRECONDITION",
  10: "ABORTED",
  11: "OUT_OF_RANGE",
  12: "UNIMPLEMENTED",
  13: "INTERNAL",
  14: "UNAVAILABLE",
  15: "DATA_LOSS",
  16: "UNAUTHENTICATED",
};

export function succeeded(completion: CompletionItem): boolean {
  return completion.status === null || completion.status.code === 0;
}

// A user E20 reads as, and the rights it holds, as a reader says them.
export interface Subject {
  id: string;
  role: string;
  rights: string;
}

// One completion of E20's own, as one read saw it.
export interface Seen {
  offset: number | null;
  ok: boolean;
  code: number | null;
  message: string;
  userId: string | null;
  actAs: number;
}

export interface ReadResult {
  subject: string;
  read: string;
  // The HTTP status of a list, 101 for a WebSocket that opened, or the status that refused it.
  status: number;
  // The node's error code when it refused, or what failed.
  error: string | null;
  // E20's commands by label (ok, bad, race-1, race-2), each with every completion seen for it. A
  // command id used twice (the duplicate) has two.
  seen: Record<string, Seen[]>;
  // Completions of other commands, such as the validator's own automation.
  others: number;
  kinds: Record<string, number>;
}

// Which of E20's commands a read's items include. `ours` maps a label to its command id.
export function seenIn(items: readonly StreamItem[], ours: Readonly<Record<string, string>>): Pick<ReadResult, "seen" | "others" | "kinds"> {
  const byId = new Map(Object.entries(ours).map(([label, id]) => [id, label]));
  const seen: Record<string, Seen[]> = {};
  let others = 0;
  for (const completion of completionsIn(items)) {
    const label = byId.get(completion.commandId);
    if (label === undefined) {
      others += 1;
      continue;
    }
    (seen[label] ??= []).push({
      offset: completion.offset,
      ok: succeeded(completion),
      code: completion.status?.code ?? null,
      message: completion.status?.message ?? "",
      userId: completion.userId,
      actAs: completion.actAs.length,
    });
  }
  return { seen, others, kinds: countKinds(items) };
}

export function seenInMessages(texts: readonly string[], ours: Readonly<Record<string, string>>): Pick<ReadResult, "seen" | "others" | "kinds"> {
  return seenIn(
    texts.map((text) => classifyItem(text)),
    ours,
  );
}

function codeName(code: number | null): string {
  return code === null ? "no code" : `${GRPC_CODES[code] ?? "code"} (${code})`;
}

// What one read saw of E20's commands, in a few words.
export function describeRead(result: ReadResult): string {
  if (result.error !== null) return `refused (${result.status} ${result.error})`;
  const labels = Object.keys(result.seen).sort();
  if (labels.length === 0) return `none of E20's completions${result.others > 0 ? ` (${result.others} others)` : ""}`;
  const parts = labels.map((label) =>
    (result.seen[label] ?? []).map((item) => (item.ok ? label : `${label} rejected with ${codeName(item.code)}`)).join(" and "),
  );
  return `${parts.join(", ")}${result.others > 0 ? `, and ${result.others} completions of other commands` : ""}`;
}

// One finding's sentences about a read: what each subject saw.
export function matrixSentence(read: string, subjects: readonly Subject[], results: readonly ReadResult[]): string {
  const lines = subjects.map((subject) => {
    const result = results.find((item) => item.subject === subject.id && item.read === read);
    return `${subject.id} (${subject.role}; ${subject.rights}) ${result === undefined ? "was not asked" : `saw ${describeRead(result)}`}`;
  });
  return `${read}: ${lines.join("; ")}.`;
}

// Who saw the submitter's successful command in a read, who was refused, and who saw nothing.
export function whoSees(read: string, results: readonly ReadResult[], label = "ok"): { sees: string[]; refused: string[]; blind: string[] } {
  const sees: string[] = [];
  const refused: string[] = [];
  const blind: string[] = [];
  for (const result of results.filter((item) => item.read === read)) {
    if (result.error !== null) refused.push(result.subject);
    else if ((result.seen[label] ?? []).length > 0) sees.push(result.subject);
    else blind.push(result.subject);
  }
  return { sees, refused, blind };
}

function names(list: readonly string[]): string {
  return list.length === 0 ? "nobody" : list.join(", ");
}

// What a read's matrix means for the call log and for clients.
export function meaning(read: string, results: readonly ReadResult[], roles: { submitter: string; reader: string; anyReader: string; admin: string }): string {
  const who = whoSees(read, results);
  const parts = [
    `Of E20's successful command, ${names(who.sees)} saw it; ${names(who.refused)} ${who.refused.length === 1 ? "was" : "were"} refused; ${names(who.blind)} saw nothing.`,
  ];
  if (who.sees.includes(roles.reader))
    parts.push("A user that may only read the acting party sees every completion of commands acting as that party, whoever submitted them.");
  else if (who.sees.length === 1 && who.sees[0] === roles.submitter)
    parts.push("Only the submitting user sees its completions here: a client reads the outcome of its own commands, and nobody else does.");
  if (who.sees.includes(roles.anyReader))
    parts.push(`So Sandtable can read every command's outcome on a validator as ${roles.anyReader}, without acting as the app's users.`);
  else if (who.sees.includes(roles.admin)) parts.push(`So Sandtable can read every command's outcome on a validator as ${roles.admin}.`);
  else if (who.sees.includes(roles.submitter))
    parts.push("So the call log can read a command's outcome only as the user that submitted it, which the gateway can do because it holds that user's token.");
  return parts.join(" ");
}

// A command's synchronous answer, from the submission call itself.
export interface SyncAnswer {
  label: string;
  path: string;
  status: number;
  code: string | null;
  cause: string;
}

// The rejected question: what each rejection attempt answered at once, and what its completion holds.
// The duplicate reuses the successful command's id, so its completions are read under "ok".
export function rejectedAnswer(sync: readonly SyncAnswer[], submitterSaw: ReadResult | undefined): string {
  const completionsOf = (answer: SyncAnswer): Seen[] => submitterSaw?.seen[answer.label === "duplicate" ? "ok" : answer.label] ?? [];
  // A command that committed owns its success; a rejection under the same id is its duplicate's.
  const rejectionsOf = (answer: SyncAnswer): Seen[] => {
    const all = completionsOf(answer);
    if (answer.label === "ok" && all.some((item) => item.ok)) return [];
    return all.filter((item) => !item.ok);
  };
  const parts = sync.map((answer) => {
    const rejected = rejectionsOf(answer)[0];
    const accepted = answer.status >= 200 && answer.status < 300;
    let after: string;
    if (rejected !== undefined) after = `, and its completion was a rejection with ${codeName(rejected.code)}: "${rejected.message.slice(0, 200)}"`;
    else if (accepted && answer.label !== "duplicate" && completionsOf(answer).some((item) => item.ok)) after = ", and it committed";
    else if (accepted) after = ", and no rejected completion appeared for it";
    else after = ", and no completion was written for it";
    return `${answer.label}: the submission answered ${answer.status}${answer.code === null ? "" : ` ${answer.code}`}${after}`;
  });
  const rejections = sync.flatMap(rejectionsOf);
  const refusedAtOnce = sync.filter((answer) => answer.status >= 400);
  const refusedWithCompletion = refusedAtOnce.filter((answer) => rejectionsOf(answer).length > 0);
  const sentences = [`${parts.join("; ")}.`];
  if (rejections.length === 0) {
    sentences.push("No rejected completion was seen: every refusal reached the client as the submission's own answer, which the gateway already records.");
    return sentences.join(" ");
  }
  sentences.push(
    `A rejected completion carries a gRPC status code and the node's message${rejections.some((item) => item.offset !== null) ? ", an offset" : ""}, and no update id.`,
  );
  if (refusedAtOnce.length > 0)
    sentences.push(
      refusedWithCompletion.length === 0
        ? "A submission the node refused at once left no completion."
        : `Even a submission refused at once left a rejected completion (${refusedWithCompletion.map((answer) => answer.label).join(", ")}).`,
    );
  sentences.push(
    "So the call log learns of a rejection that comes after an asynchronous submission returned only by reading completions, and shows the node's message from the completion's status.",
  );
  return sentences.join(" ");
}

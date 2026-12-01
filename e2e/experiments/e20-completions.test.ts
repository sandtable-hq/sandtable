import assert from "node:assert/strict";
import { test } from "node:test";
import {
  describeRead,
  matrixSentence,
  meaning,
  rejectedAnswer,
  seenIn,
  seenInMessages,
  succeeded,
  whoSees,
  type ReadResult,
  type Subject,
  type SyncAnswer,
} from "./e20-completions.ts";
import { classifyItem, type CompletionItem } from "./ledger-wire.ts";

const OURS = { ok: "cmd-ok", bad: "cmd-bad", "race-1": "cmd-r1", "race-2": "cmd-r2" };

const completion = (commandId: string, offset: number, status: { code: number; message: string } | null): string =>
  JSON.stringify({
    completionResponse: {
      Completion: {
        value: {
          commandId,
          offset,
          userId: "alice-app",
          actAs: ["alice::1"],
          ...(status === null ? { updateId: `u-${offset}` } : { status: { ...status, details: [] } }),
        },
      },
    },
  });
const checkpoint = (offset: number): string => JSON.stringify({ completionResponse: { OffsetCheckpoint: { value: { offset } } } });

const result = (subject: string, read: string, fields: Partial<ReadResult>): ReadResult => ({
  subject,
  read,
  status: 200,
  error: null,
  seen: {},
  others: 0,
  kinds: {},
  ...fields,
});

test("succeeded treats a missing status and code 0 as success", () => {
  const base: CompletionItem = {
    commandId: "c",
    userId: null,
    actAs: [],
    offset: 1,
    updateId: "u",
    submissionId: null,
    recordTime: null,
    status: null,
    deduplication: null,
  };
  assert.equal(succeeded(base), true);
  assert.equal(succeeded({ ...base, status: { code: 0, message: "", details: 0 } }), true);
  assert.equal(succeeded({ ...base, status: { code: 10, message: "x", details: 0 } }), false);
});

test("seenIn sorts completions into E20's commands, a duplicate's two included, and counts the rest", () => {
  const texts = [
    completion("cmd-ok", 10, null),
    completion("other", 11, null),
    completion("cmd-ok", 12, { code: 6, message: "DUPLICATE_COMMAND(...)" }),
    completion("cmd-r2", 13, { code: 10, message: "LOCAL_VERDICT_LOCKED_CONTRACTS(...)" }),
    completion("cmd-r1", 13, null),
    checkpoint(14),
  ];
  const seen = seenInMessages(texts, OURS);
  assert.equal(seen.others, 1);
  assert.deepEqual(seen.kinds, { completion: 5, checkpoint: 1 });
  assert.deepEqual(
    seen.seen["ok"]?.map((item) => [item.offset, item.ok, item.code]),
    [
      [10, true, null],
      [12, false, 6],
    ],
  );
  assert.equal(seen.seen["race-2"]?.[0]?.message, "LOCAL_VERDICT_LOCKED_CONTRACTS(...)");
  assert.deepEqual(seenIn(texts.map(classifyItem), {}).others, 5);
});

test("describeRead says what a read saw, or why it was refused", () => {
  const seen = seenInMessages([completion("cmd-ok", 10, null), completion("cmd-r2", 13, { code: 10, message: "x" }), completion("other", 2, null)], OURS);
  assert.equal(describeRead(result("u", "r", seen)), "ok, race-2 rejected with ABORTED (10), and 1 completions of other commands");
  assert.equal(describeRead(result("u", "r", { status: 403, error: "PERMISSION_DENIED" })), "refused (403 PERMISSION_DENIED)");
  assert.equal(describeRead(result("u", "r", { others: 3 })), "none of E20's completions (3 others)");
});

const subjects: Subject[] = [
  { id: "alice-app", role: "the submitter", rights: "actAs alice" },
  { id: "reader", role: "a user reading as alice", rights: "readAs alice" },
  { id: "none", role: "a user with no rights", rights: "no rights" },
  { id: "st-reader", role: "Sandtable's reader", rights: "readAsAnyParty" },
  { id: "ledger-api-user", role: "the participant admin", rights: "participantAdmin" },
];
const roles = { submitter: "alice-app", reader: "reader", anyReader: "st-reader", admin: "ledger-api-user" };
const okSeen = seenInMessages([completion("cmd-ok", 10, null)], OURS);

test("matrixSentence lists every subject, asked or not", () => {
  const sentence = matrixSentence("list", subjects, [result("alice-app", "list", okSeen), result("none", "list", { status: 403, error: "PERMISSION_DENIED" })]);
  assert.match(
    sentence,
    /^list: alice-app \(the submitter; actAs alice\) saw ok; reader \(a user reading as alice; readAs alice\) was not asked; none .* saw refused \(403 PERMISSION_DENIED\)/,
  );
});

test("whoSees and meaning tell what the call log can read as whom", () => {
  const results = [
    result("alice-app", "list", okSeen),
    result("reader", "list", okSeen),
    result("none", "list", { status: 403, error: "PERMISSION_DENIED" }),
    result("st-reader", "list", okSeen),
    result("ledger-api-user", "list", {}),
  ];
  assert.deepEqual(whoSees("list", results), { sees: ["alice-app", "reader", "st-reader"], refused: ["none"], blind: ["ledger-api-user"] });
  const text = meaning("list", results, roles);
  assert.match(text, /^Of E20's successful command, alice-app, reader, st-reader saw it; none was refused; ledger-api-user saw nothing\./);
  assert.match(text, /may only read the acting party sees every completion/);
  assert.match(text, /as st-reader, without acting as the app's users\.$/);

  const onlySubmitter = meaning(
    "list",
    [result("alice-app", "list", okSeen), result("reader", "list", {}), result("st-reader", "list", { status: 403, error: "X" })],
    roles,
  );
  assert.match(onlySubmitter, /Only the submitting user sees its completions/);
  assert.match(onlySubmitter, /only as the user that submitted it/);
});

test("rejectedAnswer says what each attempt answered at once and what its completion carries", () => {
  const sync: SyncAnswer[] = [
    { label: "ok", path: "/v2/commands/submit-and-wait", status: 200, code: null, cause: "" },
    { label: "duplicate", path: "/v2/commands/async/submit", status: 200, code: null, cause: "" },
    { label: "bad", path: "/v2/commands/async/submit", status: 400, code: "DAML_INTERPRETATION_ERROR", cause: "assertion" },
    { label: "race-1", path: "/v2/commands/async/submit", status: 200, code: null, cause: "" },
    { label: "race-2", path: "/v2/commands/async/submit", status: 200, code: null, cause: "" },
  ];
  const seen = result(
    "alice-app",
    "list",
    seenInMessages(
      [
        completion("cmd-ok", 10, null),
        completion("cmd-ok", 11, {
          code: 6,
          message: "DUPLICATE_COMMAND(10,abc): A command with the given command id has already been successfully processed",
        }),
        completion("cmd-r1", 12, null),
        completion("cmd-r2", 12, { code: 10, message: "LOCAL_VERDICT_LOCKED_CONTRACTS(...)" }),
      ],
      OURS,
    ),
  );
  const answer = rejectedAnswer(sync, seen);
  assert.match(
    answer,
    /^ok: the submission answered 200, and it committed; duplicate: the submission answered 200, and its completion was a rejection with ALREADY_EXISTS \(6\)/,
  );
  assert.match(answer, /bad: the submission answered 400 DAML_INTERPRETATION_ERROR, and no completion was written for it/);
  assert.match(answer, /race-2: the submission answered 200, and its completion was a rejection with ABORTED \(10\)/);
  assert.match(
    answer,
    /carries a gRPC status code and the node's message, an offset, and no update id\. A submission the node refused at once left no completion\./,
  );
  assert.match(answer, /only by reading completions/);

  const none = rejectedAnswer([sync[0] as SyncAnswer, sync[2] as SyncAnswer], result("alice-app", "list", okSeen));
  assert.match(none, /No rejected completion was seen/);
});

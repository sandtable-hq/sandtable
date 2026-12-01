import assert from "node:assert/strict";
import { test } from "node:test";
import {
  consequences,
  countByClass,
  describeMemory,
  describeDoneRun,
  describeRestart,
  foldDoneSteps,
  formatApproxSeconds,
  joinNames,
  memoryShare,
  needsApproval,
  summarizeSteps,
  worstClass,
  type ClassifiedStep,
} from "./plan.ts";

const addValidator: ClassifiedStep[] = [
  { class: "safe", title: "Issue an onboarding secret for bank-c" },
  { class: "safe", title: "Render and validate the new configuration" },
  { class: "safe", title: "Create the databases of bank-c" },
  { class: "disruptive", title: "Restart the shared processes" },
  { class: "safe", title: "Wait until every node is ready" },
];

test("the worst class of a plan decides how it is shown", () => {
  assert.equal(worstClass([]), "safe");
  assert.equal(worstClass(addValidator), "disruptive");
  assert.equal(worstClass([...addValidator, { class: "destructive", title: "Drop databases" }]), "destructive");
});

test("only disruptive and destructive steps wait for approval", () => {
  assert.deepEqual(
    addValidator.filter(needsApproval).map((s) => s.title),
    ["Restart the shared processes"],
  );
});

test("steps are counted and summarized per class", () => {
  assert.deepEqual(countByClass(addValidator), { safe: 4, disruptive: 1, destructive: 0 });
  assert.equal(summarizeSteps(addValidator), "5 steps: 4 safe, 1 disruptive.");
  assert.equal(summarizeSteps([{ class: "safe" }]), "1 step: 1 safe.");
  assert.equal(summarizeSteps([]), "No steps.");
});

test("names are joined as a sentence", () => {
  assert.equal(joinNames([]), "");
  assert.equal(joinNames(["canton"]), "canton");
  assert.equal(joinNames(["canton", "splice"]), "canton and splice");
  assert.equal(joinNames(["a", "b", "c"]), "a, b, and c");
});

test("durations are rough on purpose", () => {
  assert.equal(formatApproxSeconds(0), "a moment");
  assert.equal(formatApproxSeconds(Number.NaN), "a moment");
  assert.equal(formatApproxSeconds(4), "a few seconds");
  assert.equal(formatApproxSeconds(58), "about 60 seconds");
  assert.equal(formatApproxSeconds(92), "about 90 seconds");
  assert.equal(formatApproxSeconds(150), "about 3 minutes");
});

test("a restart of the shared processes says who is away, for how long, and that data is kept", () => {
  assert.equal(
    describeRestart({ hosts: ["canton", "splice"], expectedSeconds: 90 }),
    "This restarts the shared processes canton and splice. Every node in them is away for about 90 seconds. Data is kept.",
  );
  assert.equal(
    describeRestart({ hosts: ["splice"], expectedSeconds: 60 }),
    "This restarts the shared process splice. Every node in it is away for about 60 seconds. Data is kept.",
  );
});

test("consequences are stated for every step that interrupts or loses something", () => {
  const restart = { hosts: ["canton", "splice"], expectedSeconds: 90 };
  assert.deepEqual(consequences(addValidator, restart), [describeRestart(restart)]);

  const remove: ClassifiedStep[] = [
    { class: "disruptive", title: "Restart without bank-b" },
    { class: "destructive", title: "Drop the databases of bank-b", loses: "the ledger data of bank-b" },
    { class: "destructive", title: "Forget bank-b" },
  ];
  assert.deepEqual(consequences(remove, null), [
    "Restart without bank-b: interrupts running nodes. The plan does not say which.",
    "Drop the databases of bank-b: loses the ledger data of bank-b.",
    "Forget bank-b: loses data. The plan does not say which.",
  ]);

  const stop: ClassifiedStep[] = [{ class: "disruptive", title: "Stop the network", interrupts: "every node" }];
  assert.deepEqual(consequences(stop), ["Stop the network: interrupts every node."]);
  assert.deepEqual(consequences([{ class: "safe", title: "Add party" }]), []);
});

test("memory estimates are shown in GiB, with the share of Docker's memory", () => {
  const estimate = { beforeMiB: 5222, afterMiB: 5530, limitMiB: 7834 };
  assert.equal(describeMemory(estimate), "Estimated memory grows from 5.1 GiB to 5.4 GiB, of 7.7 GiB available to Docker.");
  assert.ok(Math.abs(memoryShare(estimate) - 5530 / 7834) < 1e-9);
  assert.equal(memoryShare({ beforeMiB: 1, afterMiB: 9000, limitMiB: 7834 }), 1);
  assert.equal(memoryShare({ beforeMiB: 1, afterMiB: 1, limitMiB: 0 }), 1);
});

test("runs of done steps fold into one row, and steps that run, wait, or went wrong never do", () => {
  const states = ["done", "done", "done", "running", "pending", "done", "failed", "done", "done", "uncertain", "awaiting-approval", "cancelled"] as const;
  const steps = states.map((state, i) => ({ id: String(i + 1), state }));
  const rows = foldDoneSteps(steps);
  assert.deepEqual(
    rows.map((row) => (row.kind === "done" ? `done ${row.steps.map((s) => s.number).join(",")}` : `${row.number} ${row.step.state}`)),
    ["done 1,2,3", "4 running", "5 pending", "6 done", "7 failed", "done 8,9", "10 uncertain", "11 awaiting-approval", "12 cancelled"],
  );
  // A plan with nothing done, and a plan of one done step, are drawn step by step.
  assert.ok(foldDoneSteps([{ state: "pending" }, { state: "awaiting-approval" }]).every((row) => row.kind === "step"));
  assert.ok(foldDoneSteps([{ state: "done" }]).every((row) => row.kind === "step"));
  assert.equal(foldDoneSteps([{ state: "done" }, { state: "done" }], 3).length, 2);
  assert.equal(describeDoneRun([1, 2, 3, 4, 5, 6]), "6 steps done (1 to 6)");
  assert.equal(describeDoneRun([4]), "1 step done (4)");
});

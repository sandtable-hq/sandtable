import assert from "node:assert/strict";
import { PassThrough, Writable } from "node:stream";
import { test } from "node:test";
import type { Experiment } from "../experiments/catalog.ts";
import { FLAGS, hostUses, listText, planText, totalMinutes, type PlanFacts } from "./plan.ts";
import { decide, type Question, type Terminal } from "./prompt.ts";
import { buildSteps, type Step } from "./steps.ts";

const experiments: Experiment[] = [
  { id: "E15", title: "Proxy", file: "e15-proxy.qual.ts", asks: "proxy", minutes: 10, extraMemoryMB: 0, downloads: [], env: [] },
  {
    id: "E18",
    title: "PQS",
    file: "e18-pqs.qual.ts",
    asks: "pqs",
    minutes: 15,
    extraMemoryMB: 1000,
    downloads: [{ what: "registry.example/pqs:1", approxMB: 300 }],
    env: [],
  },
];
const steps = buildSteps({ experiments, exists: (path) => !path.includes("e18"), tenValidators: false });
const pick = (...ids: string[]): Step[] => steps.filter((step) => ids.includes(step.id));

const facts = (fields: Partial<PlanFacts> = {}): PlanFacts => ({
  dockerMiB: 7836,
  others: { count: 3, bytes: 520 * 1024 ** 2 },
  freeBytes: 10.4 * 1024 ** 3,
  floorBytes: 2 * 1024 ** 3,
  addsBytes: 2.5 * 1024 ** 3,
  newNetworks: ["qual-life"],
  imagesToPull: [{ reference: "registry.example/team/canton:7.7.7", bytes: "absent" }],
  hasData: (network) => network === "qual-a0",
  ...fields,
});

test("--list names every step with its estimate, needs, downloads, and what it disrupts, and every flag", () => {
  const text = listText(steps).join("\n");
  for (const step of steps) assert.match(text, new RegExp(`^  ${step.id}: `, "m"), step.id);
  for (const [flag] of FLAGS) assert.ok(text.includes(flag), flag);
  assert.match(text, /^npm run a0: phase A0 in one command\. \d+ steps, about \d+ h( \d+ min)? in all\./);
  assert.match(text, /estimate from measurements on the reference machine, by the spike and by phase A0's first run/);
  assert.match(text, /registry\.example\/pqs:1 \(about 300 MB, from named in the experiment's catalog entry\)/);
  assert.match(text, /e18 .*\[e2e\/experiments\/e18-pqs\.qual\.ts is not written yet\]/);
  assert.match(text, /disrupts +With --restart-docker, its last test restarts Docker, which stops every container on this machine/);
  assert.match(text, /qual-a0 \(36000\): topology, deploy, ledger, wallet, admin, watch, offline\./);
});

test("hosts are started before their first step and stopped after their last, and counted in the total", () => {
  const chosen = pick("runtime", "topology", "ledger", "network");
  const uses = hostUses(chosen, (network) => network === "qual-a0");
  assert.deepEqual(
    uses.map((use) => [use.host, use.first, use.last, use.openMinutes]),
    [
      ["qual-a0", "topology", "ledger", 3],
      ["qual-net", "network", "network", 6],
    ],
  );
  assert.equal(totalMinutes(chosen, uses), 2 + 2 + 4 + 20 + 3 + 2 + 6 + 2);
});

test("the plan says the steps, time, memory, disk, downloads, networks left, and what is disruptive", () => {
  const chosen = pick("e15", "e18", "a0-stop", "topology", "ledger", "lifecycle", "recovery");
  const text = planText({ steps: chosen, added: [], resume: false, keep: false, restartDocker: true, facts: facts() }).join("\n");
  assert.match(text, /^Phase A0: 7 steps, about \d+ h \d+ min\./);
  assert.match(text, /start qual-a0 and hold it for topology, ledger/);
  assert.match(text, /stop qual-a0, keeping its data/);
  assert.match(
    text,
    /Peak Docker memory: about 5\.3 GiB, for lifecycle\. One network runs at a time\. Docker has 7\.7 GiB; 3 other running containers use 520 MiB\./,
  );
  assert.match(
    text,
    /Disk: The run adds about 2\.5 GiB: 1 new network at about 1 GiB each \(qual-life\), and 1 image to pull\. Docker has 10\.4 GiB of free disk now/,
  );
  assert.match(text, /registry\.example\/team\/canton:7\.7\.7: about 1060 MB, from registry\.example \(pulled when e15 starts\)/);
  assert.match(text, /registry\.example\/pqs:1: about 300 MB, from named in the experiment's catalog entry \(e18\)/);
  assert.match(text, /qual-life +port base 30000 +\.sandtable\/qualification\/lifecycle/);
  assert.match(text, /e18 will not run: e2e\/experiments\/e18-pqs\.qual\.ts is not written yet\./);
  assert.match(
    text,
    /Disruptive, asked separately:\n {2}- recovery restarts Docker during its last test\. That stops every container on this machine, Sandtable's or not \(3 others run now\)\./,
  );

  const quiet = planText({
    steps: pick("runtime"),
    added: ["prepare (for privacy)"],
    resume: true,
    keep: true,
    restartDocker: false,
    facts: facts({ imagesToPull: [] }),
  }).join("\n");
  assert.match(quiet, /^Resuming phase A0: 1 step/);
  assert.match(quiet, /prepare \(for privacy\) is added: it needs it\./);
  assert.match(quiet, /busybox:1\.36, when not present: about 2 MB, from Docker Hub \(runtime\)/);
  assert.match(quiet, /Nothing disruptive outside Sandtable's own networks\./);
  const noRestart = planText({ steps: pick("recovery"), added: [], resume: false, keep: false, restartDocker: false, facts: facts() }).join("\n");
  assert.match(noRestart, /without --restart-docker, Docker is not restarted, so recovery's last test is skipped and recovery cannot pass/);
  const again = planText({ steps: pick("lifecycle"), added: [], resume: true, keep: false, restartDocker: false, facts: facts() }).join("\n");
  assert.match(again, /lifecycle: Running it again rewrites its spec to the SV alone/);
});

function terminal(interactive: boolean, answers: string[] | null): { terminal: Terminal; text: () => string } {
  const input = new PassThrough();
  let text = "";
  const output = new Writable({
    write(chunk: Buffer, _encoding, done) {
      text += chunk.toString();
      // Answers a question once it is asked, as a person does.
      if (text.endsWith("[y/N] ")) {
        const answer = answers?.shift();
        if (answer === undefined) input.end();
        else input.write(`${answer}\n`);
      }
      done();
    },
  });
  if (answers === null) input.end();
  return { terminal: { input, output, interactive }, text: () => text };
}

const SDK: Question = { id: "sdk", text: "Build with 9.2.0?", disruptive: false };
const RESTART: Question = { id: "docker-restart", text: "Restart Docker?", disruptive: true };

test("the prompt: nothing runs without a yes, and --yes never answers a disruptive question", async () => {
  const none = terminal(false, null);
  const refused = await decide(none.terminal, [SDK], 3, false);
  assert.equal(refused.run, false);
  assert.match(refused.refused ?? "", /There is no terminal to ask, so nothing ran\. .*\(--yes never accepts a disruptive step/);

  const unattended = terminal(false, null);
  const accepted = await decide(unattended.terminal, [SDK, RESTART], 3, true);
  assert.deepEqual(accepted, { run: true, answers: { sdk: true, "docker-restart": false }, refused: null });
  assert.match(unattended.text(), /Restart Docker\? Not asked without a terminal: no\./);
  assert.match(unattended.text(), /Running these 3 steps, by --yes\./);

  const person = terminal(true, ["y", "no", "yes"]);
  assert.deepEqual(await decide(person.terminal, [SDK, RESTART], 5, false), { run: true, answers: { sdk: true, "docker-restart": false }, refused: null });
  assert.match(person.text(), /Build with 9\.2\.0\? \[y\/N\] Restart Docker\? \[y\/N\] Run these 5 steps\? \[y\/N\] $/);

  const withYes = terminal(true, ["y"]);
  assert.deepEqual(await decide(withYes.terminal, [SDK, RESTART], 2, true), { run: true, answers: { sdk: true, "docker-restart": true }, refused: null });
  assert.match(
    withYes.text(),
    /Build with 9\.2\.0\? Yes, by --yes\.\nRestart Docker\? \[y\/N\] /,
    "--yes takes the plan's choice and still asks the disruptive question",
  );

  const enter = terminal(true, [""]);
  assert.equal((await decide(enter.terminal, [], 1, false)).run, false, "the default is no");
  const closed = terminal(true, []);
  assert.equal((await decide(closed.terminal, [RESTART], 1, false)).run, false, "a closed input is no");
});

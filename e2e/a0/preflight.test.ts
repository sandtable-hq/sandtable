import assert from "node:assert/strict";
import { test } from "node:test";
import { buildStackManifest } from "@sandtable/testkit";
import type { Experiment } from "../experiments/catalog.ts";
import { checkBefore } from "./between.ts";
import { diskAdvice, removeCommands } from "./cleanup.ts";
import { OTHER_CONTAINER, OTHER_PROJECT, OTHER_VOLUME, fakeDisk, fakeMachine, type FakeMachine } from "./fake-machine.ts";
import {
  DISK_FLOOR_BYTES,
  diskEstimate,
  evaluate,
  gatherFacts,
  newestSdk,
  preflightLines,
  restartMethod,
  type Check,
  type PreflightInput,
} from "./preflight.ts";
import { NETWORKS, buildSteps, type Step } from "./steps.ts";

const GIB = 1024 ** 3;
const manifest = buildStackManifest({ id: "alpha", splice: "7.7.7", damlSdk: "9.3.0", minCompose: "2.26.0" });
const experiment: Experiment = { id: "E15", title: "Proxy", file: "e15-proxy.qual.ts", asks: "proxy", minutes: 10, extraMemoryMB: 0, downloads: [], env: [] };
const steps = buildSteps({ experiments: [experiment], exists: () => true, tenValidators: false });
const only = (...ids: string[]): Step[] => steps.filter((step) => ids.includes(step.id));

const COMPOSE = `services:
  postgres:
    image: "postgres:\${POSTGRES_VERSION}"
    profiles:
      - sv
  canton:
    image: "\${IMAGE_REPO}canton:\${IMAGE_TAG}"
    profiles:
      - sv
`;
const ENV = "IMAGE_REPO=${IMAGE_REPO:-registry.example/team/}\nPOSTGRES_VERSION=${POSTGRES_VERSION:-99.1}\n";
const CANTON = "registry.example/team/canton:7.7.7";

interface Options {
  steps?: Step[];
  node?: string;
  busy?: number[];
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  upstream?: boolean;
  tenValidators?: boolean;
  restartDocker?: boolean;
  keep?: boolean;
}

async function check(machine: FakeMachine, options: Options = {}): Promise<{ checks: Check[]; text: string; input: PreflightInput }> {
  const input: PreflightInput = {
    root: "/repo",
    manifest,
    steps: options.steps ?? steps,
    restartDocker: options.restartDocker ?? false,
    tenValidators: options.tenValidators ?? false,
    keep: options.keep ?? false,
    helloSdk: "9.1.0",
  };
  const facts = await gatherFacts(input, {
    ...fakeDisk(machine),
    platform: options.platform ?? "darwin",
    env: options.env ?? {},
    nodeVersion: options.node ?? "22.18.0",
    probe: async (port) => ((options.busy ?? []).includes(port) ? "busy" : "free"),
    findUpstream: async () => (options.upstream === false ? null : "/cache"),
    readText: async (path) => (path.endsWith("compose.yaml") ? COMPOSE : ENV),
    builtInRestart: "node e2e/a0/docker-restart.ts",
  });
  const checks = evaluate(facts, input);
  return {
    checks,
    text: `${JSON.stringify(facts, (_, value: unknown) => (value instanceof Map ? [...value] : value))}\n${preflightLines(checks).join("\n")}`,
    input,
  };
}

const level = (checks: Check[], id: string): string | undefined => checks.find((entry) => entry.id === id)?.level;
const message = (checks: Check[], id: string): string =>
  checks
    .filter((entry) => entry.id === id)
    .map((entry) => entry.message)
    .join(" | ");

test("a healthy machine passes, and other projects are counted without their names", async () => {
  const machine = fakeMachine({ imagesPresent: { [CANTON]: 1_060_000_000, "postgres:99.1": 500_000_000 } });
  const { checks, text } = await check(machine);
  assert.deepEqual(
    checks.filter((entry) => entry.level !== "ok").map((entry) => `${entry.id}: ${entry.message}`),
    [],
  );
  assert.match(message(checks, "others"), /^1 running container not started by this run uses 512 MiB, which leaves 7\.5 GiB, enough for every step\.$/);
  assert.match(message(checks, "images"), /The stack's 2 images are present \(1\.5 GiB\)/);
  assert.match(message(checks, "dpm"), /dpm has no Daml SDK 9\.3\.0, the stack's; you will be asked whether to build the privacy DAR with 9\.2\.0/);
  for (const name of [OTHER_CONTAINER, OTHER_PROJECT, OTHER_VOLUME]) assert.ok(!text.includes(name), `${name} is never kept or shown`);
  assert.ok(
    machine.calls.every(
      (call) =>
        /^(docker (info|compose version|ps|stats|system df|image inspect)|dpm version|git --version)/.test(call) ||
        call === "docker run --rm --pull never --network none --entrypoint df postgres:99.1 -Pk /",
    ),
    `only reading commands, and the one throwaway df container of a local stack image: ${machine.calls.join("; ")}`,
  );
});

test("blocking: old Node, Docker down, old Compose, too little memory, the disk under its floor", async () => {
  assert.equal(level((await check(fakeMachine(), { node: "20.11.0" })).checks, "node"), "blocking");
  const down = await check(fakeMachine({ reachable: false }));
  assert.equal(level(down.checks, "docker"), "blocking");
  assert.match(message(down.checks, "docker"), /Docker does not answer\. Start Docker Desktop/);
  assert.equal(level((await check(fakeMachine({ compose: "2.20.1" }))).checks, "compose"), "blocking");
  const small = await check(fakeMachine({ memTotalBytes: 3 * GIB }));
  assert.equal(level(small.checks, "memory"), "blocking");
  assert.match(message(small.checks, "memory"), /give Docker more memory/);
  const full = await check(fakeMachine({ hostFreeBytes: 1.5 * GIB }));
  assert.equal(level(full.checks, "disk"), "blocking");
  assert.match(message(full.checks, "disk"), /1\.5 GiB of free disk .* under the 2\.0 GiB the run keeps free/);
});

test("the disk is measured where Docker keeps its data, against the room left in Docker Desktop's disk image", async () => {
  // The host has room, but the disk image is nearly full.
  const { checks } = await check(fakeMachine({ vmSizeBytes: 30e9 }));
  assert.equal(level(checks, "disk"), "blocking", "28.8 GB used of a 30 GB disk image");
});

test("Docker's own free disk, read in a throwaway container, wins over the host's and the disk image's", async () => {
  const present = { [CANTON]: 1_060_000_000, "postgres:99.1": 500_000_000 };
  // The host and the disk image's size both say there is room, but Docker's disk is full inside.
  const full = await check(fakeMachine({ imagesPresent: present, insideFreeKiB: 200 * 1024 }));
  assert.equal(level(full.checks, "disk"), "blocking");
  assert.match(message(full.checks, "disk"), /200 MiB of free disk/);
  // Never more than the host has.
  const host = await check(fakeMachine({ imagesPresent: present, insideFreeKiB: 900 * 1024 * 1024, hostFreeBytes: 1.5 * GIB }));
  assert.match(message(host.checks, "disk"), /1\.5 GiB of free disk/);
  // Without a local stack image, nothing runs, and the estimate stands in.
  const none = fakeMachine({ imagesPresent: {}, insideFreeKiB: 200 * 1024 });
  assert.equal(level((await check(none)).checks, "disk"), "ok");
  assert.ok(!none.calls.some((call) => call.startsWith("docker run")), "no image to read it with, so no container");
});

test("warnings: the run would cross the disk floor, busy ports, too little memory left, missing tools", async () => {
  const tight = await check(fakeMachine({ hostFreeBytes: 6 * GIB, imagesPresent: { [CANTON]: 1, "postgres:99.1": 1 } }));
  assert.equal(level(tight.checks, "disk"), "warn");
  assert.match(message(tight.checks, "disk"), /the run adds about 8\.0 GiB, which would leave less than 2\.0 GiB: it stops before a step when that happens/);

  const ports = await check(fakeMachine(), { busy: [NETWORKS.life.portBase + 75] });
  assert.equal(level(ports.checks, "ports"), "warn");
  assert.match(message(ports.checks, "ports"), /Ports 30075 in qual-life's range are taken by another program, so lifecycle may fail/);
  const own = await check(
    fakeMachine({ qual: [{ id: "aaaaaaaaaaaa", project: "st-qual-life", name: "st-qual-life-canton", running: true, memoryMiB: 2000 }] }),
    {
      busy: [NETWORKS.life.portBase + 75],
    },
  );
  assert.notEqual(level(own.checks, "ports"), "warn", "its own running network holds its ports");
  assert.match(message(own.checks, "leftovers"), /st-qual-life \(1 running, 0 stopped\)/);

  const crowded = await check(fakeMachine({ othersMemoryMiB: 4000 }));
  assert.equal(level(crowded.checks, "others"), "warn");
  assert.match(
    message(crowded.checks, "others"),
    /1 running container not started by this run uses 3\.9 GiB, which leaves 4\.1 GiB, less than privacy needs: stop them, or skip the largest steps/,
  );

  const noDpm = await check(fakeMachine({ dpm: null }));
  assert.equal(level(noDpm.checks, "dpm"), "warn");
  const noHello = await check(fakeMachine({ dpm: ["9.2.0"] }));
  assert.equal(level(noHello.checks, "dpm-watch"), "warn");
  assert.equal(level((await check(fakeMachine({ git: false }))).checks, "git"), "warn");
  const missing = buildSteps({ experiments: [experiment], exists: (path) => !path.includes("e15"), tenValidators: false });
  const files = await check(fakeMachine(), { steps: missing });
  assert.match(message(files.checks, "files"), /1 step file is not written yet, so e15 will not run: e2e\/experiments\/e15-proxy.qual.ts/);
});

test("ten validators only when the memory is there, and --keep with several networks", async () => {
  const ten = buildSteps({ experiments: [], exists: () => true, tenValidators: true });
  assert.equal(level((await check(fakeMachine({ memTotalBytes: 10 * GIB }), { steps: ten, tenValidators: true })).checks, "ten-validators"), "ok");
  const short = await check(fakeMachine({ othersMemoryMiB: 1500 }), { steps: ten, tenValidators: true });
  assert.equal(level(short.checks, "ten-validators"), "ok", "said, and not a reason to stop");
  assert.match(message(short.checks, "ten-validators"), /--ten-validators is dropped/);
  assert.equal(level((await check(fakeMachine(), { keep: true })).checks, "keep"), "warn");
  assert.equal(level((await check(fakeMachine(), { keep: true, steps: only("permissions") })).checks, "keep"), undefined);
});

test("how Docker would be restarted, and that it is said before anything runs", async () => {
  assert.deepEqual(restartMethod({ SANDTABLE_QUAL_DOCKER_RESTART: "my-restart" }, "linux", "x"), {
    command: "my-restart",
    description: "your command in SANDTABLE_QUAL_DOCKER_RESTART",
  });
  assert.equal(restartMethod({}, "darwin", "built-in")?.command, "built-in");
  assert.equal(restartMethod({}, "linux", "built-in"), null);
  const off = await check(fakeMachine());
  assert.match(message(off.checks, "docker-restart"), /without --restart-docker the recovery suite's last test is skipped/);
  const linux = await check(fakeMachine(), { platform: "linux", restartDocker: true });
  assert.equal(level(linux.checks, "docker-restart"), "warn");
  const mac = await check(fakeMachine(), { restartDocker: true });
  assert.match(message(mac.checks, "docker-restart"), /the built-in restart: `docker desktop restart`.*after you say yes to it/);
});

test("what the run adds to the disk: new networks and images to pull", async () => {
  const machine = fakeMachine({ volumes: [{ name: "st-qual-life_postgres", sizeMB: 800 }] });
  const input: PreflightInput = {
    root: "/repo",
    manifest,
    steps: only("lifecycle", "recovery", "runtime"),
    restartDocker: false,
    tenValidators: false,
    keep: false,
    helloSdk: null,
  };
  const facts = await gatherFacts(input, {
    ...fakeDisk(machine),
    env: {},
    nodeVersion: "22.18.0",
    probe: async () => "free",
    findUpstream: async () => "/cache",
    readText: async (path) => (path.endsWith("compose.yaml") ? COMPOSE : ENV),
    builtInRestart: "x",
  });
  const estimate = diskEstimate(facts, input.steps);
  assert.deepEqual(estimate.newNetworks, ["qual-recovery"], "qual-life has data already");
  assert.deepEqual(
    estimate.imagesToPull.map((image) => image.reference),
    ["postgres:99.1", CANTON],
  );
  assert.equal(Math.round(estimate.bytes / 1024 ** 2), 1024 + 500 + 1060 + 2);
  assert.equal(newestSdk(["9.10.0", "9.2.0", "10.0.1"]), "10.0.1");
});

test("between steps: Docker gone, the disk under its floor, and a network an earlier step left running", async () => {
  const lines: string[] = [];
  const stopped: string[] = [];
  const lifecycle = only("lifecycle")[0]!;
  const deps = (machine: FakeMachine, touched: string[] = []) => ({
    ...fakeDisk(machine),
    root: "/repo",
    keep: false,
    touched: new Set(touched),
    networks: Object.values(NETWORKS),
    stopNetwork: async (network: { name: string }) => {
      stopped.push(network.name);
      machine.qual = machine.qual.filter((container) => container.project !== `st-${network.name}`);
      return null;
    },
    out: (line: string) => lines.push(line),
  });

  assert.match(
    (await checkBefore(lifecycle, deps(fakeMachine({ reachable: false })))) ?? "",
    /Docker does not answer, and lifecycle and every step after it need it/,
  );

  const full = fakeMachine({ hostFreeBytes: 2.5 * GIB, volumes: [{ name: "st-qual-a0_postgres", sizeMB: 900 }] });
  const reason = await checkBefore(lifecycle, deps(full));
  assert.match(reason ?? "", /Docker has 2\.5 GiB of free disk, and lifecycle adds about 1\.0 GiB, which leaves less than the 2\.0 GiB/);
  const advice = lines.join("\n");
  assert.match(advice, /docker builder prune +# deletes Docker's build cache, for every project on this machine/);
  assert.match(
    advice,
    /^Docker has 2\.5 GiB of free disk, and lifecycle adds about 1\.0 GiB, which would leave less than the 2\.0 GiB the run keeps free, so it stops before lifecycle\./,
  );
  assert.match(advice, /Networks of this run: qual-a0 858 MiB/);
  assert.match(advice, /docker volume rm \$\(docker volume ls -q --filter label=com\.docker\.compose\.project=st-qual-a0\)/);
  assert.match(advice, /npm run a0 -- --resume/);
  assert.ok(!advice.includes(OTHER_VOLUME));

  const left = fakeMachine({ qual: [{ id: "bbbbbbbbbbbb", project: "st-qual-perm", name: "st-qual-perm-canton", running: true, memoryMiB: 4000 }] });
  assert.equal(await checkBefore(lifecycle, deps(left, ["qual-perm"])), null);
  assert.deepEqual(stopped, ["qual-perm"], "a network this run used is stopped, keeping its data");

  const foreign = fakeMachine({ qual: [{ id: "cccccccccccc", project: "st-qual-hello", name: "st-qual-hello-canton", running: true, memoryMiB: 4000 }] });
  assert.match(
    (await checkBefore(lifecycle, deps(foreign))) ?? "",
    /st-qual-hello is still running, which leaves Docker 3\.6 GiB of memory, and lifecycle needs about 5\.3 GiB/,
  );
  assert.deepEqual(stopped, ["qual-perm"], "one this run did not use is left alone");
});

test("the disk advice and removal commands say what each deletes, and run nothing", () => {
  const lines = diskAdvice({ freeBytes: null, floorBytes: DISK_FLOOR_BYTES, df: null, volumes: null, networks: [], next: null });
  assert.match(lines[0] ?? "", /Docker has unknown of free disk, under the 2\.0 GiB the run keeps free\./);
  assert.equal(lines.at(-1), "Then go on with: npm run a0 -- --resume");
  const before = diskAdvice({
    freeBytes: 7.4 * GIB,
    floorBytes: DISK_FLOOR_BYTES,
    df: null,
    volumes: null,
    networks: [],
    next: null,
    addsBytes: 7 * GIB,
    then: "Then start it again.",
  });
  assert.equal(before[0], "Docker has 7.4 GiB of free disk, and the run adds about 7.0 GiB, which would leave less than the 2.0 GiB the run keeps free.");
  assert.equal(before.at(-1), "Then start it again.");
  const remove = removeCommands(NETWORKS.life);
  for (let index = 0; index < remove.length; index += 2) assert.match(remove[index] ?? "", /^# Deletes /);
  assert.ok(remove.includes("rm -rf .sandtable/qualification/lifecycle"));
});

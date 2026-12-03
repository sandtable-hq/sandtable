// The steps of phase A0 (PLAN.md section 18) as `npm run a0` runs them, in order: preparing what the
// suites need, the experiments of e2e/experiments/catalog.ts on the shared qual-a0 network and a step
// that stops it, then every qualification suite under e2e/, cheapest and least disruptive first, with
// the recovery suite and its Docker restart last.
//
// Every figure here is an estimate, from measurements on the reference machine
// (docs/spike-findings.md, F8 to F16, and PLAN.md section 3): a cold start of the SV in about 135 s, a
// change to the set of validators in 100 to 230 s, and memory from the pre-flight model, 4.2 GB for the
// SV and its shared processes plus 0.3 GB per validator (measured: 5.1 GB for an SV and one validator
// with upstream's heaps, 4.7 GB for an SV and three with heaps sized from the node count). Disk per
// network is from the spike's Postgres volumes: 0.8 GB for an SV and three validators, 0.9 GB for an
// SV and ten. The experiments' times are what phase A0's first run measured (catalog.ts).

import { CAPABILITIES, type Capability } from "@sandtable/model";
import { A0_NETWORK, A0_PORT_BASE, A0_SUITE, A0_UNITS } from "../experiments/network.ts";
import type { Experiment } from "../experiments/catalog.ts";

export const MEMORY = { svMiB: 4200, perValidatorMiB: 300 } as const;
// What one network's volumes and containers take once it has run, in MiB.
export const NETWORK_DISK_MIB = 1024;
// Minutes to bring a network up from nothing (SV cold start, then its validators in one restart, then
// seeding), and to start one again that has data.
export const COLD_OPEN_MINUTES = 6;
export const WARM_OPEN_MINUTES = 3;
export const CLOSE_MINUTES = 2;

export interface NetworkDef {
  name: string;
  portBase: number;
  // The most validators it has while its steps run.
  validators: number;
  // Port blocks it can take: one per unit, and one for its apps' gateways.
  blocks: number;
  // The qualification folder its daemon keeps its state in: .sandtable/qualification/<suite>.
  suite: string;
  // The spec it runs from, relative to the repository. Used to stop it after an interrupted step.
  spec: string;
}

const qual = (suite: string, ...rest: string[]): string => [".sandtable", "qualification", suite, ...rest].join("/");

export const NETWORKS = {
  a0: { name: A0_NETWORK, portBase: A0_PORT_BASE, validators: 2, blocks: 4, suite: A0_SUITE, spec: qual(A0_SUITE, "hello", "sandtable.json") },
  hello: { name: "qual-hello", portBase: 35000, validators: 2, blocks: 4, suite: "samples", spec: qual("samples", "hello", "sandtable.json") },
  perm: { name: "qual-perm", portBase: 33000, validators: 1, blocks: 2, suite: "permissions", spec: qual("permissions", "sandtable.json") },
  privacy: { name: "qual-privacy", portBase: 32000, validators: 4, blocks: 5, suite: "privacy", spec: qual("privacy", "sandtable.json") },
  hosting: { name: "qual-hosting", portBase: 38000, validators: 3, blocks: 4, suite: "hosting", spec: qual("hosting", "sandtable.json") },
  traffic: { name: "qual-traffic", portBase: 37000, validators: 2, blocks: 3, suite: "traffic", spec: qual("traffic", "sandtable.json") },
  // The network suite's own network, held open by the runner: it adds validators it leaves behind,
  // so it runs where nothing else rewrites the spec.
  net: { name: "qual-net", portBase: 34000, validators: 3, blocks: 4, suite: "network", spec: qual("network", "sandtable.json") },
  life: { name: "qual-life", portBase: 30000, validators: 4, blocks: 5, suite: "lifecycle", spec: qual("lifecycle", "sandtable.json") },
  recovery: { name: "qual-recovery", portBase: 31000, validators: 2, blocks: 3, suite: "recovery", spec: qual("recovery", "sandtable.json") },
} as const satisfies Record<string, NetworkDef>;

export type HostId = "qual-a0" | "qual-net";

// A network the runner opens and holds for the steps that attach to a running daemon.
export interface HostDef {
  id: HostId;
  network: NetworkDef;
  // a0: opened with openA0Network, as the experiments open it. spec: the runner writes an SV-only
  // spec the first time and never rewrites it.
  opener: "a0" | "spec";
}

export const HOSTS: Record<HostId, HostDef> = {
  "qual-a0": { id: "qual-a0", network: NETWORKS.a0, opener: "a0" },
  "qual-net": { id: "qual-net", network: NETWORKS.net, opener: "spec" },
};

export interface StepDownload {
  what: string;
  approxMB: number | null;
  from: string;
  // The variable that allows it, which the runner sets to 1 only after a yes at the prompt.
  allowedBy?: string;
}

export type StepKind = "prepare" | "experiment" | "stop" | "suite";

export interface Step {
  id: string;
  kind: StepKind;
  title: string;
  // What it proves, in a sentence.
  proves: string;
  // Test files the step's child process runs with node:test, relative to the repository.
  files: string[];
  // The name its qualification report is written under, and its folder under .sandtable/qualification.
  suite: string;
  capability: Capability | null;
  minutes: number;
  // Peak Docker memory while it runs, in MiB. Zero when it starts no network.
  memoryMiB: number;
  network: NetworkDef | null;
  host: HostId | null;
  downloads: StepDownload[];
  // Environment variables the runner sets for it, beyond the harness's own.
  env: string[];
  // What it needs, in words.
  needs: string[];
  // What it disrupts outside Sandtable's own networks. Null when nothing.
  disruptive: string | null;
  // Steps that must run before it in the same run, added when it is selected alone.
  requires: string[];
  // What running it again on the same network does, when that is more than repeating it.
  rerun: string | null;
  // Set when the step cannot run as the repository is now, such as an experiment file not written yet.
  missing: string | null;
}

export function memoryFor(validators: number, extraMiB = 0): number {
  return MEMORY.svMiB + MEMORY.perValidatorMiB * validators + extraMiB;
}

const capabilityOf = (id: string): Capability | null => ((CAPABILITIES as readonly string[]).includes(id) ? (id as Capability) : null);

function suiteStep(fields: Omit<Step, "kind" | "capability" | "memoryMiB" | "requires" | "rerun" | "missing" | "suite"> & Partial<Step>): Step {
  return {
    kind: "suite",
    capability: capabilityOf(fields.id),
    memoryMiB: fields.network ? memoryFor(fields.network.validators) : 0,
    requires: [],
    rerun: null,
    missing: null,
    suite: fields.id,
    ...fields,
  };
}

const HOST_ENV = ["SANDTABLE_URL", "SANDTABLE_TOKEN"];

export interface CatalogInput {
  experiments: readonly Experiment[];
  // Whether a file exists, relative to the repository.
  exists(path: string): boolean;
  tenValidators: boolean;
}

export function buildSteps(input: CatalogInput): Step[] {
  const steps: Step[] = [];
  steps.push({
    id: "prepare",
    kind: "prepare",
    title: "Prepare what the suites need",
    proves:
      "The stack's upstream files are cached and verified and copied into each suite's folder, and the privacy suite's DAR is built from e2e/privacy/daml with dpm",
    files: ["e2e/a0/steps/prepare.step.ts"],
    suite: "a0-prepare",
    capability: null,
    minutes: 3,
    memoryMiB: 0,
    network: null,
    host: null,
    downloads: [
      { what: "the stack's upstream files, only when no verified copy is cached", approxMB: 0.4, from: "raw.githubusercontent.com, at the stack's tag" },
    ],
    env: ["SANDTABLE_A0_RUN_DIR", "SANDTABLE_A0_DAML_SDK"],
    needs: ["dpm with a Daml SDK installed, for the privacy DAR"],
    disruptive: null,
    requires: [],
    rerun: null,
    missing: null,
  });

  const a0 = NETWORKS.a0;
  input.experiments.forEach((experiment, index) => {
    const file = `e2e/experiments/${experiment.file}`;
    steps.push({
      id: experiment.id.toLowerCase(),
      kind: "experiment",
      title: `${experiment.id}: ${experiment.title}`,
      proves: `Answers: ${experiment.asks}. Each answer is recorded as a finding, a "no" included`,
      files: [file],
      suite: A0_SUITE,
      capability: null,
      // The first experiment brings qual-a0 up; the others find it running.
      minutes: experiment.minutes + (index === 0 ? COLD_OPEN_MINUTES : 0),
      memoryMiB: memoryFor(a0.validators, experiment.extraMemoryMB),
      network: a0,
      host: null,
      downloads: experiment.downloads.map((download) => ({
        what: download.what,
        approxMB: download.approxMB,
        from: download.allowedBy
          ? `the registry it names, and only if you say yes at the prompt (${download.allowedBy}=1)`
          : "named in the experiment's catalog entry",
        ...(download.allowedBy ? { allowedBy: download.allowedBy } : {}),
      })),
      env: ["SANDTABLE_QUAL_FINDINGS", "SANDTABLE_QUAL_KEEP=1", ...experiment.env.map((entry) => `${entry.name}${entry.required ? " (required)" : ""}`)],
      needs: experiment.env.filter((entry) => entry.required).map((entry) => `${entry.name}: ${entry.meaning}`),
      disruptive: null,
      requires: [],
      rerun: null,
      missing: input.exists(file) ? null : `${file} is not written yet`,
    });
  });
  if (input.experiments.length > 0) {
    steps.push({
      id: "a0-stop",
      kind: "stop",
      title: `Stop ${a0.name}, keeping its data`,
      proves: `${a0.name} is stopped through the control API after the experiments, as a suite's close does`,
      files: ["e2e/a0/steps/stop-network.step.ts"],
      suite: A0_SUITE,
      capability: null,
      minutes: CLOSE_MINUTES,
      memoryMiB: memoryFor(a0.validators),
      network: a0,
      host: null,
      downloads: [],
      env: ["SANDTABLE_A0_STOP_SPEC", "SANDTABLE_A0_STOP_SUITE"],
      needs: [],
      disruptive: null,
      requires: [],
      rerun: null,
      missing: null,
    });
  }

  const life = input.tenValidators ? { ...NETWORKS.life, validators: 10, blocks: 11 } : NETWORKS.life;
  steps.push(
    suiteStep({
      id: "shared-layout",
      title: "Shared layout rendering",
      proves: "Each preset renders against the pinned upstream files and Compose resolves the merged configuration, which passes the layout's checks",
      files: ["e2e/shared-layout/render.qual.ts"],
      minutes: 1,
      network: null,
      host: null,
      downloads: [],
      env: ["SANDTABLE_UPSTREAM_DIR"],
      needs: ["the Docker client with Compose", "the stack's upstream files (prepare)"],
      disruptive: null,
      requires: ["prepare"],
    }),
    suiteStep({
      id: "runtime",
      title: "The runtime driver against a real Docker",
      proves: "The driver brings up, inspects, and removes a throwaway Compose project of its own",
      files: ["e2e/runtime/driver.qual.ts"],
      minutes: 2,
      memoryMiB: 50,
      network: null,
      host: null,
      downloads: [{ what: "busybox:1.36, when not present", approxMB: 2, from: "Docker Hub" }],
      env: [],
      needs: ["Docker"],
      disruptive: null,
    }),
    suiteStep({
      id: "topology",
      title: "Topology: party hosting and the vetting matrix",
      proves: "Party hosting and vetting read through the daemon agree with the nodes",
      files: ["e2e/topology/topology.qual.ts"],
      minutes: 2,
      network: a0,
      host: "qual-a0",
      downloads: [],
      env: HOST_ENV,
      needs: [`${a0.name} up, held by the runner`],
      disruptive: null,
    }),
    suiteStep({
      id: "deploy",
      title: "Deploy: DARs, parties, submissions",
      proves: "A DAR uploads and is vetted on two validators, parties are allocated once, and a two-party create commits and is idempotent by command id",
      files: ["e2e/deploy/deploy.qual.ts"],
      minutes: 3,
      network: a0,
      host: "qual-a0",
      downloads: [],
      env: [...HOST_ENV, "SANDTABLE_QUAL_DAR", "SANDTABLE_QUAL_TEMPLATE", "SANDTABLE_QUAL_CREATE"],
      needs: [`${a0.name} up`, "the hello sample's DAR, committed in samples/hello/daml"],
      disruptive: null,
    }),
    suiteStep({
      id: "ledger",
      title: "Ledger: collectors, the index, the same transaction across validators",
      proves: "Collectors reach the ledger end, the index agrees with the nodes, and a transaction is matched across validators by update id",
      files: ["e2e/ledger/ledger.qual.ts"],
      minutes: 4,
      network: a0,
      host: "qual-a0",
      downloads: [],
      env: ["SANDTABLE_DAEMON_URL", "SANDTABLE_TOKEN"],
      needs: [`${a0.name} up, with a two-party transaction (the deploy step makes one)`],
      disruptive: null,
    }),
    suiteStep({
      id: "wallet",
      title: "The wallet: CIP-103 for the dApps you test",
      proves:
        "Sandtable's CIP-103 endpoint, driven as the dApp SDK's remote adapter drives it: a connection and a transaction approved through the session's routes, the transaction committed with the update the event stream reports, a rejection, and ledgerApi refusing to submit",
      files: ["e2e/wallet/wallet.qual.ts"],
      minutes: 2,
      network: a0,
      host: "qual-a0",
      downloads: [],
      env: HOST_ENV,
      needs: [`${a0.name} up, with the hello sample's seed users and DAR`],
      disruptive: null,
    }),
    suiteStep({
      id: "admin",
      title: "The Admin API and the M3 topology views",
      proves: `Each participant answers status, connections, and traffic through the Admin API, and ${A0_UNITS.b} is taken offline and back (spike E13)`,
      files: ["e2e/topology/admin.qual.ts"],
      minutes: 5,
      network: a0,
      host: "qual-a0",
      downloads: [],
      env: [...HOST_ENV, "SANDTABLE_QUAL_OFFLINE"],
      needs: [`${a0.name} up`, "the stack's canton image, which the Admin API protos are copied from"],
      disruptive: null,
    }),
    suiteStep({
      id: "watch",
      title: "Watch mode on a live network",
      proves: "A changed package with an unchanged version is refused as known, and the next patch version is taken",
      files: ["e2e/deploy/watch.qual.ts"],
      minutes: 8,
      network: a0,
      host: "qual-a0",
      downloads: [],
      env: [...HOST_ENV, "SANDTABLE_QUAL_WATCH_DAR", "SANDTABLE_QUAL_WATCH_SPEC_DIR"],
      needs: [`${a0.name} up`, "dpm with the Daml SDK the hello sample's daml.yaml names"],
      disruptive: null,
      rerun: `Each run uploads two more versions of the hello package to ${a0.name}'s validators, which keep them`,
    }),
    suiteStep({
      id: "offline",
      title: "Taking a validator offline (spike E13)",
      proves: `${A0_UNITS.b} goes offline without a restart, whether its validator app reconnects it is recorded, and it comes back online`,
      files: ["e2e/network/offline.qual.ts"],
      minutes: 10,
      network: a0,
      host: "qual-a0",
      downloads: [],
      env: [...HOST_ENV, "SANDTABLE_QUALIFY=network", "SANDTABLE_NETWORK", "SANDTABLE_QUAL_OFFLINE"],
      needs: [`${a0.name} up`],
      disruptive: null,
    }),
    suiteStep({
      id: "permissions",
      title: "Permissions",
      proves: "Reading and submitting without the right are refused with the node's code, and granting and revoking change the outcome",
      files: ["e2e/permissions/permissions.qual.ts"],
      minutes: 10,
      network: NETWORKS.perm,
      host: null,
      downloads: [],
      env: ["SANDTABLE_QUAL_DAR", "SANDTABLE_QUAL_TEMPLATE", "SANDTABLE_QUAL_CREATE"],
      needs: ["the hello sample's DAR, for a template with one signatory"],
      disruptive: null,
    }),
    suiteStep({
      id: "samples",
      title: "The hello sample, started with one command",
      proves:
        "sandtable start --yes prints Sandtable's address, brings samples/hello up and seeds it, gives a token the node accepts, and on Ctrl-C says what keeps running",
      files: ["e2e/samples/hello.qual.ts"],
      minutes: 10,
      network: NETWORKS.hello,
      host: null,
      downloads: [],
      env: ["SANDTABLE_QUAL_CLI"],
      needs: ["the CLI, apps/cli"],
      disruptive: null,
    }),
    suiteStep({
      id: "privacy",
      title: "Privacy",
      proves: "Uninvolved and fetch-only participants show no events, a parked one shows unknown, and one added later shows not linked then",
      files: ["e2e/privacy/privacy.qual.ts"],
      minutes: 25,
      network: NETWORKS.privacy,
      host: null,
      downloads: [],
      env: ["SANDTABLE_QUAL_PRIVACY_DAR"],
      needs: ["the privacy DAR (prepare)"],
      disruptive: null,
      requires: ["prepare"],
      rerun:
        "Running it again rewrites its spec to three validators, so the plan that brings it up removes bank-d, which the last run added, with its data on that test network",
    }),
    suiteStep({
      id: "hosting",
      title: "A party on several validators",
      proves:
        "The seed hosts a party on three validators with their permissions, its transactions reach every host, only the submission host submits, a hosting change restarts nothing, and a new host for a party with contracts is refused",
      files: ["e2e/hosting/hosting.qual.ts"],
      minutes: 20,
      network: NETWORKS.hosting,
      host: null,
      downloads: [],
      env: [],
      needs: [],
      disruptive: null,
    }),
    suiteStep({
      id: "traffic",
      title: "Traffic, exact for the local network",
      proves:
        "A transaction's envelopes add up to what its submitter paid, every view is on one envelope and each view envelope's cost has a size, a multi-hosted party's view goes to both hosts, and what a validator spends beyond its transactions is never negative",
      files: ["e2e/traffic/traffic.qual.ts"],
      minutes: 15,
      network: NETWORKS.traffic,
      host: null,
      downloads: [],
      env: [],
      needs: ["the hello sample's DAR, committed in samples/hello/daml"],
      disruptive: null,
    }),
    suiteStep({
      id: "network",
      title: "The network screen's changes, through the daemon's routes",
      proves: "Three validators are added in one plan with one restart, one is parked and brought back, and one is removed after its plan is approved",
      files: ["e2e/network/network.qual.ts"],
      minutes: 20,
      network: NETWORKS.net,
      host: "qual-net",
      downloads: [],
      env: [...HOST_ENV, "SANDTABLE_QUALIFY=network", "SANDTABLE_NETWORK"],
      needs: [`${NETWORKS.net.name} up, held by the runner`],
      disruptive: null,
      rerun: `It leaves the validators qual-a and qual-b in ${NETWORKS.net.name} and cannot pass again on it: remove ${NETWORKS.net.name} first to run it again`,
    }),
    suiteStep({
      id: "lifecycle",
      title: "Lifecycle",
      proves: "minimal comes up, validators are added in one plan with one restart, parked, removed, re-added, and an invalid one is refused or rolled back",
      files: ["e2e/lifecycle/lifecycle.qual.ts"],
      minutes: input.tenValidators ? 32 : 25,
      network: life,
      host: null,
      downloads: [],
      env: ["SANDTABLE_QUAL_TEN_VALIDATORS (with --ten-validators)"],
      needs: input.tenValidators ? ["memory for an SV and ten validators"] : [],
      disruptive: null,
      rerun:
        "Running it again rewrites its spec to the SV alone, so the plan that brings it up removes the validators the last run left, with their data on that test network",
    }),
    suiteStep({
      id: "recovery",
      title: "Recovery",
      proves:
        "The daemon killed mid-change, a killed shared host, a parked validator across a daemon restart, and a Docker restart all converge with no duplicates",
      files: ["e2e/recovery/recovery.qual.ts"],
      minutes: 30,
      network: NETWORKS.recovery,
      host: null,
      downloads: [],
      env: ["SANDTABLE_QUAL_DOCKER_RESTART (with --restart-docker)"],
      needs: ["--restart-docker and a yes at the prompt for its last test; without them that test is skipped and recovery cannot pass"],
      disruptive: "With --restart-docker, its last test restarts Docker, which stops every container on this machine, Sandtable's or not",
    }),
  );
  return steps;
}

// The host a step attaches to, or the network a step starts itself.
export function hostOf(step: Step): HostDef | null {
  return step.host === null ? null : HOSTS[step.host];
}

// The networks a list of steps makes, in order of first use.
export function networksOf(steps: readonly Step[]): NetworkDef[] {
  const seen = new Map<string, NetworkDef>();
  for (const step of steps) if (step.network && !seen.has(step.network.name)) seen.set(step.network.name, step.network);
  return [...seen.values()];
}

// The loopback ports a network's blocks span: [first, last].
export function portRange(network: NetworkDef): [number, number] {
  return [network.portBase, network.portBase + 100 * network.blocks - 1];
}

// What `npm run a0` says before it does anything: the catalog for --list, and the plan it asks about,
// with times, memory, disk, downloads, the networks it leaves, and what is disruptive. Plain functions
// from data to lines, so the text is tested without a machine.

import { columns, gibFromMiB, minutes, size } from "./format.ts";
import { peakStep, type ImageFact } from "./preflight.ts";
import { knownSizeMB, registryOf } from "./images.ts";
import { CLOSE_MINUTES, COLD_OPEN_MINUTES, HOSTS, WARM_OPEN_MINUTES, networksOf, type HostId, type Step } from "./steps.ts";

export interface HostUse {
  host: HostId;
  first: string;
  last: string;
  steps: string[];
  openMinutes: number;
}

// The hosts the steps attach to: opened before the first of their steps, closed after the last.
export function hostUses(steps: readonly Step[], hasData: (network: string) => boolean = () => false): HostUse[] {
  const uses = new Map<HostId, HostUse>();
  for (const step of steps) {
    if (step.host === null) continue;
    const use = uses.get(step.host);
    if (use) {
      use.last = step.id;
      use.steps.push(step.id);
    } else {
      const network = HOSTS[step.host].network.name;
      uses.set(step.host, {
        host: step.host,
        first: step.id,
        last: step.id,
        steps: [step.id],
        openMinutes: hasData(network) ? WARM_OPEN_MINUTES : COLD_OPEN_MINUTES,
      });
    }
  }
  return [...uses.values()];
}

// Steps that cannot run, such as an experiment not written yet, take no time.
export function totalMinutes(steps: readonly Step[], hosts: readonly HostUse[]): number {
  return steps.reduce((sum, step) => sum + (step.missing ? 0 : step.minutes), 0) + hosts.reduce((sum, use) => sum + use.openMinutes + CLOSE_MINUTES, 0);
}

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

const networkCell = (step: Step): string => (step.network ? `${step.network.name} (${step.network.portBase})` : "-");
const memoryCell = (step: Step): string => (step.memoryMiB >= 1024 ? gibFromMiB(step.memoryMiB) : step.memoryMiB > 0 ? `${step.memoryMiB} MiB` : "-");

function stepTable(steps: readonly Step[]): string[] {
  return columns([
    ["#", "step", "takes", "memory", "network (port base)", "what"],
    ...steps.map((step, index) => [
      String(index + 1),
      step.id,
      minutes(step.minutes),
      memoryCell(step),
      networkCell(step),
      step.missing ? `${step.title} [${step.missing}]` : step.title,
    ]),
  ]);
}

const ESTIMATES =
  "Every time, memory, and disk figure is an estimate from measurements on the reference machine, by the spike and by phase A0's first run (docs/spike-findings.md), not a promise.";

export const FLAGS: readonly [string, string][] = [
  ["--list", "print this and exit, touching nothing"],
  ["--preflight", "run the checks, which change nothing, and exit"],
  ["--dry-run", "run the checks and print the plan, then exit: nothing is asked or run"],
  ["--only <ids>", "run only these steps (comma-separated, or the flag repeated)"],
  ["--skip <ids>", "leave these steps out"],
  ["--resume", "run again the steps the latest run did not pass, into its folder"],
  ["--yes", "accept the plan without asking; never accepts a disruptive step"],
  ["--restart-docker", "offer the recovery suite's Docker restart, asked separately"],
  ["--ten-validators", "grow lifecycle's network to ten validators, when the memory is there"],
  ["--keep", "leave each network running at the end"],
  ["--force", "start despite preflight warnings, never despite a blocking problem"],
];

export function listText(steps: readonly Step[]): string[] {
  const hosts = hostUses(steps);
  const lines = [`npm run a0: phase A0 in one command. ${plural(steps.length, "step")}, about ${minutes(totalMinutes(steps, hosts))} in all.`, ESTIMATES, ""];
  lines.push(...stepTable(steps), "", "Each step:");
  for (const step of steps) {
    lines.push(`  ${step.id}: ${step.title}`);
    const details: [string, string][] = [
      ["proves", step.proves],
      ["files", step.files.join(", ")],
      ["needs", step.needs.join("; ") || "-"],
      ["env", step.env.join(", ") || "-"],
      [
        "downloads",
        step.downloads
          .map((download) => `${download.what} (${download.approxMB === null ? "size unknown" : `about ${download.approxMB} MB`}, from ${download.from})`)
          .join("; ") || "nothing",
      ],
      ["disrupts", step.disruptive ?? "nothing outside Sandtable"],
    ];
    if (step.rerun) details.push(["again", step.rerun]);
    if (step.missing) details.push(["missing", step.missing]);
    lines.push(...columns(details, "    "));
  }
  if (hosts.length > 0) {
    lines.push("", "Networks the runner holds open for the steps that attach to a running daemon:");
    for (const use of hosts) {
      const network = HOSTS[use.host].network;
      lines.push(
        `  ${network.name} (${network.portBase}): ${use.steps.join(", ")}. Started before ${use.first} (about ${COLD_OPEN_MINUTES} min, ${WARM_OPEN_MINUTES} when it has data) and stopped, keeping its data, after ${use.last}.`,
      );
    }
  }
  lines.push(
    "",
    "Before running, it also downloads any of the stack's images that are not present (preflight names them), and checks the machine first (--preflight).",
    "Disruptive: only the recovery suite's Docker restart, which stops every container on this machine. It is offered only with --restart-docker and asked separately, default no.",
    "",
    "Flags:",
    ...columns(FLAGS, "  "),
  );
  return lines;
}

export interface PlanFacts {
  dockerMiB: number | null;
  others: { count: number; bytes: number } | null;
  freeBytes: number | null;
  floorBytes: number;
  addsBytes: number | null;
  newNetworks: string[];
  imagesToPull: ImageFact[];
  hasData(network: string): boolean;
}

export interface PlanInput {
  steps: readonly Step[];
  added: readonly string[];
  resume: boolean;
  keep: boolean;
  restartDocker: boolean;
  facts: PlanFacts;
}

export function planText(input: PlanInput): string[] {
  const { steps, facts } = input;
  const hosts = hostUses(steps, facts.hasData);
  const lines = [
    `${input.resume ? "Resuming phase A0" : "Phase A0"}: ${plural(steps.length, "step")}, about ${minutes(totalMinutes(steps, hosts))}.`,
    ESTIMATES,
    "",
  ];
  const rows: string[][] = [["#", "step", "takes", "memory", "network (port base)", "what"]];
  steps.forEach((step, index) => {
    const opening = hosts.find((use) => use.first === step.id);
    if (opening) {
      const network = HOSTS[opening.host].network;
      rows.push([
        "",
        "",
        minutes(opening.openMinutes),
        memoryCell(step),
        networkCell(step),
        `start ${network.name} and hold it for ${opening.steps.join(", ")}`,
      ]);
    }
    rows.push([
      String(index + 1),
      step.id,
      minutes(step.minutes),
      memoryCell(step),
      networkCell(step),
      step.missing ? `${step.title} [${step.missing}]` : step.title,
    ]);
    const closing = hosts.find((use) => use.last === step.id);
    if (closing) {
      const network = HOSTS[closing.host].network;
      rows.push(["", "", minutes(CLOSE_MINUTES), "", "", input.keep ? `leave ${network.name} running (--keep)` : `stop ${network.name}, keeping its data`]);
    }
  });
  lines.push(...columns(rows), "");

  const peak = peakStep(steps);
  if (peak !== null && peak.memoryMiB > 0) {
    const docker = facts.dockerMiB === null ? "" : ` Docker has ${gibFromMiB(facts.dockerMiB)}`;
    const others =
      facts.others === null
        ? ""
        : facts.others.count === 0
          ? ", and no other container runs."
          : `; ${facts.others.count} other running containers use ${size(facts.others.bytes)}.`;
    lines.push(`Peak Docker memory: about ${gibFromMiB(peak.memoryMiB)}, for ${peak.id}. One network runs at a time.${docker}${others}`);
  }
  const free = facts.freeBytes === null ? "Free disk is unknown" : `Docker has ${size(facts.freeBytes)} of free disk now`;
  const adds =
    facts.addsBytes === null
      ? "What the run adds is unknown"
      : `The run adds about ${size(facts.addsBytes)}: ${facts.newNetworks.length} new network${facts.newNetworks.length === 1 ? "" : "s"} at about 1 GiB each${facts.newNetworks.length > 0 ? ` (${facts.newNetworks.join(", ")})` : ""}, and ${facts.imagesToPull.length} image${facts.imagesToPull.length === 1 ? "" : "s"} to pull`;
  lines.push(`Disk: ${adds}. ${free}; the run stops before a step when it falls under ${size(facts.floorBytes)}, and says what to free.`);

  lines.push("", "Downloads:");
  const downloads: string[] = [];
  const firstNetwork = steps.find((step) => step.network !== null);
  for (const image of facts.imagesToPull) {
    const mb = knownSizeMB(image.reference);
    downloads.push(
      `${image.reference}: ${mb === null ? "size unknown" : `about ${mb} MB`}, from ${registryOf(image.reference)} (pulled when ${firstNetwork?.id ?? "the first network"} starts)`,
    );
  }
  for (const step of steps)
    for (const download of step.downloads)
      downloads.push(`${download.what}: ${download.approxMB === null ? "size unknown" : `about ${download.approxMB} MB`}, from ${download.from} (${step.id})`);
  lines.push(...(downloads.length > 0 ? downloads.map((line) => `  - ${line}`) : ["  - nothing"]));

  const networks = networksOf(steps);
  if (networks.length > 0) {
    lines.push("", `Networks it makes or reuses, ${input.keep ? "left running (--keep)" : "left stopped with their data"} at the end:`);
    lines.push(...columns(networks.map((network) => [network.name, `port base ${network.portBase}`, network.spec.split("/").slice(0, 3).join("/")])));
  }

  const notes = [
    ...input.added.map((added) => `${added} is added: it needs it.`),
    ...steps.filter((step) => step.missing !== null).map((step) => `${step.id} will not run: ${step.missing}.`),
    ...(input.resume ? steps.filter((step) => step.rerun !== null).map((step) => `${step.id}: ${step.rerun}.`) : []),
  ];
  if (notes.length > 0) lines.push("", "Notes:", ...notes.map((note) => `  - ${note}`));

  lines.push("");
  const recovery = steps.some((step) => step.id === "recovery");
  if (recovery && input.restartDocker) {
    lines.push(
      "Disruptive, asked separately:",
      `  - recovery restarts Docker during its last test. That stops every container on this machine, Sandtable's or not${facts.others && facts.others.count > 0 ? ` (${facts.others.count} others run now)` : ""}. Containers with a restart policy start again; the others stay stopped until you start them. Default: no.`,
    );
  } else if (recovery) {
    lines.push("Nothing disruptive: without --restart-docker, Docker is not restarted, so recovery's last test is skipped and recovery cannot pass.");
  } else {
    lines.push("Nothing disruptive outside Sandtable's own networks.");
  }
  return lines;
}

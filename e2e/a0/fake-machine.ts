// A machine for the tests of e2e/a0, without Docker: a CommandRunner that answers the docker, dpm, and
// git commands the runner reads with, from a description, and file-system answers for the disk. It
// includes another project's container and volume, whose names the tests check never reach output.

import type { CommandRunner } from "../harness/record.ts";
import type { DiskDeps } from "./machine.ts";

export const OTHER_CONTAINER = "someone-elses-db";
export const OTHER_PROJECT = "someone-elses-project";
export const OTHER_VOLUME = "someone-elses-volume";
const GB = 1e9;

export interface FakeMachine {
  reachable: boolean;
  serverVersion: string;
  compose: string;
  memTotalBytes: number;
  cpus: number;
  // Containers: the other project's one is added unless `noOthers`.
  qual: { id: string; project: string; name: string; running: boolean; memoryMiB: number; sizeMB?: number }[];
  noOthers?: boolean;
  othersMemoryMiB: number;
  volumes: { name: string; sizeMB: number }[];
  imagesPresent: Record<string, number>;
  dpm: string[] | null;
  git: boolean;
  hostFreeBytes: number;
  vmSizeBytes: number;
  // Free KiB inside Docker's disk, as df in a throwaway container reports it. Absent: that run fails.
  insideFreeKiB?: number;
  df: { type: string; size: string; reclaimable: string }[];
  // Every command asked, in order.
  calls: string[];
}

export function fakeMachine(fields: Partial<FakeMachine> = {}): FakeMachine {
  return {
    reachable: true,
    serverVersion: "29.7.2",
    compose: "5.3.1",
    memTotalBytes: 8 * 1024 ** 3,
    cpus: 10,
    qual: [],
    othersMemoryMiB: 512,
    volumes: [],
    imagesPresent: {},
    dpm: ["9.1.0", "9.2.0"],
    git: true,
    hostFreeBytes: 40 * 1024 ** 3,
    vmSizeBytes: 64 * GB,
    df: [
      { type: "Images", size: "13.84GB", reclaimable: "8.161GB (58%)" },
      { type: "Containers", size: "312.4MB", reclaimable: "203.2MB (65%)" },
      { type: "Local Volumes", size: "4.787GB", reclaimable: "2.068GB (43%)" },
      { type: "Build Cache", size: "10.15GB", reclaimable: "7.174GB" },
    ],
    calls: [],
    ...fields,
  };
}

export function fakeRunner(machine: FakeMachine): CommandRunner {
  return async (command, args) => {
    const line = [command, ...args].join(" ");
    machine.calls.push(line);
    if (command === "docker" && args[0] === "run") {
      if (machine.insideFreeKiB === undefined) throw new Error("Unable to find image locally");
      return `Filesystem 1024-blocks Used Available Capacity Mounted on\noverlay 62914560 1 ${machine.insideFreeKiB} 99% /\n`;
    }
    const containers = [
      ...machine.qual,
      ...(machine.noOthers
        ? []
        : [{ id: "0123456789ab", project: OTHER_PROJECT, name: OTHER_CONTAINER, running: true, memoryMiB: machine.othersMemoryMiB, sizeMB: 5 }]),
    ];
    if (command === "git") {
      if (!machine.git) throw new Error("git: command not found");
      return "git version 2.50.0";
    }
    if (command === "dpm") {
      if (machine.dpm === null) throw new Error("dpm: command not found");
      return JSON.stringify(machine.dpm.map((version) => ({ version, installed: true })));
    }
    if (command !== "docker") throw new Error(`${command}: command not found`);
    if (args[0] === "info") {
      if (!machine.reachable) return JSON.stringify({ ServerErrors: ["Cannot connect to the Docker daemon"], ServerVersion: "" });
      return JSON.stringify({
        ServerVersion: machine.serverVersion,
        MemTotal: machine.memTotalBytes,
        NCPU: machine.cpus,
        DockerRootDir: "/var/lib/docker",
        OperatingSystem: "Docker Desktop",
      });
    }
    if (!machine.reachable) throw new Error("Cannot connect to the Docker daemon");
    if (args[0] === "compose") return machine.compose;
    if (args[0] === "ps") {
      const sizes = args.includes("--size");
      return containers
        .map((container) =>
          [
            container.id,
            container.running ? "running" : "exited",
            container.project,
            container.name,
            ...(sizes ? [`${container.sizeMB ?? 1}MB (virtual 1GB)`] : []),
          ].join("\t"),
        )
        .join("\n");
    }
    if (args[0] === "stats")
      return containers
        .filter((container) => container.running)
        .map((container) => `${container.id}\t${container.memoryMiB}MiB / 8GiB`)
        .join("\n");
    if (args[0] === "system" && args.includes("-v"))
      return JSON.stringify([...machine.volumes, { name: OTHER_VOLUME, sizeMB: 900 }].map((volume) => ({ Name: volume.name, Size: `${volume.sizeMB}MB` })));
    if (args[0] === "system") return machine.df.map((row) => JSON.stringify({ Type: row.type, Size: row.size, Reclaimable: row.reclaimable })).join("\n");
    if (args[0] === "image" && args[1] === "inspect") {
      const reference = args.at(-1) ?? "";
      const bytes = machine.imagesPresent[reference];
      if (bytes === undefined) throw new Error(`Error response from daemon: No such image: ${reference}`);
      return String(bytes);
    }
    throw new Error(`unexpected command: ${line}`);
  };
}

export function fakeDisk(machine: FakeMachine): DiskDeps {
  return {
    run: fakeRunner(machine),
    platform: "darwin",
    home: "/Users/someone",
    statfs: async () => ({ bavail: machine.hostFreeBytes / 4096, bsize: 4096 }),
    fileSize: async () => machine.vmSizeBytes,
  };
}

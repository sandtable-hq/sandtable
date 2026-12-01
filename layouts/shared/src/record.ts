// The layout's own record of one rendered configuration, written next to it as
// `config/<hash>/layout.json`. Steps and `classify` read it from the rendered files, so they know which
// units a configuration holds without the model carrying it. It holds no secrets.

import { posix } from "node:path";
import type { RenderedLayout } from "@sandtable/model";
import type { HostMemory } from "./memory.ts";

export interface RecordedUnit {
  id: string;
  kind: string;
  databases: string[];
  // Published endpoints and the service that serves each.
  endpoints: { name: string; service: string; host: number; container: number }[];
}

export interface RecordedService {
  // Hash of everything that defines the service in the overlay, secrets left out. A service restarts
  // exactly when its fingerprint changes.
  fingerprint: string;
  // Published ports as the overlay writes them: 127.0.0.1:<host>:<container>.
  ports: string[];
}

export interface SharedRecord {
  recordVersion: 1;
  configHash: string;
  project: string;
  // The network's directory: generated files are written under it.
  dir: string;
  // The network's instance id, which every container is labeled with, when the engine gave it.
  instanceId?: string;
  units: RecordedUnit[];
  services: Record<string, RecordedService>;
  memory: { canton: HostMemory; splice: HostMemory };
  // What the included units said they need.
  estimateMiB: number;
  databaseConnections: number;
}

export function recordPath(configHash: string): string {
  return posix.join("config", configHash, "layout.json");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Reads the record from a rendering made by this layout. Null when there is none, for example in a
// rendering of another layout or a hand-made one.
export function recordOf(rendered: RenderedLayout): SharedRecord | null {
  const file = rendered.files.find((candidate) => candidate.path === recordPath(rendered.configHash));
  if (file === undefined) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(file.content);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.recordVersion !== 1 || parsed.configHash !== rendered.configHash) return null;
  if (!Array.isArray(parsed.units) || !isRecord(parsed.services) || typeof parsed.project !== "string" || typeof parsed.dir !== "string") return null;
  return parsed as unknown as SharedRecord;
}

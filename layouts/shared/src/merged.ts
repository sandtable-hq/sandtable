// Checks on the merged configuration, as `docker compose config` resolves the upstream files and the
// overlay together (PLAN.md section 6.3). It runs before every start, so a configuration that breaks
// a rule never reaches Docker.

import { join } from "node:path";
import { canonicalJson } from "@sandtable/model";
import type { SharedRecord } from "./record.ts";
import { INCLUDE_SLOT, SERVICES } from "./upstream.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function entries(value: unknown): [string, Record<string, unknown>][] {
  if (!isRecord(value)) return [];
  return Object.entries(value).map(([key, item]) => [key, isRecord(item) ? item : {}]);
}

function hasSandtableLabel(definition: Record<string, unknown>): boolean {
  return isRecord(definition.labels) && Object.keys(definition.labels).some((label) => label.startsWith("sandtable."));
}

// Network and volume definitions, which must never change for a live network: Compose recreates a
// network or volume whose definition changed, labels included, and recreating a volume deletes its
// data.
export function frozenSections(merged: unknown): string {
  const config = isRecord(merged) ? merged : {};
  return canonicalJson({ networks: config.networks ?? null, volumes: config.volumes ?? null });
}

// Every rule the merged configuration breaks. `applied` is the merged configuration the hosts last
// started with, or null for a network that never started.
export function checkMerged(record: SharedRecord, merged: unknown, applied: unknown): string[] {
  const problems: string[] = [];
  if (!isRecord(merged)) return ["the merged configuration is not an object"];
  const project = record.project;
  if (merged.name !== project) problems.push(`the project is named ${String(merged.name)}, expected ${project}`);

  const services = new Map(entries(merged.services));
  for (const name of SERVICES) if (!services.has(name)) problems.push(`the service ${name} is missing`);
  for (const [name, service] of services) {
    if (!(SERVICES as readonly string[]).includes(name)) {
      problems.push(`the service ${name} would start, but the shared layout runs only upstream's sv role`);
      continue;
    }
    if (service.container_name !== `${project}-${name}`)
      problems.push(`${name}: the container name is ${String(service.container_name)}, expected ${project}-${name}`);
    if (service.restart !== "no") problems.push(`${name}: the restart policy is ${String(service.restart ?? "upstream's default")}, expected no`);

    const expected = record.services[name]?.ports ?? [];
    const published: string[] = [];
    for (const port of Array.isArray(service.ports) ? service.ports.filter(isRecord) : []) {
      const entry = `${String(port.host_ip)}:${String(port.published)}:${String(port.target)}`;
      if (port.host_ip !== "127.0.0.1")
        problems.push(`${name}: port ${String(port.published)} is published on ${String(port.host_ip ?? "every interface")}, not on 127.0.0.1`);
      if (!expected.includes(entry)) problems.push(`${name}: ${entry} is published but was not rendered`);
      published.push(entry);
    }
    for (const entry of expected) if (!published.includes(entry)) problems.push(`${name}: ${entry} was rendered but is not published`);

    if (name === "canton" || name === "splice") {
      const source = join(record.dir, "config", record.configHash, name);
      const mounts = Array.isArray(service.volumes) ? service.volumes.filter(isRecord) : [];
      const slot = mounts.filter((mount) => mount.target === INCLUDE_SLOT);
      if (slot.length !== 1 || slot[0]?.source !== source || slot[0]?.read_only !== true)
        problems.push(`${name}: ${INCLUDE_SLOT} must be the generated configuration ${source}, read-only`);
      const environment = isRecord(service.environment) ? service.environment : {};
      for (const [variable, value] of [
        ["SV_PROFILE", "on"],
        ["APP_PROVIDER_PROFILE", "off"],
        ["APP_USER_PROFILE", "off"],
      ] as const) {
        if (environment[variable] !== value) problems.push(`${name}: ${variable} is ${String(environment[variable])}, expected ${value}`);
      }
    }
  }

  // Postgres must accept the connections the units need.
  const command = services.get("postgres")?.command;
  const limit = Array.isArray(command) ? command.map(String).find((part) => part.startsWith("max_connections=")) : undefined;
  if (limit !== undefined && Number(limit.split("=")[1]) < record.databaseConnections)
    problems.push(`Postgres accepts ${limit.split("=")[1]} connections and the units need about ${record.databaseConnections}`);

  for (const [key, network] of entries(merged.networks)) {
    const name = String(network.name);
    if (network.external === true) problems.push(`the network ${key} is external, and the shared layout uses only its own`);
    if (name !== project && !name.startsWith(`${project}_`)) problems.push(`the network ${name} is not scoped to ${project}`);
    if (hasSandtableLabel(network)) problems.push(`the network ${name} carries a Sandtable label. Labels go on services only`);
  }
  for (const [, volume] of entries(merged.volumes)) {
    const name = String(volume.name);
    if (!name.startsWith(`${project}_`)) problems.push(`the volume ${name} is not scoped to ${project}`);
    if (hasSandtableLabel(volume)) problems.push(`the volume ${name} carries a Sandtable label. Labels go on services only`);
  }
  if (applied !== null && frozenSections(applied) !== frozenSections(merged))
    problems.push("the definition of a network or volume would change. Compose would recreate it, and recreating a volume deletes its data");
  return problems;
}

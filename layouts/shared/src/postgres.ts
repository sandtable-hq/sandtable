// Databases inside the running Postgres. New nodes' databases are created there with psql, so
// Postgres itself never restarts when nodes come and go (spike, F14). Upstream's own databases are
// created by upstream's entrypoint when Postgres first starts, and are never touched here.

import type { ContainerRun, RuntimeDriver } from "@sandtable/model";
import { DB_USER, UPSTREAM_DATABASES } from "./upstream.ts";

const DATABASE_NAME = /^[a-z][a-z0-9-]{0,62}$/;

// The running Postgres container of a project, found by its service label rather than by name: a
// Compose client killed while recreating a container can leave one under a temporary name (spike,
// F15).
export async function postgresContainer(driver: RuntimeDriver, project: string): Promise<ContainerRun | null> {
  const runs = await driver.snapshot(project);
  return runs.find((run) => run.service === "postgres" && run.state === "running") ?? null;
}

export function quoteDatabase(name: string): string {
  if (!DATABASE_NAME.test(name)) throw new Error(`"${name}" is not a database name Sandtable creates`);
  return `"${name}"`;
}

async function psql(driver: RuntimeDriver, container: ContainerRun, sql: string): Promise<string> {
  const result = await driver.exec(container.id, ["psql", "-v", "ON_ERROR_STOP=1", "-U", DB_USER, "-d", "postgres", "-tAc", sql]);
  if (result.code !== 0) throw new Error(`psql in ${container.name} failed with code ${result.code}: ${result.stderr.trim() || result.stdout.trim()}`);
  return result.stdout;
}

export async function listDatabases(driver: RuntimeDriver, container: ContainerRun): Promise<Set<string>> {
  const out = await psql(driver, container, "SELECT datname FROM pg_database");
  return new Set(
    out
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  );
}

export async function createDatabase(driver: RuntimeDriver, container: ContainerRun, name: string): Promise<void> {
  await psql(driver, container, `CREATE DATABASE ${quoteDatabase(name)}`);
}

// Drops a database, closing any connection to it. Refuses upstream's own databases.
export async function dropDatabase(driver: RuntimeDriver, container: ContainerRun, name: string): Promise<void> {
  if (UPSTREAM_DATABASES.includes(name)) throw new Error(`refusing to drop ${name}, which upstream's own nodes use`);
  await psql(driver, container, `DROP DATABASE IF EXISTS ${quoteDatabase(name)} WITH (FORCE)`);
}

#!/usr/bin/env node
// sandtable-mcp: Sandtable as an MCP server over stdio, for a coding agent.
//
//   SANDTABLE_AGENT_TOKEN=<token> node apps/mcp/src/main.ts --root <project> [--network <name>] [--spec <file>]
//
// The token is the agent's own, from the Agents screen or `sandtable agents add`. It is read from
// the environment, never from the arguments, which other programs can see. The server finds the
// project's daemon on every call, through .sandtable/<network>/daemon.json, and offers the tools
// the agent's access allows. MCP clients start it themselves: see the Agents screen for the setup.

import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { buildTable, discoverCliCommands } from "@sandtable/cli";
import { install, versionOf } from "@sandtable/install";
import { AGENT_TOKEN_ENV, NETWORK_NAME } from "@sandtable/model";
import { agentClient } from "./daemon.ts";
import { docsTools, loadDocs } from "./docs.ts";
import { createSandtableServer } from "./server.ts";
import { serveStdio } from "./stdio.ts";
import { buildTools } from "./tools.ts";

const log = (message: string): void => {
  process.stderr.write(`sandtable-mcp: ${message}\n`);
};

let values: { root?: string | undefined; network?: string | undefined; spec?: string | undefined };
try {
  ({ values } = parseArgs({ options: { root: { type: "string" }, network: { type: "string" }, spec: { type: "string" } } }));
} catch (error) {
  log(error instanceof Error ? error.message : String(error));
  process.exit(2);
}

const token = process.env[AGENT_TOKEN_ENV] ?? "";
if (token === "") {
  log(
    `${AGENT_TOKEN_ENV} is not set. Add the agent on Sandtable's Agents screen, or with \`sandtable agents add <name>\`, and pass its token in ${AGENT_TOKEN_ENV}.`,
  );
  process.exit(2);
}
if (values.network !== undefined && !NETWORK_NAME.test(values.network)) {
  log(`--network must be a network name, not ${values.network}`);
  process.exit(2);
}

const spec = values.spec === undefined ? undefined : resolve(values.spec);
const root = spec !== undefined ? dirname(spec) : resolve(values.root ?? process.cwd());
// The features of the repository or the installed package this server runs from (packages/install).
const features = await discoverCliCommands(install.features, install.moduleExtension);
// The same checks the CLI makes, so a clash is found here too.
buildTable(features);
// The documentation of this same tree, read the first time an agent asks.
const tools = buildTools(
  features,
  docsTools(() => loadDocs(install.docsPages)),
);
const version = await versionOf(install);
const server = createSandtableServer({ client: agentClient({ root, network: values.network, spec }, token), tools, version });

await serveStdio(server, process.stdin, process.stdout, log);

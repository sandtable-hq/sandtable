// The MCP tool reference: every tool Sandtable's MCP server offers, from the list the server
// builds itself (apps/mcp): its core tools, then one tool for each feature CLI command whose route an
// agent may call.

import { join } from "node:path";
import { discoverCliCommands } from "@sandtable/cli";
import { CORE_TOOLS, buildTools, docsTools, toolNameOf, type Tool } from "@sandtable/mcp";
import { routeAccess } from "@sandtable/model";
import { commandAnchor } from "./cli-reference.ts";
import type { Generator, GeneratorContext } from "./generators.ts";
import { code, page, sentence, table, text } from "./write.ts";

export const MCP_REFERENCE_PATH = "docs/site/agents/tools.md";

interface Schema {
  type?: string;
  enum?: unknown[];
  const?: unknown;
  items?: Schema;
  oneOf?: Schema[];
  properties?: Record<string, Schema>;
  required?: string[];
  description?: string;
}

const ACCESS_LABEL: Readonly<Record<string, string>> = { read: "any agent", change: "agents with operate access" };

/** What a value of the schema is, in words. */
export function kindOf(schema: Schema): string {
  if (schema.enum !== undefined) return `one of ${schema.enum.map((value) => code(String(value))).join(", ")}`;
  switch (schema.type) {
    case "string":
      return "text";
    case "boolean":
      return "true or false";
    case "integer":
    case "number":
      return "a number";
    case "array":
      if (schema.items?.oneOf !== undefined) return "a list of changes";
      if (schema.items?.type === "string") return "a list of text";
      return "a list";
    default:
      return "any JSON value";
  }
}

function argumentTable(schema: Schema): string {
  const properties = Object.entries(schema.properties ?? {});
  if (properties.length === 0) return "Takes no arguments.";
  const required = new Set(schema.required ?? []);
  return table(
    ["Argument", "Required", "Type", "Description"],
    properties.map(([name, property]) => [code(name), required.has(name) ? "yes" : "no", kindOf(property), text(sentence(property.description ?? ""))]),
  );
}

// The changes `change_network` takes, one row per op, from the tool's own schema.
function changesTable(schema: Schema): string | null {
  const variants = schema.properties?.["changes"]?.items?.oneOf;
  if (variants === undefined) return null;
  return table(
    ["op", "Fields"],
    variants.map((variant) => [
      code(String(variant.properties?.["op"]?.const ?? "")),
      Object.keys(variant.properties ?? {})
        .filter((field) => field !== "op")
        .map((field) => `${code(field)}${(variant.required ?? []).includes(field) ? "" : " (optional)"}`)
        .join(", "),
    ]),
  );
}

function toolSection(tool: Tool, command: string | null): string {
  const { name, description, inputSchema } = tool.description;
  const schema = inputSchema as Schema;
  // A feature tool's description ends by naming its command, which the section links instead.
  const summary = command === null ? description : description.replace(/ The same as the command `[^`]+`\.$/, "");
  const same = command === null ? "" : ` The same as [${code(`sandtable ${command}`)}](../cli/reference.md#${commandAnchor(command)}).`;
  const changes = changesTable(schema);
  return page([
    `### ${code(name)}`,
    `${text(sentence(summary))}${same}`,
    `Who may call it: ${ACCESS_LABEL[tool.access] ?? tool.access}.${effectOf(tool)}`,
    argumentTable(schema),
    changes === null ? null : `Each change is an object whose ${code("op")} says what it does:`,
    changes,
  ]).trimEnd();
}

// What a tool that changes things does to what exists, from its destructiveHint.
function effectOf(tool: Tool): string {
  const destructive = (tool.description.annotations as { destructiveHint?: boolean } | undefined)?.destructiveHint;
  if (tool.access === "read" || destructive === undefined) return "";
  return destructive ? " It can remove or end something that exists." : " It only adds.";
}

export async function mcpReferencePage(ctx: GeneratorContext): Promise<string> {
  const features = await discoverCliCommands(join(ctx.root, "features"));
  const tools = new Map(buildTools(features).map((tool) => [tool.description.name, tool]));
  const sections = features.flatMap(({ feature, commands }) => {
    const own = commands
      .filter((command) => routeAccess(command.route) !== "session")
      .map((command) => ({ command: command.name, tool: tools.get(toolNameOf(feature, command.name)) }))
      .filter((item): item is { command: string; tool: Tool } => item.tool !== undefined);
    if (own.length === 0) return [];
    return [
      `## ${feature.charAt(0).toUpperCase()}${feature.slice(1)} tools`,
      `One for each command of the ${feature} feature. Each answers with the daemon's JSON.`,
      ...own.map((item) => toolSection(item.tool, item.command)),
    ];
  });
  return page([
    "# MCP tools",
    `Every tool Sandtable's MCP server offers, with its arguments. This page is generated from the list the server builds: its core tools in ${code("apps/mcp/src/tools.ts")}, and one tool for each CLI command a feature declares. An agent with read access is offered only the tools any agent may call. [Connect an agent (MCP)](mcp.md) explains how to connect one.`,
    "## Core tools",
    `These come with the MCP server. The ones that change the network answer with a plan. ${code("approve_plan")} states what steps interrupt or lose, and approves only when called again with the code it gave.`,
    ...CORE_TOOLS.map((tool) => toolSection(tool, null)),
    "## Documentation tools",
    `These read Sandtable's documentation, the pages of the version the server runs from, so an agent can look up how a file is written or how a workflow goes. They ask no daemon, so they answer before a network exists.`,
    // Only the descriptions are needed: nothing is read.
    ...docsTools(() => Promise.reject(new Error("not read here"))).map((tool) => toolSection(tool, null)),
    ...sections,
  ]);
}

export const mcpReference: Generator = {
  name: "mcp-reference",
  async generate(ctx) {
    return [{ path: MCP_REFERENCE_PATH, content: await mcpReferencePage(ctx) }];
  },
};

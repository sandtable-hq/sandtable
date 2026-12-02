// The command reference: every `sandtable` command from the CLI's own table, which is the core's
// commands (CORE_COMMANDS in apps/cli) and each feature's `cliCommands`.

import { join } from "node:path";
import { LOCAL_COMMANDS, buildTable, discoverCliCommands, helpText, type CommandTable, type LocalCommand } from "@sandtable/cli";
import type { CliArgument, CliCommand } from "@sandtable/model";
import type { Generator, GeneratorContext } from "./generators.ts";
import { code, fence, page, sentence, table, text } from "./write.ts";

export const CLI_REFERENCE_PATH = "docs/site/cli/reference.md";

/** The table the CLI builds, from the features in the repository. */
export async function commandTable(root: string): Promise<CommandTable> {
  return buildTable(await discoverCliCommands(join(root, "features")));
}

/** How the command is typed: required arguments in angle brackets, optional ones in square brackets. As `sandtable help` writes it. */
export function usage(command: CliCommand | LocalCommand): string {
  const args = command.arguments.map((argument: Partial<CliArgument> & { name: string; required: boolean }) => {
    if (argument.kind === "boolean") return argument.required ? `--${argument.name}` : `[--${argument.name}]`;
    const name = argument.variadic === true ? `${argument.name}...` : argument.name;
    return argument.required ? `<${name}>` : `[${name}]`;
  });
  return ["sandtable", command.name, ...args].join(" ");
}

/** The anchor of a command's heading on the reference page. */
export function commandAnchor(name: string): string {
  return `sandtable-${name.trim().replace(/\s+/g, "-")}`;
}

function readAs(argument: CliArgument): string {
  const kind = ((): string => {
    switch (argument.kind) {
      case "string":
        return "text";
      case "boolean":
        return `a flag: ${code(`--${argument.name}`)} alone is true`;
      case "list":
        return "a comma-separated list";
      case "integer":
        return "a whole number";
      case "json":
        return "JSON";
      case "file":
        return "a file path, made absolute against the current directory";
      default:
        return argument.in === "body" ? "JSON when it parses as JSON, otherwise text" : "text";
    }
  })();
  return argument.variadic === true ? `every remaining word, each read as ${kind}` : kind;
}

const SENT_IN: Readonly<Record<CliArgument["in"], string>> = { path: "path", query: "query string", body: "body" };

function featureTitle(feature: string): string {
  return `${feature.charAt(0).toUpperCase()}${feature.slice(1)} commands`;
}

// A core command has its own runner, which reads its words as text and builds the request itself.
// A feature's command is run by calling its route, so each argument is read by its kind and sent
// where it says.
function argumentTable(command: CliCommand, core: boolean): string {
  if (core)
    return table(
      ["Argument", "Required", "Description"],
      command.arguments.map((argument) => [
        code(argument.variadic === true ? `${argument.name}...` : argument.name),
        argument.required ? "yes" : "no",
        text(sentence(argument.description)),
      ]),
    );
  return table(
    ["Argument", "Required", "Read as", "Sent in", "Description"],
    command.arguments.map((argument) => [
      code(argument.name),
      argument.required ? "yes" : "no",
      readAs(argument),
      SENT_IN[argument.in],
      text(sentence(argument.description)),
    ]),
  );
}

function commandSection(command: CliCommand, core: boolean): string {
  const route = `${command.route.method} ${command.route.path}`;
  const args =
    command.arguments.length === 0 ? `Takes no arguments. Calls ${code(route)}.` : [`Calls ${code(route)}.`, "", argumentTable(command, core)].join("\n");
  return page([`### ${code(`sandtable ${command.name}`)}`, text(sentence(command.summary)), fence("sh", usage(command)), args]).trimEnd();
}

// A command the CLI runs itself: its arguments are words, in order, and its flags its own.
function localSection(command: LocalCommand): string {
  const args =
    command.arguments.length === 0
      ? "Takes no arguments."
      : table(
          ["Argument", "Required", "Description"],
          command.arguments.map((argument) => [code(argument.name), argument.required ? "yes" : "no", text(sentence(argument.description))]),
        );
  const flags =
    command.flags === undefined || command.flags.length === 0
      ? null
      : table(
          ["Flag", "Description"],
          command.flags.map((flag) => [code(flag.value === undefined ? `--${flag.name}` : `--${flag.name} <${flag.value}>`), text(sentence(flag.description))]),
        );
  return page([`### ${code(`sandtable ${command.name}`)}`, text(sentence(command.summary)), fence("sh", usage(command)), args, flags]).trimEnd();
}

export async function cliReferencePage(ctx: GeneratorContext): Promise<string> {
  const commands = await commandTable(ctx.root);
  const core = commands.commands.filter((item) => item.feature === null);
  const features = [...new Set(commands.commands.map((item) => item.feature).filter((feature): feature is string => feature !== null))];
  return page([
    "# Command reference",
    `Every command of ${code("sandtable")}, with its arguments. This page is generated from the command table the CLI builds: the core's commands in ${code("apps/cli/src/commands.ts")} and the ${code("cliCommands")} that each feature declares in ${code("features/<name>/shared")}. [Using the CLI](guide.md) explains how to give arguments, the flags every command takes, and the exit codes.`,
    "## Starting Sandtable",
    `These commands run without a daemon to call first. ${code("start")} starts one for the project's folder and stays in the foreground; ${code("check")} needs none. They read the folder they are given, not ${code("--root")}. See [Start a network](../start/first-network.md).`,
    ...LOCAL_COMMANDS.map(localSection),
    "## Core commands",
    `These commands come with the CLI. ${code("up")}, ${code("down")}, ${code("approve")}, and ${code("plan")} print what a plan interrupts or loses before anything is approved.`,
    ...core.map((item) => commandSection(item.command, true)),
    ...features.flatMap((feature) => [
      `## ${featureTitle(feature)}`,
      `From the ${feature} feature, in ${code(`features/${feature}/shared`)}. Each prints the daemon's answer as JSON.`,
      ...commands.commands.filter((item) => item.feature === feature).map((item) => commandSection(item.command, false)),
    ]),
    "## What `sandtable help` prints",
    fence("text", helpText(commands)),
  ]);
}

export const cliReference: Generator = {
  name: "cli-reference",
  async generate(ctx) {
    return [{ path: CLI_REFERENCE_PATH, content: await cliReferencePage(ctx) }];
  },
};

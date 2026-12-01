// The command line of `node tools/stack-bump/src/main.ts`. See README.md.

import { resolve } from "node:path";
import { parseArgs } from "node:util";

export const USAGE = `usage: node tools/stack-bump/src/main.ts --from <stack-id> --to-tag <tag> [options]

  --from <stack-id>        the previous stack: stacks/<stack-id>.json
  --to-tag <tag>           the upstream tag to pin
  --id <stack-id>          the new stack's id. Default: the previous id with the new Splice version
  --splice <version>       Default: the tag, when the previous stack's tag was its Splice version
  --canton <version>       Default: the previous stack's, marked in the report as carried over
  --daml-sdk <version>     Default: the previous stack's, marked in the report as carried over
  --min-compose <version>  Default: the previous stack's, marked in the report as carried over
  --upstream-path <dir>    the folder in the repository. Default: the previous stack's
  --root <dir>             the repository. Default: the one this tool is in
  --dry-run                print the report and write nothing
  --help                   print this

Set GITHUB_TOKEN to raise GitHub's API rate limit. Exit codes: 0 done, 1 failed and wrote nothing,
2 bad command line.`;

export interface CommandLine {
  help: boolean;
  root: string;
  from: string;
  tag: string;
  id: string | undefined;
  splice: string | undefined;
  canton: string | undefined;
  damlSdk: string | undefined;
  minCompose: string | undefined;
  upstreamPath: string | undefined;
  dryRun: boolean;
}

export class UsageError extends Error {
  override name = "UsageError";
}

export function parseCommandLine(argv: readonly string[], defaultRoot: string): CommandLine {
  let values: Record<string, string | boolean | undefined>;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: {
        from: { type: "string" },
        "to-tag": { type: "string" },
        id: { type: "string" },
        splice: { type: "string" },
        canton: { type: "string" },
        "daml-sdk": { type: "string" },
        "min-compose": { type: "string" },
        "upstream-path": { type: "string" },
        root: { type: "string" },
        "dry-run": { type: "boolean", default: false },
        help: { type: "boolean", default: false },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  const text = (name: string): string | undefined => {
    const value = values[name];
    if (typeof value !== "string") return undefined;
    if (value.trim() === "") throw new UsageError(`--${name} is empty`);
    return value;
  };
  const help = values["help"] === true;
  const from = text("from");
  const tag = text("to-tag");
  if (!help && from === undefined) throw new UsageError("--from is required");
  if (!help && tag === undefined) throw new UsageError("--to-tag is required");
  const upstreamPath = text("upstream-path");
  if (upstreamPath !== undefined && (upstreamPath.startsWith("/") || upstreamPath.endsWith("/") || upstreamPath.split("/").includes(".."))) {
    throw new UsageError("--upstream-path is a folder relative to the repository's root, with no leading or trailing slash");
  }
  return {
    help,
    root: resolve(text("root") ?? defaultRoot),
    from: from ?? "",
    tag: tag ?? "",
    id: text("id"),
    splice: text("splice"),
    canton: text("canton"),
    damlSdk: text("daml-sdk"),
    minCompose: text("min-compose"),
    upstreamPath,
    dryRun: values["dry-run"] === true,
  };
}

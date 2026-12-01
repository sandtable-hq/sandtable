// What the published package is called and what its package.json says. The name is kept here and
// nowhere else in the code, so a scoped name, such as an organisation's, is a change of one line.

export const PACKAGE_NAME = "sandtable";

// The commands the package installs, and the compiled entry each one runs.
export const PACKAGE_BINS: Readonly<Record<string, string>> = {
  sandtable: "apps/cli/src/main.js",
  "sandtable-mcp": "apps/mcp/src/main.js",
};

// The top-level folders the package holds, besides package.json and README.md.
export const PACKAGE_FOLDERS = ["apps", "examples", "features", "layouts", "packages", "presets", "stacks", "units"] as const;

export interface PackageManifestInput {
  name: string;
  version: string;
  // The runtime packages the compiled code imports, with the range the repository's workspaces give.
  dependencies: Readonly<Record<string, string>>;
  // From the repository's package.json.
  engines: Readonly<Record<string, string>>;
}

export function packageManifest(input: PackageManifestInput): Record<string, unknown> {
  return {
    name: input.name,
    version: input.version,
    description:
      "A local development environment for Canton Network applications: describe a network in one file, run it on real Splice and Canton images, open examples, and inspect it from a UI, a CLI, or a coding agent.",
    keywords: ["canton", "splice", "daml", "local-development"],
    type: "module",
    engines: { ...input.engines },
    bin: { ...PACKAGE_BINS },
    files: [...PACKAGE_FOLDERS],
    dependencies: Object.fromEntries(Object.entries(input.dependencies).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
  };
}

// The README npm shows for the package.
export function packageReadme(name: string): string {
  return `# Sandtable

A local development environment for Canton Network applications. Describe a network in one file, run it on real Splice and Canton images in Docker, open examples that others wrote, and inspect topology, ledgers, and permissions from a web UI, the command line, or a coding agent over MCP.

## Requirements

- Node 22.18 or newer.
- Docker with Compose 2.26 or newer, with about 5 GB of memory for a super validator and one validator.

## Start

\`\`\`sh
npx ${name} open hello                         # the hello example: a network of two validators, a Daml model, and an app
npx ${name} open https://github.com/<org>/<example>   # an example from its repository
npx ${name} new my-example                     # an example of your own, from the template
npx ${name} help                               # every command
\`\`\`

\`open\` shows what an example brings and asks before anything runs. Then it starts Sandtable, brings the network up, and prints the address of Sandtable's UI and of each app.

Installed in a project with \`npm install ${name}\`, the commands are \`sandtable\` and \`sandtable-mcp\`, the MCP server for coding agents.

## What is in the package

The CLI, the daemon, and the MCP server compiled to JavaScript, every feature's server code, the built web UI, the stack manifests (\`stacks/\`), ready-made specs (\`presets/\`), the example template (\`examples/template\`), and the hello example (\`examples/hello\`). Nothing in the package is written to: \`open hello\` copies the example into your Sandtable home, \`~/Sandtable\` or \`SANDTABLE_HOME\`, and \`new\` into the folder you name.
`;
}

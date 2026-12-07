// What the published package is called and what its package.json says. The name is kept here and
// nowhere else in the code, so changing it is a change of one line.
//
// It is scoped because `sandtable` on npm is an unrelated project that also installs a `sandtable`
// command (the maintainer's choice of 2026-12-02), under the sandtable-hq organization that also
// owns the repository (2026-12-03). The commands keep their names (PACKAGE_BINS), and
// `npx @sandtable-hq/sandtable` runs `sandtable`, the command named as the package is without its scope.

export const PACKAGE_NAME = "@sandtable-hq/sandtable";

// The repository on GitHub, for the package's repository and issue links.
export const REPOSITORY = "sandtable-hq/sandtable";

// The documentation site, which .github/workflows/docs.yml deploys to GitHub Pages from each release
// tag: the package's homepage. Its pages are hash routes, such as #/start/first-network.
export const DOCS_URL = "https://sandtable-hq.github.io/sandtable/";

// The file `npm pack` writes for a package: its name without the "@", with "-" for the "/", then
// the version. "@sandtable-hq/sandtable" 0.1.0 is sandtable-hq-sandtable-0.1.0.tgz.
export function tarballName(name: string, version: string): string {
  return `${name.replace(/^@/, "").replace("/", "-")}-${version}.tgz`;
}

// The commands the package installs, and the compiled entry each one runs.
export const PACKAGE_BINS: Readonly<Record<string, string>> = {
  sandtable: "apps/cli/src/main.js",
  "sandtable-mcp": "apps/mcp/src/main.js",
};

// The top-level folders the package holds, besides package.json, README.md, and the legal files.
export const PACKAGE_FOLDERS = ["apps", "docs", "features", "layouts", "packages", "presets", "samples", "stacks", "units"] as const;

// The repository's license, and the notice Apache 2.0 asks anyone who redistributes Sandtable to
// keep. The package carries both, copied from the repository's root.
export const PACKAGE_LEGAL_FILES = ["LICENSE", "NOTICE"] as const;
export const PACKAGE_LICENSE = "Apache-2.0";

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
      "A local development environment for Canton Network applications: describe a network in one file, run it on real Splice and Canton images, connect your apps to it, and inspect it from a UI, a CLI, or a coding agent.",
    keywords: ["canton", "splice", "daml", "local-development"],
    license: PACKAGE_LICENSE,
    homepage: DOCS_URL,
    repository: { type: "git", url: `git+https://github.com/${REPOSITORY}.git` },
    bugs: { url: `https://github.com/${REPOSITORY}/issues` },
    type: "module",
    engines: { ...input.engines },
    bin: { ...PACKAGE_BINS },
    files: [...PACKAGE_FOLDERS, ...PACKAGE_LEGAL_FILES],
    // A scoped package is published as private unless it says otherwise.
    publishConfig: { access: "public" },
    dependencies: Object.fromEntries(Object.entries(input.dependencies).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
  };
}

// The README npm shows for the package.
export function packageReadme(name: string): string {
  return `# Sandtable

A local development environment for Canton Network applications. Describe a network in one file, run it on real Splice and Canton images in Docker, connect your own apps to it, and inspect topology, ledgers, and permissions from a web UI, the command line, or a coding agent over MCP.

Sandtable is not made or endorsed by Digital Asset or the Canton Foundation.

## Requirements

- Node 22.18 or newer.
- Docker with Compose 2.26 or newer, with about 5 GB of memory for a super validator and one validator.

## Install

\`\`\`sh
npm install -g ${name}
sandtable help
sandtable docs           # opens the documentation that comes with this version
\`\`\`

It installs two commands: \`sandtable\`, and \`sandtable-mcp\`, the MCP server for coding agents. The npm package named \`sandtable\` is another project.

## Start

A network is a folder with a \`sandtable.json\`: its validators, and the parties, users, and DARs to create on them, or the app specs it is composed of. Copy the hello sample, or a preset, out of the package to start from:

\`\`\`sh
cp -R "$(npm root -g)/${name}/samples/hello" hello
sandtable check hello    # checks the spec and its DAR, and starts nothing
sandtable start hello    # starts Sandtable, plans bringing the network up, and asks before it runs
\`\`\`

\`start\` prints the address of Sandtable's web UI. Ctrl-C stops Sandtable; the network's containers keep running until \`sandtable down\`.

## Documentation

Read it at ${DOCS_URL}, starting with [Your first network](${DOCS_URL}#/start/first-network), or run \`sandtable docs\` to open the documentation of the version you installed, with no network connection needed.

## What is in the package

The CLI, the daemon, and the MCP server compiled to JavaScript, every feature's server code, the built web UI, the documentation that \`sandtable docs\` opens, the stack manifests (\`stacks/\`), ready-made specs (\`presets/\`), and the hello sample (\`samples/hello\`). Nothing in the package is written to: copy a sample into a folder of your own before you start it.

## License

Apache License 2.0. See \`LICENSE\` and \`NOTICE\` in this package, and the source at https://github.com/${REPOSITORY}.
`;
}

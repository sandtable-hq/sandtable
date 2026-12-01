// The boundary rules. To add one, append to IMPORT_RULES or CONTENT_RULES. Each rule has an id that
// appears in every violation it reports, a sentence that states it, and a function that returns a
// message for each violation and nothing for code that follows it. Add a passing and a failing case to
// boundaries.test.ts for every new rule.

import type { Token } from "./tokens.ts";

// One import or re-export found in a source file.
export interface ImportEdge {
  // Importing file, repository-relative.
  from: string;
  // The specifier as written.
  specifier: string;
  line: number;
  // Repository-relative path the specifier points to: a relative import, or a subpath of a workspace
  // package. A package directory itself ends in "/". Undefined for Node built-ins, external packages,
  // and paths outside the repository.
  to: string | undefined;
  // True for a Node built-in module, with or without the "node:" prefix.
  builtin: boolean;
  // Package name for a bare specifier that is not a workspace of this repository.
  external: string | undefined;
}

export interface ImportRule {
  id: string;
  rule: string;
  check(edge: ImportEdge): string | undefined;
}

export interface SourceFile {
  path: string;
  text: string;
  // Present for TypeScript and JavaScript files.
  tokens: readonly Token[] | undefined;
}

export interface Finding {
  line: number;
  message: string;
}

export interface ContentRule {
  id: string;
  rule: string;
  appliesTo(path: string): boolean;
  check(file: SourceFile): Finding[];
}

// features/<name>/<area>/... -> { name, area }. A file directly in features/<name>/, or the directory
// itself ("features/<name>/"), has no area.
export function featureOf(path: string): { name: string; area: string | undefined } | undefined {
  const match = /^features\/([^/]+)\/(?:([^/]+)\/)?/.exec(path);
  return match?.[1] ? { name: match[1], area: match[2] } : undefined;
}

// units/<kind>/... -> kind.
export function unitOf(path: string): string | undefined {
  return /^units\/([^/]+)\//.exec(path)?.[1];
}

// Unit tests, Playwright specs, and qualification suites.
export function isTestFile(path: string): boolean {
  return /\.(?:test|spec|qual)\.[cm]?[jt]sx?$/.test(path);
}

// Where test code lives: test files, anything under e2e/, the testkit itself, and folders named
// test, tests, or testing that hold shared test helpers.
export function isTestCode(path: string): boolean {
  return isTestFile(path) || path.startsWith("e2e/") || path.startsWith("packages/testkit/") || /(?:^|\/)(?:test|tests|testing)\//.test(path);
}

function under(path: string | undefined, prefixes: readonly string[]): string | undefined {
  return path === undefined ? undefined : prefixes.find((prefix) => path.startsWith(prefix));
}

// Which areas of its own feature each entry point may import.
const FEATURE_AREA_IMPORTS: Readonly<Record<string, readonly string[]>> = {
  web: ["web", "shared"],
  server: ["server", "shared"],
  shared: ["shared"],
};

// Modules a feature's shared/ may not import, beyond Node built-ins.
const NODE_ONLY_PACKAGES = ["@grpc/grpc-js", "@grpc/proto-loader", "electron"];
const BROWSER_ONLY_PACKAGES = ["react", "react-dom", "vite", "@vitejs/plugin-react"];
const PLATFORM_DIRECTORIES = [
  "apps/", // every app is bound to a platform: daemon and CLI to Node, web to the browser, desktop to Electron
  "packages/ui/", // browser components
  "packages/runtime/", // runs docker compose
  "packages/store/", // reads and writes the state file
];

// What a unit kind may not import: layouts turn units into Compose projects, and packages/runtime runs Compose.
const COMPOSE_DIRECTORIES = ["layouts/", "packages/runtime/"];

export const IMPORT_RULES: readonly ImportRule[] = [
  {
    id: "feature-isolation",
    rule: "A feature never imports another feature.",
    check(edge) {
      const from = featureOf(edge.from);
      const to = edge.to === undefined ? undefined : featureOf(edge.to);
      if (from && to && from.name !== to.name) return `features/${from.name} imports features/${to.name} ("${edge.specifier}")`;
      return undefined;
    },
  },
  {
    id: "feature-entry-points",
    rule: "Inside a feature, web/ imports only web/ and shared/, server/ only server/ and shared/, and shared/ only shared/.",
    check(edge) {
      const from = featureOf(edge.from);
      const to = edge.to === undefined ? undefined : featureOf(edge.to);
      if (!from?.area || !to || from.name !== to.name) return undefined;
      const allowed = FEATURE_AREA_IMPORTS[from.area];
      if (!allowed || (to.area !== undefined && allowed.includes(to.area))) return undefined;
      const target = to.area === undefined ? `the root of features/${to.name}` : `${to.area}/`;
      return `${from.area}/ imports ${target} ("${edge.specifier}"). ${from.area}/ may import only ${allowed.map((area) => `${area}/`).join(" and ")}`;
    },
  },
  {
    id: "feature-shared-platform",
    rule: "A feature's shared/ imports no Node built-ins and no Node-only or browser-only module. Test files are exempt.",
    check(edge) {
      if (featureOf(edge.from)?.area !== "shared" || isTestFile(edge.from)) return undefined;
      if (edge.builtin) return `shared/ imports the Node built-in "${edge.specifier}"`;
      if (edge.external && NODE_ONLY_PACKAGES.includes(edge.external)) return `shared/ imports the Node-only package "${edge.external}"`;
      if (edge.external && BROWSER_ONLY_PACKAGES.includes(edge.external)) return `shared/ imports the browser-only package "${edge.external}"`;
      const directory = under(edge.to, PLATFORM_DIRECTORIES);
      if (directory) return `shared/ imports ${directory}, which is bound to a platform ("${edge.specifier}")`;
      return undefined;
    },
  },
  {
    id: "testkit-only-in-tests",
    rule: "Only test code imports packages/testkit: test files (*.test.*, *.spec.*, *.qual.*), e2e/, folders named test, tests, or testing, and the testkit itself.",
    check(edge) {
      if (!edge.to?.startsWith("packages/testkit/") || isTestCode(edge.from)) return undefined;
      return `${edge.from} is not test code and imports packages/testkit ("${edge.specifier}"). Fakes and fixtures stay out of what ships`;
    },
  },
  {
    id: "unit-isolation",
    rule: "A unit kind never imports another unit kind.",
    check(edge) {
      const from = unitOf(edge.from);
      const to = edge.to === undefined ? undefined : unitOf(edge.to);
      if (from && to && from !== to) return `units/${from} imports units/${to} ("${edge.specifier}")`;
      return undefined;
    },
  },
  {
    id: "unit-no-layout",
    rule: "A unit kind never imports a layout or packages/runtime, the code that knows about Compose.",
    check(edge) {
      const from = unitOf(edge.from);
      const directory = under(edge.to, COMPOSE_DIRECTORIES);
      if (from && directory) return `units/${from} imports ${directory} ("${edge.specifier}")`;
      return undefined;
    },
  },
];

// Splits text into lowercase words, also at camelCase and PascalCase boundaries:
// "dockerCompose" -> ["docker", "compose"], "COMPOSE_FILE" -> ["compose", "file"].
export function words(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function mentionsCompose(text: string): string | undefined {
  return words(text).find((word) => word === "compose" || word.startsWith("docker"));
}

export const CONTENT_RULES: readonly ContentRule[] = [
  {
    id: "unit-no-compose",
    rule: "Nothing under units/<kind>/ mentions Docker or Compose: not in code, strings, or file names. Comments and Markdown are exempt.",
    appliesTo: (path) => unitOf(path) !== undefined && !path.endsWith(".md"),
    check(file) {
      const findings: Finding[] = [];
      const name = mentionsCompose(file.path.split("/").slice(2).join("/"));
      if (name) findings.push({ line: 1, message: `the file name mentions "${name}"` });
      if (file.tokens) {
        for (const token of file.tokens) {
          if (token.kind === "regex" || token.kind === "punct") continue;
          // A multi-line string or template is checked line by line, to report the right line.
          token.value.split("\n").forEach((part, offset) => {
            const word = mentionsCompose(part);
            if (word) findings.push({ line: token.line + offset, message: `mentions "${word}"` });
          });
        }
      } else if (!file.text.includes("\u0000")) {
        file.text.split("\n").forEach((part, index) => {
          const word = mentionsCompose(part);
          if (word) findings.push({ line: index + 1, message: `mentions "${word}"` });
        });
      }
      return findings;
    },
  },
];

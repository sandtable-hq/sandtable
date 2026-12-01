// The review report for a bump, in Markdown. The same text is printed and written next to the new
// manifest as `stacks/<id>.bump.md`, so a reviewer reads it in the change.

import type { BumpResult, FileChange } from "./bump.ts";
import { qualifyCommand, type SuitePlan } from "./suites.ts";
import { compareUrl } from "./upstream.ts";

export interface ReportContext {
  // Where the manifest and the report were written, relative to the repository. Null for a dry run.
  manifestPath: string | null;
  reportPath: string | null;
  // Manifest fields taken from the previous stack because no option named them.
  carriedOver: { field: string; option: string }[];
  suites: SuitePlan;
  // Diff lines shown per file. Default 400.
  maxDiffLines?: number;
}

// Inline code, with a fence longer than any run of backticks inside.
function code(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return longest > 0 ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
}

function cell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

// A fenced block, with a fence longer than any run of backticks inside.
function block(text: string, language: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${language}\n${text.endsWith("\n") ? text : `${text}\n`}${fence}\n`;
}

function short(sha: string): string {
  return sha.slice(0, 12);
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

// "a", "a and b", "a, b, and c".
function and(items: readonly string[]): string {
  if (items.length <= 2) return items.join(" and ");
  return `${items.slice(0, -1).join(", ")}, and ${items.at(-1) ?? ""}`;
}

function changeLabel(file: FileChange): string {
  return file.status === "moved" ? `moved from ${code(file.movedFrom ?? "")}` : file.status;
}

const FIELDS: { field: "splice" | "canton" | "damlSdk" | "minCompose"; label: string }[] = [
  { field: "splice", label: "Splice" },
  { field: "canton", label: "Canton" },
  { field: "damlSdk", label: "Daml SDK" },
  { field: "minCompose", label: "Minimum Compose" },
];

export function renderReport(result: BumpResult, context: ReportContext): string {
  const { previous, manifest, files } = result;
  const maxDiffLines = context.maxDiffLines ?? 400;
  const compare = compareUrl(manifest.upstream.repository, previous.upstream.tag, manifest.upstream.tag);
  const carried = new Set(context.carriedOver.map((entry) => entry.field));
  const out: string[] = [];

  out.push(`# Stack bump: ${code(previous.id)} to ${code(manifest.id)}\n`);
  out.push(
    `Upstream ${code(manifest.upstream.repository)}, tag ${code(previous.upstream.tag)} to ${code(manifest.upstream.tag)}. [Compare on GitHub](${compare}).\n`,
  );
  out.push(
    context.manifestPath === null
      ? "Dry run: nothing was written.\n"
      : `Wrote ${code(context.manifestPath)} and this report${context.reportPath === null ? "" : `, ${code(context.reportPath)}`}. The previous manifest is unchanged.\n`,
  );

  out.push(`| | ${code(previous.id)} | ${code(manifest.id)} |`);
  out.push("| --- | --- | --- |");
  for (const { field, label } of FIELDS) {
    out.push(`| ${label} | ${cell(previous[field])} | ${cell(manifest[field])}${carried.has(field) ? " (carried over)" : ""} |`);
  }
  out.push(`| Upstream folder | ${code(previous.upstream.path)} | ${code(manifest.upstream.path)} |`);
  out.push("");
  if (context.carriedOver.length > 0) {
    const names = context.carriedOver.map((entry) => FIELDS.find((field) => field.field === entry.field)?.label ?? entry.field);
    const options = context.carriedOver.map((entry) => code(entry.option));
    const one = context.carriedOver.length === 1;
    out.push(
      `${and(names)} ${one ? "is" : "are"} the previous stack's, because no option named ${one ? "it" : "them"}. Check against the version compatibility dashboard on docs.canton.network and upstream's release notes, and pass ${and(options)} if ${one ? "it differs" : "they differ"}.\n`,
    );
  }

  const count = (status: FileChange["status"]): number => files.filter((file) => file.status === status).length;
  const changes = files.filter((file) => file.status !== "unchanged");
  const coupled = changes.filter((file) => file.coupling.length > 0);
  out.push("## Summary\n");
  out.push(
    `${plural(files.length, "upstream file")}: ${count("unchanged")} unchanged, ${count("changed")} changed, ${count("added")} added, ${count("removed")} removed, ${count("moved")} moved. ` +
      `The new manifest pins ${plural(Object.keys(manifest.upstreamFiles).length, "file")}. ` +
      (coupled.length === 0
        ? "No file Sandtable depends on most changed.\n"
        : `${plural(coupled.length, "change")} touch${coupled.length === 1 ? "es" : ""} files Sandtable depends on most.\n`),
  );

  out.push("## Review first\n");
  out.push(
    "Sandtable's coupling to upstream is in these files (PLAN.md section 16): the overlay relies on the Compose files' service names and ports, the environment Sandtable renders reproduces the env files and what `start.sh` exports, and the shared processes mount the config files. A removed file here breaks Sandtable until the code that names it is updated.\n",
  );
  if (coupled.length === 0) {
    out.push("None changed.\n");
  } else {
    out.push("| File | Change | Why it matters |");
    out.push("| --- | --- | --- |");
    for (const file of coupled) out.push(`| ${code(file.path)} | ${cell(changeLabel(file))} | ${cell(file.coupling.join(" "))} |`);
    out.push("");
  }

  out.push("## Qualification\n");
  const { suites, missing } = context.suites;
  const capabilitySuites = suites.filter((suite) => suite.capability);
  const otherSuites = suites.filter((suite) => !suite.capability);
  out.push(
    `stack-bump does not run these: they need Docker and a real network. Run them one at a time on the maintainer's machine or a self-hosted runner. Each capability suite records its result in ${code(`stacks/${manifest.id}.qualification.json`)}.\n`,
  );
  if (capabilitySuites.length > 0) out.push(block(capabilitySuites.map((suite) => qualifyCommand(suite.name, manifest.id)).join("\n"), "sh"));
  if (otherSuites.length > 0) {
    out.push("Suites that are not a capability, which record no result:\n");
    out.push(block(otherSuites.map((suite) => qualifyCommand(suite.name, manifest.id)).join("\n"), "sh"));
  }
  if (suites.length === 0) out.push("No qualification suite was found under `e2e/`.\n");
  if (missing.length > 0) out.push(`Capabilities with no suite yet, which stay unqualified on this stack: ${missing.join(", ")}.\n`);

  out.push("## Changes\n");
  if (changes.length === 0) out.push("No upstream file changed.\n");
  for (const file of changes) out.push(...renderChange(file, maxDiffLines, compare));

  const unchanged = files.filter((file) => file.status === "unchanged");
  out.push(`## Unchanged (${unchanged.length})\n`);
  if (unchanged.length > 0) out.push(`${unchanged.map((file) => `- ${code(file.path)}`).join("\n")}\n`);

  out.push("## Not covered\n");
  const notCovered = [
    "The OpenAPI entries for the endpoints Sandtable calls are not pinned in stack manifests yet, so this report does not compare them (PLAN.md sections 10.4 and 16).",
  ];
  if (result.notPinned.length > 0) {
    notCovered.push(`Files in the tracked folders that neither stack pins: ${result.notPinned.map(code).join(", ")}.`);
  }
  out.push(`${notCovered.map((line) => `- ${line}`).join("\n")}\n`);
  return out.join("\n");
}

function renderChange(file: FileChange, maxDiffLines: number, compare: string): string[] {
  const out: string[] = [`### ${code(file.path)}: ${changeLabel(file)}\n`];
  if (file.coupling.length > 0) out.push(`Why it matters: ${file.coupling.join(" ")}\n`);
  const facts: string[] = [];
  if (file.previous !== null && file.next !== null && file.previous.sha256 !== file.next.sha256) {
    facts.push(`sha256 ${code(short(file.previous.sha256))} to ${code(short(file.next.sha256))}.`);
  } else if (file.status === "changed") {
    facts.push("Same content.");
  }
  if (file.status === "added" && file.next !== null) facts.push(`${plural(file.next.size, "byte")}${file.next.executable ? ", executable" : ""}.`);
  if (file.status === "removed") facts.push("Not at the new tag, so the new manifest does not pin it.");
  if (file.binary) facts.push("Not text, so there is no line diff.");
  facts.push(...file.notes);
  out.push(`${facts.join(" ")}\n`);
  if (file.diff !== null && file.diff !== "") {
    const lines = file.diff.split("\n");
    if (lines.at(-1) === "") lines.pop();
    if (lines.length > maxDiffLines) {
      out.push(block(lines.slice(0, maxDiffLines).join("\n"), "diff"));
      out.push(`${plural(lines.length - maxDiffLines, "more line")} not shown. See the [comparison on GitHub](${compare}).\n`);
    } else {
      out.push(block(file.diff, "diff"));
    }
  } else if (file.status === "added" && file.diff === "") {
    out.push("Empty file.\n");
  }
  return out;
}

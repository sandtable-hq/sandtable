// The guide (phase A3, PLAN.md section 18): an example's GUIDE.md, shown beside Sandtable's screens.
// Its `#` heading is the title, the text before its first `##` the introduction, and every `##` a
// step. Links are Markdown links; `sandtable:<path>` goes to a Sandtable screen, and
// `sandtable:app/<id>` to an app's address. A `since=step` query parameter becomes
// `after=<offset>`: the offset the unit the path names had reached when the step was started.
//
// Pure: the daemon, the panel, and `sandtable check` read a guide the same way.

import { inlineText, linksOf, parseMarkdown, splitSections, type Block } from "@sandtable/markdown";
import type { Problem } from "@sandtable/model";

export const SANDTABLE_SCHEME = "sandtable:";
// What the guide's parser keeps as a link beyond http, https, and mailto.
export const GUIDE_SCHEMES: readonly string[] = [SANDTABLE_SCHEME];

// The screens a `sandtable:` link may lead to, by their first path segment: the web modules Sandtable
// ships, as their nav paths say. features/apps/shared/guide.test.ts checks this against them.
export const SANDTABLE_SCREENS: readonly string[] = ["/network", "/connect", "/apps", "/wallet", "/deploy", "/ledger", "/topology", "/permissions", "/agents"];

// A guide larger than this is not read: a walkthrough is text, not a book.
export const GUIDE_MAX_BYTES = 512 * 1024;

export interface GuideStep {
  // The heading's anchor, unique in the guide, such as "2-the-issuer-gives-alice-a-token".
  id: string;
  title: string;
  blocks: Block[];
}

export interface ParsedGuide {
  // The first `#` heading's text, or "" when there is none.
  title: string;
  // What comes before the first step, without the title.
  intro: Block[];
  steps: GuideStep[];
}

export function parseGuide(source: string): ParsedGuide {
  const doc = parseMarkdown(source, { schemes: GUIDE_SCHEMES });
  const { before, sections } = splitSections(doc.blocks, 2);
  const titleAt = before.findIndex((block) => block.type === "heading" && block.level === 1);
  const intro = titleAt === -1 ? before : before.filter((_, index) => index !== titleAt);
  return {
    title: doc.title,
    intro,
    steps: sections.map((section) => ({ id: section.heading.id, title: inlineText(section.heading.children), blocks: section.blocks })),
  };
}

// ---------------------------------------------------------------------------------------------
// Links

export type GuideLink =
  // A Sandtable screen: a path below the UI's origin, with `since=step` already replaced.
  | { kind: "screen"; path: string }
  // An app's address, opened in a new tab. Null while the app has no port, or when no such app.
  | { kind: "app"; id: string; url: string | null }
  | { kind: "external"; href: string }
  // Not a link in the panel: a relative path or an anchor of the guide's own folder, which Sandtable
  // does not serve. Its text is shown.
  | { kind: "text"; reason: string };

// What a link needs to know about the step it is in: the offset each unit had reached when the step
// was started. Null outside a step, or for a step not started yet.
export type StepOffsets = Readonly<Record<string, number>> | null;

/** The unit a Sandtable path names: `/ledger/units/<unit>/…`, or a `unit` query parameter. */
export function unitOfPath(pathname: string, query: URLSearchParams): string | null {
  const segments = pathname.split("/").filter((segment) => segment !== "");
  const at = segments.indexOf("units");
  if (at !== -1 && segments[at + 1] !== undefined) return decodeSegment(segments[at + 1] ?? "");
  return query.get("unit");
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

// `sandtable:/ledger/x?since=step` -> its path, its query as written and as parameters, and its
// fragment. Null when it is not a path below the origin.
function splitTarget(rest: string): { pathname: string; rawQuery: string; query: URLSearchParams; hash: string } | null {
  if (!rest.startsWith("/") || rest.startsWith("//")) return null;
  const hashAt = rest.indexOf("#");
  const hash = hashAt === -1 ? "" : rest.slice(hashAt);
  const withoutHash = hashAt === -1 ? rest : rest.slice(0, hashAt);
  const queryAt = withoutHash.indexOf("?");
  const pathname = queryAt === -1 ? withoutHash : withoutHash.slice(0, queryAt);
  const rawQuery = queryAt === -1 ? "" : withoutHash.slice(queryAt + 1);
  if (pathname.includes("\\")) return null;
  return { pathname, rawQuery, query: new URLSearchParams(rawQuery), hash };
}

/**
 * Where a link of the guide goes. `offsets` are the marks of the step the link is in, and `apps` the
 * apps' addresses by id.
 */
export function resolveGuideLink(href: string, offsets: StepOffsets, apps: Readonly<Record<string, string | null>>): GuideLink {
  if (/^(https?:|mailto:)/i.test(href)) return { kind: "external", href };
  if (!href.toLowerCase().startsWith(SANDTABLE_SCHEME)) {
    return { kind: "text", reason: "Sandtable does not serve the example's own files: link to a screen with sandtable:/<path>, or to a web page" };
  }
  const rest = href.slice(SANDTABLE_SCHEME.length);
  if (rest.startsWith("app/")) {
    const id = decodeSegment(rest.slice("app/".length).replace(/\/+$/, ""));
    return { kind: "app", id, url: Object.hasOwn(apps, id) ? (apps[id] ?? null) : null };
  }
  const target = splitTarget(rest);
  if (target === null) return { kind: "text", reason: `${href} is not a Sandtable screen: write sandtable:/<path>, such as sandtable:/ledger` };
  const { pathname, rawQuery, query, hash } = target;
  // The query stays as the author wrote it, such as template=Hello:Token, but for since=step.
  let parts = rawQuery === "" ? [] : rawQuery.split("&");
  if (query.get("since") === "step") {
    const unit = unitOfPath(pathname, query);
    const offset = unit === null || offsets === null ? undefined : offsets[unit];
    parts = parts.flatMap((part) => (part !== "since=step" ? [part] : offset === undefined ? [] : [`after=${offset}`]));
  }
  return { kind: "screen", path: `${pathname}${parts.length === 0 ? "" : `?${parts.join("&")}`}${hash}` };
}

// ---------------------------------------------------------------------------------------------
// Checks for an example's author

export interface GuideFacts {
  units: readonly string[];
  apps: readonly string[];
  // Party aliases of the seed.
  parties: readonly string[];
}

/**
 * What is wrong with the guide's links, for `sandtable check`: a `sandtable:` link that leads to no
 * screen, an app or unit the spec does not have, a party alias the seed does not allocate, and
 * `since=step` where it cannot work. Warnings: none of them stops the example from opening.
 */
export function guideLinkProblems(source: string, facts: GuideFacts, screens: readonly string[] = SANDTABLE_SCREENS): Problem[] {
  const guide = parseGuide(source);
  const problems: Problem[] = [];
  const check = (blocks: readonly Block[], where: string, inStep: boolean): void => {
    for (const href of linksOf(blocks)) {
      if (!href.toLowerCase().startsWith(SANDTABLE_SCHEME)) continue;
      const say = (message: string): void => void problems.push({ path: where, message: `${href}: ${message}` });
      const rest = href.slice(SANDTABLE_SCHEME.length);
      if (rest.startsWith("app/")) {
        const id = decodeSegment(rest.slice("app/".length).replace(/\/+$/, ""));
        if (!facts.apps.includes(id)) say(`the spec has no app ${id}${facts.apps.length === 0 ? "" : `. Its apps: ${facts.apps.join(", ")}`}`);
        continue;
      }
      const target = splitTarget(rest);
      if (target === null) {
        say("a Sandtable link is sandtable:/<screen path> or sandtable:app/<app id>");
        continue;
      }
      const top = `/${target.pathname.split("/").filter((segment) => segment !== "")[0] ?? ""}`;
      if (!screens.includes(top)) say(`no Sandtable screen is at ${top}. The screens: ${screens.join(", ")}`);
      const unit = unitOfPath(target.pathname, target.query);
      if (unit !== null && !facts.units.includes(unit)) say(`the spec has no unit ${unit}`);
      const segments = target.pathname.split("/").filter((segment) => segment !== "");
      const partyAt = segments.indexOf("parties");
      const party = partyAt === -1 ? undefined : segments[partyAt + 1];
      if (party !== undefined && !party.includes("::") && !facts.parties.includes(decodeSegment(party)))
        say(`the seed allocates no party ${decodeSegment(party)}: use an alias of seed.parties or a full party id`);
      if (target.query.get("since") === "step") {
        if (!inStep) say("since=step outside a step is dropped: there is no step to start");
        else if (unit === null) say("since=step needs a path that names a unit, such as /ledger/units/<unit>/…, or a unit= parameter");
      }
    }
  };
  check(guide.intro, "guide", false);
  for (const step of guide.steps) check(step.blocks, `guide "${step.title}"`, true);
  return problems;
}

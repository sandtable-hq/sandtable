// Where a link in a page goes. Pages link to each other with relative paths to their Markdown files,
// such as `../concepts/plans.md#approvals`, so the files read well on their own too. The site turns
// those into hash routes: `#/concepts/plans#approvals`. Pure.

export type LinkTarget =
  // Another page, or this one, and a heading on it.
  | { kind: "page"; page: string; anchor: string | null }
  | { kind: "external"; href: string }
  // Anything else: a file that is not a page, a path outside the site, or a scheme the site does not
  // link to. The renderer shows the text without a link, and the site's test reports it.
  | { kind: "invalid"; reason: string };

/** The page id of a path relative to docs/site: `concepts/plans.md` is `concepts/plans`. */
export function pageIdOf(path: string): string {
  return path.replace(/\\/g, "/").replace(/\.md$/, "");
}

function dirname(page: string): string {
  const slash = page.lastIndexOf("/");
  return slash === -1 ? "" : page.slice(0, slash);
}

// Joins and normalizes a relative path. Null when it climbs above the site's root.
function joinPath(base: string, relative: string): string | null {
  const parts = base === "" ? [] : base.split("/");
  for (const part of relative.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.join("/");
}

/** Resolves a link written on page `from`. */
export function resolveLink(from: string, href: string): LinkTarget {
  if (/^(https?:|mailto:)/i.test(href)) return { kind: "external", href };
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(href)) return { kind: "invalid", reason: `the site does not link to ${href.split(":")[0]}: addresses` };
  const hash = href.indexOf("#");
  const path = hash === -1 ? href : href.slice(0, hash);
  const anchor = hash === -1 ? null : decode(href.slice(hash + 1)) || null;
  if (path === "") return { kind: "page", page: from, anchor };
  if (path.startsWith("/")) return { kind: "invalid", reason: `${href} is absolute: link to a page with a path relative to this one` };
  if (!path.endsWith(".md")) return { kind: "invalid", reason: `${href} is not a page: link to a .md file in docs/site` };
  const joined = joinPath(dirname(from), path);
  if (joined === null) return { kind: "invalid", reason: `${href} is outside docs/site` };
  return { kind: "page", page: pageIdOf(joined), anchor };
}

/** The address of a page and heading in the built site. */
export function pageHref(page: string, anchor: string | null = null): string {
  return `#/${page}${anchor === null ? "" : `#${anchor}`}`;
}

/** Reads the page and heading from a location's hash, `#/concepts/plans#approvals`. */
export function parseHash(hash: string): { page: string | null; anchor: string | null } {
  const text = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!text.startsWith("/")) return { page: null, anchor: null };
  const second = text.indexOf("#", 1);
  const path = (second === -1 ? text : text.slice(0, second)).replace(/^\/+|\/+$/g, "");
  const anchor = second === -1 ? null : decode(text.slice(second + 1)) || null;
  return { page: path === "" ? null : decode(path), anchor };
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

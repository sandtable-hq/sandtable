// The pages, bundled at build time: every Markdown file under docs/site and the navigation.

import navJson from "../../../docs/site/nav.json";
import { buildSite, parseNav, type Site } from "@sandtable/doc-pages";

const PREFIX = "../../../docs/site/";

const raw = import.meta.glob("../../../docs/site/**/*.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

function load(): Site {
  const files = Object.fromEntries(Object.entries(raw).map(([path, text]) => [path.slice(PREFIX.length), text]));
  const { site, problems } = buildSite(parseNav(navJson), files);
  // The site's test fails on these; in the browser they are worth a warning, not a blank page.
  for (const problem of problems) console.warn(problem);
  return site;
}

export const site: Site = load();

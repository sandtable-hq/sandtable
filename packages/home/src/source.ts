// Where an example comes from, as `sandtable open` and the Examples screen take it (PLAN.md section 18,
// phase A4):
//
//   a folder          a path, used in place: the folder with its sandtable.json, or the spec file
//   a git URL         https://, ssh://, file://, or user@host:path, cloned with the person's git. A
//                     fragment, #<ref>, picks a branch or a tag
//   a spec URL        an https or file URL of a .json file: the spec, downloaded with the files it
//                     names by URL
//
// http is taken only on this machine (127.0.0.1, localhost, [::1]), for an author's own server. A URL
// never carries a password: it would be kept in the recent list and in the example's folder.
//
// An example that ships with Sandtable, such as hello, is a fourth kind, named by itself: fetchExample
// takes its name when no folder of that name is there (bundled.ts).

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isLoopbackHost } from "@sandtable/model";
import { HomeError } from "./errors.ts";

export type Source =
  // `path` is absolute.
  | { kind: "folder"; path: string }
  // `url` without its fragment; `ref` from the fragment. `text` is what the person gave.
  | { kind: "git"; url: string; ref: string | null; text: string }
  | { kind: "spec-url"; url: string; text: string }
  // `path` is the folder Sandtable ships it in, which is never written to; `text` is its name.
  | { kind: "bundled"; name: string; path: string; text: string };

export type SourceKind = Source["kind"];

// user@host:path, the form ssh and git take without a scheme.
const SCP_LIKE = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:(?!\/\/)[^\\]+$/;
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;
// A branch or a tag: what `git check-ref-format` takes, and never an option.
const REF = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)[A-Za-z0-9._/+-]+(?<![./])$/;

function refOf(fragment: string, text: string): string | null {
  if (fragment === "") return null;
  let ref: string;
  try {
    ref = decodeURIComponent(fragment);
  } catch {
    throw new HomeError(`the #ref of ${text} cannot be read`, "usage");
  }
  if (!REF.test(ref) || ref.length > 200) throw new HomeError(`#${ref} in ${text} is not a branch or tag name`, "usage");
  return ref;
}

// Reads what the person gave. A word that is neither a URL nor user@host:path is a folder, made
// absolute against `cwd`.
export function classifySource(text: string, cwd: string): Source {
  const given = text.trim();
  if (given === "") throw new HomeError("give a folder, a git URL, or a spec URL", "usage");
  if (given.startsWith("-")) throw new HomeError(`${given} is not a folder or a URL`, "usage");
  if (SCHEME.test(given)) return classifyUrl(given);
  if (SCP_LIKE.test(given)) {
    const hash = given.indexOf("#");
    const url = hash === -1 ? given : given.slice(0, hash);
    return { kind: "git", url, ref: refOf(hash === -1 ? "" : given.slice(hash + 1), given), text: given };
  }
  return { kind: "folder", path: resolve(cwd, given) };
}

function classifyUrl(text: string): Source {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new HomeError(`${text} is not a URL`, "usage");
  }
  if (url.password !== "")
    throw new HomeError(`${url.protocol}//${url.host}… carries a password. Give it to git's credential helper or ssh instead of the URL`, "usage");
  const json = url.pathname.toLowerCase().endsWith(".json");
  const fragment = url.hash.replace(/^#/, "");
  url.hash = "";
  const bare = url.toString();
  switch (url.protocol) {
    case "https:":
    case "http:":
      if (url.protocol === "http:" && !isLoopbackHost(url.hostname))
        throw new HomeError(`${text} uses http on another machine. Use https, or http only on 127.0.0.1, localhost, or [::1]`, "usage");
      if (url.username !== "" && json) throw new HomeError(`${text} carries a user name, which a spec URL never needs`, "usage");
      if (json) {
        if (fragment !== "") throw new HomeError(`a spec URL takes no #ref: ${text}`, "usage");
        return { kind: "spec-url", url: bare, text };
      }
      return { kind: "git", url: bare, ref: refOf(fragment, text), text };
    case "file:": {
      try {
        fileURLToPath(url);
      } catch {
        throw new HomeError(`${text} is not a file URL of this machine`, "usage");
      }
      if (json) {
        if (fragment !== "") throw new HomeError(`a spec URL takes no #ref: ${text}`, "usage");
        return { kind: "spec-url", url: bare, text };
      }
      return { kind: "git", url: bare, ref: refOf(fragment, text), text };
    }
    case "ssh:":
      return { kind: "git", url: bare, ref: refOf(fragment, text), text };
    default:
      throw new HomeError(
        `${url.protocol.replace(/:$/, "")} URLs are not taken: use https, ssh, or file for a git repository, and https or file for a spec`,
        "usage",
      );
  }
}

// How the source is shown and recorded: what the person gave, or the folder.
export function sourceText(source: Source): string {
  return source.kind === "folder" ? source.path : source.text;
}

// A folder name for the source in the home: the repository's name, with its ref, the folder of the
// spec URL, or the bundled example's name.
export function folderNameOf(source: Source): string {
  if (source.kind === "folder") return safeName(source.path.split(/[\\/]/).filter(Boolean).at(-1) ?? "");
  if (source.kind === "bundled") return safeName(source.name);
  const path = source.kind === "git" && SCP_LIKE.test(source.url) ? source.url.slice(source.url.indexOf(":") + 1) : new URL(source.url).pathname;
  const segments = path.split("/").filter(Boolean).map(safeDecode);
  if (source.kind === "git") {
    const repo = (segments.at(-1) ?? "").replace(/\.git$/i, "");
    return safeName(source.ref === null ? repo : `${repo}-${source.ref}`);
  }
  const last = segments.at(-1) ?? "";
  const named = last.toLowerCase() === "sandtable.json" ? (segments.at(-2) ?? new URL(source.url).hostname) : last.replace(/\.json$/i, "");
  return safeName(named);
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

// Letters, digits, dots, underscores, and hyphens, never starting with a dot: a folder name on every
// system.
export function safeName(text: string): string {
  const name = text
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[.-]+/, "")
    .replace(/-+$/, "")
    .slice(0, 64);
  return name === "" ? "example" : name;
}

// Two remotes are the same repository when they differ only by a trailing slash or ".git".
export function sameRemote(a: string, b: string): boolean {
  const normal = (url: string): string => url.replace(/\/+$/, "").replace(/\.git$/i, "");
  return normal(a) === normal(b);
}

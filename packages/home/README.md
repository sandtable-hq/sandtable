# @sandtable/home

What Sandtable fetches for the person, and where it keeps it: phase A4 of milestone A, "Open from anywhere" (PLAN.md section 18). The CLI's `open` and `examples` commands and the apps feature's Examples screen use it. Node only.

## The home

`~/Sandtable` by default, or the folder `SANDTABLE_HOME` names (`home.ts`):

| Path | Holds |
| --- | --- |
| `examples/<name>/` | An example cloned with git, downloaded from a spec URL, or copied from the ones that ship with Sandtable. `<name>` is the repository's name, with `-<ref>` when the URL names one, the folder of the spec URL, or the bundled example's name. A name that holds something else is never touched: the next free one is taken, `<name>-2` and on |
| `cache/sha256/<sha256>` | Every file a spec names by URL, kept by its checksum, read-only |
| `recent.json` | The examples opened or prepared, newest first, at most 50, readable by the person only |

## Sources

`classifySource` (`source.ts`) reads what the person gave:

| Given | Is |
| --- | --- |
| A path | A folder, used in place: the folder with its `sandtable.json`, or the spec file |
| `https://…`, `ssh://…`, `file://…`, or `user@host:path` | A git repository. `#<ref>` picks a branch or a tag |
| An `https://` or `file://` URL of a `.json` file | A spec URL |
| The name of an example that ships with Sandtable, `hello`, when no file or folder of that name is in the current directory and `fetchExample` is given `bundled` | A bundled example (`bundled.ts`) |

http is taken only on `127.0.0.1`, `localhost`, and `[::1]`, for an author's own server. A URL with a password is refused: it would be kept in the recent list and in the example's folder. `git://`, `ftp://`, and other schemes are refused.

`fetchExample` (`fetch-example.ts`) gets the example's folder, saying each thing before it does it:

- **git**: `git clone --depth 1 --no-recurse-submodules [--branch <ref>] -- <url> <folder>`, with the person's git and `GIT_TERMINAL_PROMPT=0`, so a repository that needs credentials gets them from git's credential helper or ssh, or fails and says so (`git.ts`). A clone from the same repository and ref is used as it is; with `update`, `git pull --ff-only --no-rebase`, which never rewrites it. A clone at a tag stays where it is.
- **spec URL**: the spec, at most 1 MiB, must be a JSON object, and is written as `sandtable.json`. A folder from the same URL is used as it is; with `update`, it is downloaded again and replaced if it changed.
- `into` names the folder instead of the home. An empty or missing folder is taken; one that holds something else stops.

- **bundled**: the example's folder, in the repository's `examples/` or the installed npm package's (`@sandtable/install`), is never written to. It is copied into the home, or into `into`, with `copyExampleFiles`: regular files and folders, leaving out names that start with a dot (an author's `.sandtable` state or `.daml` build output in a checkout), each file writable by the person even when the package's are read-only, written into a new folder next to the target that takes its name once complete. A copy from the same example is used as it is, the person's changes included; `update` is refused, since there is nothing to fetch and the copy is the person's. `sandtable new` copies the template with the same function.

Where a folder came from is `.sandtable/source.json` in it (`marker.ts`). The example's `.sandtable` folder ignores everything in it for git, so a clone's status stays clean. A folder without a marker, or with another source's, is never reused.

## Files named by URL

A spec may name a seed DAR, an app's UI archive, and its guide by `{ "url", "sha256" }` (model `downloadsOf`). `ensureDownloads` (`downloads.ts`) puts each in the example's folder, at the place its sha256 alone decides, `.sandtable/_downloads/<sha256>.dar`, `.md`, or a folder for an archive, which is where the rest of Sandtable reads it (model `darFileOf`, `uiDirOf`, `guideFileOf`):

1. A copy already there with the right checksum, or an unpacked archive folder, is used as it is.
2. Otherwise the cache's copy, checked again, or a download (`download.ts`): at most 256 MiB for a DAR or an archive and 512 KiB for a guide, two minutes, https or this machine only, also after redirects. Its sha256 is checked before anything keeps it. A mismatch keeps nothing and names both checksums.
3. A DAR or a guide is written next to its place and renamed into it, read-only. An archive is unpacked (`unzip.ts`).

Each file that cannot be put in place is a problem at its place in the spec, `<at>.sha256` for a checksum and `<at>.url` for anything else, and the others are still tried.

### Unpacking an archive

The archive matched its sha256, which says it is the archive the author named, not that it is harmless:

- every entry is a regular file or a folder. A symbolic link, or any other kind of file a Unix tool recorded (`@sandtable/dar` `unixModeOf`), refuses the archive;
- every name stays inside: no absolute path, drive letter, backslash, `.` or `..` segment, or control character;
- at most 5,000 entries and 256 MiB unpacked, counted from the archive's directory before anything is inflated, and each entry inflates to its stated size only;
- a name taken twice, also by case, refuses the archive.

Files are written read-only into a new folder next to the target, which takes the target's name once every entry is out. A refused archive leaves nothing behind.

## Tests

`npm test` runs `test/`, without Docker or the internet: sources and names, downloads, the cache, checksums, and unpacking against an HTTP server on `127.0.0.1`, clones, refs, reuse, and `update` against git repositories made in temporary folders, and the recent list.

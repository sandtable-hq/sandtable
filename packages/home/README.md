# @sandtable/home

What Sandtable fetches for the person, and where it keeps it. `sandtable start` and `sandtable check` use it for the DARs a spec names by URL. Node only.

## The home

`~/Sandtable` by default, or the folder `SANDTABLE_HOME` names (`home.ts`):

| Path | Holds |
| --- | --- |
| `cache/sha256/<sha256>` | Every file a spec names by URL, kept by its checksum, read-only |

## Files named by URL

A spec may name a seed DAR by `{ "url", "sha256" }` (model `downloadsOf`). `ensureDownloads` (`downloads.ts`) puts each in the project's folder, at the place its sha256 alone decides, `.sandtable/_downloads/<sha256>.dar`, which is where the rest of Sandtable reads it (model `darFileOf`):

1. A copy already there with the right checksum is used as it is.
2. Otherwise the cache's copy, checked again, or a download (`download.ts`): at most 256 MiB, two minutes, https or this machine only, also after redirects. Its sha256 is checked before anything keeps it. A mismatch keeps nothing and names both checksums.
3. The DAR is written next to its place and renamed into it, read-only.

Each file that cannot be put in place is a problem at its place in the spec, `<at>.sha256` for a checksum and `<at>.url` for anything else, and the others are still tried.

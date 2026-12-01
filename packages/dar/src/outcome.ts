// How completely a DAR was read: fully, partly, or not at all, with the reasons. The deploy feature
// shows it next to a DAR's types, and the survey script counts it over many DARs.

import type { DarContents } from "@sandtable/model";

export interface DarOutcome {
  // "full": every archive decoded and nothing was marked. "partial": the main package decoded, but
  // something was marked unsupported or failed. "none": not a DAR, or its main package did not decode.
  status: "full" | "partial" | "none";
  // One line per kind of problem, without package ids, so they can be counted across DARs.
  reasons: string[];
  contents: DarContents | null;
}

function general(text: string): string {
  return text.replace(/[0-9a-f]{64}/g, "<package id>").replace(/\d+/g, "N");
}

export function classifyDar(contents: DarContents): Omit<DarOutcome, "contents"> {
  const reasons = new Set<string>();
  for (const problem of contents.problems) reasons.add(`DAR: ${general(problem)}`);
  for (const archive of contents.archives) {
    if (archive.status === "failed") reasons.add(`archive failed: ${general(archive.reason)}`);
    else if (archive.status === "unsupported") reasons.add(`archive not decoded: Daml-LF ${archive.lfVersion}`);
    else for (const problem of archive.package.problems) reasons.add(`package: ${general(problem.message)}`);
  }
  const main = contents.archives.find((archive) =>
    archive.status === "decoded" ? archive.package.packageId === contents.mainPackageId : archive.packageId === contents.mainPackageId,
  );
  const mainDecoded = main?.status === "decoded" || (contents.mainPackageId === null && contents.archives.some((archive) => archive.status === "decoded"));
  if (!mainDecoded) return { status: "none", reasons: [...reasons, "the main package did not decode"] };
  return { status: reasons.size === 0 ? "full" : "partial", reasons: [...reasons] };
}

// Reads with `read` and classifies the answer. A read that throws is "none" with its message.
export function darOutcome(read: () => DarContents): DarOutcome {
  let contents: DarContents;
  try {
    contents = read();
  } catch (error) {
    return { status: "none", reasons: [general(error instanceof Error ? error.message : String(error))], contents: null };
  }
  return { ...classifyDar(contents), contents };
}

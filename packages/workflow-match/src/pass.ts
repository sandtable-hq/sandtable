// Matching a participant's updates as they come: oldest first, from where the last call stopped, each
// read from the node only when it touches a template the workflows name, or one that implements an
// interface they name. A read that fails stops the pass there and says why, so nothing after it is
// called unmatched: it is not matched yet.

import type { DamlPackage, LedgerUpdate, UpdateHeader } from "@sandtable/model";
import { emptyMemory, matchUpdate, type Matcher, type MatchMemory, type PackageNameOf, type UpdateMatch } from "./match.ts";

export interface MatchPass {
  memory: MatchMemory;
  /** The matches of the updates read so far, by update id. Updates that matched nothing are left out. */
  matches: Map<string, UpdateMatch>;
  /** The newest offset the pass has gone past, or null before it starts. */
  through: number | null;
  /** Where the pass stopped and why, when a read failed. The next call starts there again. */
  stopped: { offset: number; reason: string } | null;
}

export function newPass(): MatchPass {
  return { memory: emptyMemory(), matches: new Map(), through: null, stopped: null };
}

export interface PassInput {
  matcher: Matcher;
  nameOf: PackageNameOf;
  /** The update from the participant, as its whole view, or null when it no longer has it. */
  read: (updateId: string) => Promise<LedgerUpdate | null>;
  /** Whether a header can match: see candidateFilter. */
  candidate: (header: UpdateHeader) => boolean;
}

/** Goes through `headers`, oldest first, from the pass's last offset. */
export async function advancePass(pass: MatchPass, headers: readonly UpdateHeader[], input: PassInput): Promise<MatchPass> {
  pass.stopped = null;
  for (const header of headers) {
    if (pass.through !== null && header.offset <= pass.through) continue;
    if (header.kind === "transaction" && input.candidate(header)) {
      let update: LedgerUpdate | null;
      try {
        update = await input.read(header.updateId);
      } catch (error) {
        pass.stopped = { offset: header.offset, reason: error instanceof Error ? error.message : String(error) };
        return pass;
      }
      if (update !== null) {
        const match = matchUpdate(input.matcher, update, input.nameOf, pass.memory);
        if (match.events.length > 0) pass.matches.set(header.updateId, match);
      }
    }
    pass.through = header.offset;
  }
  return pass;
}

const entityOf = (templateId: string): string => templateId.slice(templateId.indexOf(":") + 1);

/**
 * Which headers can match: those that touch a template the workflows name, or one that implements an
 * interface they name. Without the DARs' packages, every transaction is a candidate: slower, never
 * wrong.
 */
export function candidateFilter(matcher: Matcher, packages: readonly DamlPackage[] | null): (header: UpdateHeader) => boolean {
  if (packages === null) return () => true;
  const names = new Set(matcher.names);
  for (const pkg of packages)
    for (const module of pkg.modules)
      for (const template of module.templates)
        if (template.implements.some((face) => matcher.names.has(`${face.module}:${face.name}`))) names.add(`${module.name}:${template.name}`);
  return (header) => header.templates.some((id) => names.has(entityOf(id)));
}

// Resolving a party named in a request: a party id is used as it is, and an alias from the spec's
// seed is resolved with the connection contract (env), on the unit the request names first.

import type { ServerContext } from "@sandtable/model";
import { aliasesFromEnv, isPartyId, resolvePartyRef, type AliasEntry } from "../shared/index.ts";
import { describe } from "./collector.ts";
import { RouteError } from "./errors.ts";

export async function readAliases(ctx: ServerContext): Promise<AliasEntry[]> {
  return aliasesFromEnv(await ctx.network.env());
}

// The party id a request means, or null when it names none. An alias that cannot be resolved is an
// error with the reason: the request is not answered for some other party, or for every party.
export async function resolveParty(ctx: ServerContext, unit: string | null, ref: string | undefined): Promise<string | null> {
  if (ref === undefined) return null;
  const text = ref.trim();
  if (isPartyId(text)) return text;
  let aliases: AliasEntry[];
  try {
    aliases = await readAliases(ctx);
  } catch (error) {
    throw new RouteError(
      "internal",
      `The spec's party aliases could not be read, so "${text}" cannot be resolved: ${describe(error)}. Name the party by its id.`,
      {
        party: text,
      },
    );
  }
  const resolved = resolvePartyRef(text, unit, aliases);
  if (resolved.kind !== "unknown-alias") return resolved.id;
  const known = [...new Set(aliases.map((entry) => entry.alias))];
  const hint = known.length === 0 ? "The seed has recorded no party yet." : `The aliases are ${known.join(", ")}.`;
  throw new RouteError("not-found", `No party has the alias "${text}" in the spec's seed. ${hint} A party id holds "::".`, { party: text });
}

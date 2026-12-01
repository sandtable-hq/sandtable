// Reading a paged list to the end. Each page carries a token for the next one, and an empty or
// absent token ends the list.

import { protocolError } from "./errors.ts";

// More pages than any local network has. A list that keeps going past this is a loop, and is
// reported as a protocol error rather than followed forever.
export const MAX_PAGES = 1000;

export async function allPages<T>(what: string, page: (pageToken: string | null) => Promise<{ items: T[]; next: string | null }>): Promise<T[]> {
  const out: T[] = [];
  let token: string | null = null;
  for (let count = 0; count < MAX_PAGES; count++) {
    const result = await page(token);
    out.push(...result.items);
    if (result.next === null) return out;
    if (result.next === token) throw protocolError(what, "the next page token repeats the previous one");
    token = result.next;
  }
  throw protocolError(what, `more than ${MAX_PAGES} pages`);
}

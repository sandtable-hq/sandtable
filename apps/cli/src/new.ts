// `sandtable new <folder>`: an example of the person's own, started from the template that ships with
// Sandtable (examples/template, in the repository or the installed package; packages/install). The
// template is copied (packages/home copyExampleFiles), never changed, and the network is named after
// the folder when the folder's name is a network name.

import { isDeepStrictEqual } from "node:util";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import { HomeError, copyExampleFiles, shellWord } from "@sandtable/home";
import { NETWORK_NAME, NETWORK_NAME_RULE } from "@sandtable/model";
import { SPEC_FILE } from "@sandtable/store";
import { CliError } from "./client.ts";
import type { LocalIo } from "./open.ts";

// Sets the spec's `name` in the copy, changing nothing else of the file: only the text of that one
// value, so the template's layout stays. The name the network has afterwards.
export async function nameNetwork(folder: string, wanted: string): Promise<{ name: string; renamed: boolean }> {
  const file = join(folder, SPEC_FILE);
  const text = await readFile(file, "utf8");
  const spec = JSON.parse(text) as Record<string, unknown>;
  const current = typeof spec["name"] === "string" ? spec["name"] : "";
  if (current === wanted || !NETWORK_NAME.test(wanted)) return { name: current, renamed: false };
  const changed = text.replace(/("name"\s*:\s*)"[^"\\]*"/, (_match, key: string) => `${key}${JSON.stringify(wanted)}`);
  // The first "name" in the file must be the spec's own: anything else changed is a template this
  // does not know, and it is left as it is.
  try {
    if (!isDeepStrictEqual(JSON.parse(changed), { ...spec, name: wanted })) return { name: current, renamed: false };
  } catch {
    return { name: current, renamed: false };
  }
  await writeFile(file, changed);
  return { name: wanted, renamed: true };
}

export async function runNew(io: LocalIo, folder: string | undefined): Promise<number> {
  if (folder === undefined || folder.trim() === "") throw new CliError('"new" needs a folder: sandtable new <folder>', 2);
  if (io.bundled === undefined) throw new CliError("this CLI has no example template to start from");
  const target = resolve(io.cwd, folder);
  const template = join(io.bundled.dir, io.bundled.template);
  const wanted = basename(target);
  let network = { name: "", renamed: false };
  let files: number;
  try {
    files = await copyExampleFiles(template, target, async (copy) => {
      network = await nameNetwork(copy, wanted);
    });
  } catch (error) {
    if (error instanceof HomeError) throw new CliError(error.message);
    throw error;
  }
  const shown = relative(io.cwd, target) || ".";
  const word = shellWord(shown.startsWith("..") ? target : shown);
  io.out(`Made ${target} from the example template that ships with Sandtable: ${files} files.`);
  if (network.renamed) io.out(`The network is named ${network.name}, after the folder.`);
  else if (network.name !== wanted)
    io.out(
      `The network is named ${network.name}, as in the template, because a network name is ${NETWORK_NAME_RULE}. Set "name" in ${SPEC_FILE} to change it.`,
    );
  io.out("");
  io.out("Next:");
  io.out(`  sandtable check ${word}    checks it, without starting anything`);
  io.out(`  sandtable open ${word}     shows what it brings, asks, and brings the network up`);
  io.out(`Its README.md says how to make it yours: the Daml model, the UI, the guide, and publishing it.`);
  return 0;
}

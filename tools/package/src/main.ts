// Builds Sandtable's npm package and packs it into a tarball. See tools/package/README.md.
//
//   npm run package [-- --out <dir>] [--no-pack]
//
// --out is the folder to write into, release/ by default, which git ignores: the package goes in
// <out>/package and the tarball next to it. --no-pack writes the folder only. Nothing is published:
// publishing is the maintainer's, with npm publish <tarball>.

import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { buildPackage } from "./build.ts";
import { PackageError } from "./modules.ts";

const root = resolve(import.meta.dirname, "..", "..", "..");
const { values } = parseArgs({ options: { out: { type: "string" }, "no-pack": { type: "boolean", default: false } } });

try {
  const result = await buildPackage({
    root,
    out: values.out === undefined ? join(root, "release") : resolve(values.out),
    pack: !values["no-pack"],
    log: (line) => console.log(line),
  });
  if (result.tarball !== null) {
    console.log("");
    console.log(`Try it without publishing: npm install ${result.tarball.path}`);
    console.log(`Publish it: npm publish ${result.tarball.path}`);
  }
} catch (error) {
  console.error(error instanceof PackageError ? error.message : error);
  process.exitCode = 1;
}

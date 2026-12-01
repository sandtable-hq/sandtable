// META-INF/MANIFEST.MF of a DAR, in the JAR manifest format: "Key: value" lines of at most 72 bytes,
// where a line that starts with one space continues the line before it. damlc writes, for example:
//
//   Manifest-Version: 1.0
//   Created-By: damlc
//   Name: splice-util-0.1.0
//   Sdk-Version: <the Daml SDK version that built it>
//   Main-Dalf: splice-util-0.1.0-0f31…/splice-util-0.1.0-0f31….dalf
//   Dalfs: splice-util-0.1.0-0f31…/splice-util-0.1.0-0f31….dalf, splice-util-0.1.0-0f31…/daml-prim-….dalf, …
//   Format: daml-lf
//   Encryption: non-encrypted
//
// Main-Dalf names the main package's archive and Dalfs every archive, comma-separated.

export interface DarManifest {
  // Every attribute of the main section, by name as written.
  attributes: Map<string, string>;
  name: string | null;
  sdkVersion: string | null;
  mainDalf: string | null;
  dalfs: string[];
  format: string | null;
}

export class ManifestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ManifestError";
  }
}

export function parseManifest(text: string): DarManifest {
  const attributes = new Map<string, string>();
  let last: string | null = null;
  for (const line of text.split(/\r\n|\r|\n/)) {
    // The main section ends at the first empty line. Per-entry sections follow, which DARs do not use.
    if (line === "") {
      if (attributes.size > 0) break;
      continue;
    }
    if (line.startsWith(" ")) {
      if (last === null) throw new ManifestError("the manifest starts with a continuation line");
      attributes.set(last, `${attributes.get(last) ?? ""}${line.slice(1)}`);
      continue;
    }
    const colon = line.indexOf(":");
    if (colon <= 0) throw new ManifestError(`a manifest line is not "Name: value": ${JSON.stringify(line.slice(0, 80))}`);
    last = line.slice(0, colon);
    attributes.set(last, line.slice(colon + 1).replace(/^ /, ""));
  }
  const get = (name: string): string | null => {
    const value = attributes.get(name)?.trim();
    return value === undefined || value === "" ? null : value;
  };
  const dalfs = (get("Dalfs") ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
  return { attributes, name: get("Name"), sdkVersion: get("Sdk-Version"), mainDalf: get("Main-Dalf"), dalfs, format: get("Format") };
}

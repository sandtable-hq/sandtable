// The Daml-LF archive schema, loaded at run time from the pinned .proto files: daml_lf.proto (the
// archive and its payload) and daml_lf2.proto (Daml-LF 2 packages). The proto loader parses them and
// hands out their FileDescriptorProtos, which descriptors.ts turns into the decoder's schema.
//
// The files come from a stack's proto cache, `<cache>/<stack id>/archive/...`, which
// packages/runtime fills from the stack's canton image and verifies against the stack manifest, or
// from the committed copies under fixtures/<stack id>/protos in tests.

import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { load } from "@grpc/proto-loader";
import { schemaFromFileDescriptors } from "./descriptors.ts";
import type { ProtoSchema } from "./protobuf.ts";

export const ARCHIVE_PROTO = "com/digitalasset/daml/lf/archive/daml_lf.proto";
export const LF2_PROTO = "com/digitalasset/daml/lf/archive/daml_lf2.proto";

// Message types the reader decodes.
export const ARCHIVE = "daml_lf.Archive";
export const ARCHIVE_PAYLOAD = "daml_lf.ArchivePayload";
export const LF2_PACKAGE = "daml_lf_2.Package";
export const LF2_EXPR = "daml_lf_2.Expr";

export class SchemaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SchemaError";
  }
}

// The import root that holds the archive protos: `dir` itself, or one of its folders, as in a stack's
// proto cache where each top-level folder is an import root.
export async function findArchiveRoot(dir: string): Promise<string> {
  const candidates = [dir];
  try {
    for (const entry of await readdir(dir, { withFileTypes: true }))
      if (entry.isDirectory() && !entry.name.startsWith(".")) candidates.push(join(dir, entry.name));
  } catch (error) {
    throw new SchemaError(`the Daml-LF protos cannot be read from ${dir}: ${error instanceof Error ? error.message : String(error)}`);
  }
  for (const root of candidates) {
    const found = await stat(join(root, ARCHIVE_PROTO)).catch(() => null);
    if (found?.isFile()) return root;
  }
  throw new SchemaError(`${dir} holds no ${ARCHIVE_PROTO}, in itself or in one of its folders`);
}

export async function loadDamlLfSchema(dir: string): Promise<ProtoSchema> {
  const root = await findArchiveRoot(dir);
  let files: Buffer[] | undefined;
  try {
    const definition = await load([ARCHIVE_PROTO, LF2_PROTO], { includeDirs: [root], keepCase: true });
    const archive = definition[ARCHIVE];
    // A message type's definition carries the encoded FileDescriptorProto of every loaded file.
    if (archive !== undefined && "format" in archive && archive.format === "Protocol Buffer 3 DescriptorProto") files = archive.fileDescriptorProtos;
  } catch (error) {
    throw new SchemaError(`the Daml-LF protos in ${root} could not be loaded: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (files === undefined) throw new SchemaError(`the protos in ${root} define no ${ARCHIVE}`);
  const schema = schemaFromFileDescriptors(files.map((file) => new Uint8Array(file.buffer, file.byteOffset, file.byteLength)));
  for (const name of [ARCHIVE, ARCHIVE_PAYLOAD, LF2_PACKAGE, LF2_EXPR])
    if (!schema.messages.has(name)) throw new SchemaError(`the protos in ${root} define no ${name}`);
  return schema;
}

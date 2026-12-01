// @sandtable/dar: reads a DAR into the model's DarContents. Node only: it inflates with
// node:zlib and loads the Daml-LF protos with @grpc/proto-loader.

export { createDarReader, darReaderFor, DarError, MANIFEST, type DarReader, type DarReaderOptions } from "./dar.ts";
export { classifyDar, darOutcome, type DarOutcome } from "./outcome.ts";
export { parseManifest, ManifestError, type DarManifest } from "./manifest.ts";
export { findArchiveRoot, loadDamlLfSchema, SchemaError } from "./schema.ts";
export { ProtoDecoder, ProtoDecodeError, type DecodedMessage, type ProtoSchema } from "./protobuf.ts";
export { ZipArchive, ZipError, unixModeOf, type ZipEntry } from "./zip.ts";

# @sandtable/dar

Reads a DAR and says what it declares: for each Daml-LF package in it, the package id, name, and version, its modules, and in each module the templates (record fields with their types, signatories, observers, key, choices, implemented interfaces), the interfaces (view type, choices), and the serializable data types (records, variants, enums) with their type parameters. The answer is the model's `DarContents` (`packages/model/src/daml-types.ts`). The deploy feature generates command forms from it.

Node only. It inflates with `node:zlib`, hashes with `node:crypto`, and loads the pinned Daml-LF `.proto` files with `@grpc/proto-loader`. The protobuf decoder and the zip reader are written here.

## Using it

```ts
import { createDarReader, classifyDar } from "@sandtable/dar";

// A stack's proto cache, which packages/runtime fills from the stack's canton image and checks
// against the manifest, or fixtures/<stack>/protos in tests.
const reader = await createDarReader(".sandtable/cache/protos/<stack id>");
const contents = reader.read(bytes); // throws DarError only when the bytes are not a zip archive
const { status, reasons } = classifyDar(contents); // "full", "partial", or "none"
```

`read` never guesses. A type it cannot describe is `{ kind: "unsupported", reason }` and the package lists the problem with where it is. An archive it cannot read is `failed` with the reason, and a Daml-LF 1 archive is `unsupported` with its package id and version. The other archives are still read.

## How a DAR is read

1. **Zip.** `zip.ts` finds the end of central directory record, reads the central directory, and for each entry its local header. Stored and deflated entries are read, and every entry is checked against its size and CRC-32. ZIP64, encryption, archives split over disks, and other compression methods are refused with a reason. Entries larger than 256 MiB uncompressed are refused.
2. **Manifest.** `META-INF/MANIFEST.MF` in the JAR format, with continuation lines. damlc writes `Name`, `Sdk-Version`, `Main-Dalf` (the main package's archive), and `Dalfs` (every archive, comma-separated). Without a manifest every `.dalf` in the zip is read and the main package is unknown.
3. **Archives.** Each `.dalf` is a `daml_lf.Archive`: hash function, hash, and payload. The payload's SHA-256 must equal the hash, which is the package id. The payload is a `daml_lf.ArchivePayload` holding a Daml-LF 1 or 2 package.
4. **Daml-LF 2.** `lf2.ts` resolves the interning tables: strings, dotted names (lists of string indexes), and types (an interned type refers only to earlier ones). Package references are the package itself, an interned package id, or an index into the package's import list. Types become the model's `DamlType`. Type application (`TApp`, from Daml-LF 2.dev) is flattened onto its head. Only serializable data types are listed. Expressions are left undecoded: the decoder keeps `daml_lf_2.Expr` as bytes.
5. **Signatories and observers.** `parties.ts` walks the template's expression, following values and interned expressions of the same package, and collects the template's fields it projects. damlc compiles `signatory sv` to a call of `$$csignatory`, which is `\this -> let ds = this.sv in toParties ds`. Fields whose type cannot hold a party, such as a `Bool` in a condition, are left out. Daml-LF 2 has no party literals, so an expression that converts text to a party, refers to a value the package does not define, or is too large to walk is reported as not readable. Functions of other packages, such as `toParties`, are assumed to combine their arguments: the walk cannot look inside them.

## The protobuf decoder

`protobuf.ts` decodes any message from descriptors: varints, zigzag, fixed 32 and 64 bits, floats, strings, bytes, nested messages, packed and unpacked repeated fields, enums, and oneofs. Groups are refused. A decoded message holds only the fields on the wire, so "not set" and "zero" are told apart; readers such as `int` and `str` supply proto3's defaults. Each oneof's name holds the member that was set. 64-bit integers are bigints. A message field seen twice is merged. Unknown fields are skipped and reported, and the reader lists them as package problems. Errors carry the field path, such as `daml_lf_2.Package.modules.templates`.

The descriptors come from the proto loader's `fileDescriptorProtos`, the encoded `FileDescriptorProto` of each loaded file, which `descriptors.ts` decodes with a small schema of `descriptor.proto`. The loader's plain-object descriptors are not used: they give every field a `oneofIndex` of 0, and name types relative to their scope. Type names are resolved as protoc resolves them, innermost scope first.

## Over the stack's DARs

`scripts/survey.ts` reads every DAR in a folder and counts how many decode fully, partly, or not at all, and why. It is run by hand, not by `npm test`:

```sh
node packages/dar/scripts/survey.ts .sandtable/cache/protos/<stack id> <folder of DARs>
```

Over the 265 DARs in the images of the current stack: all 265 decode fully. 10,077 archives (283 distinct packages, Daml-LF 2.1 and 2.3), 6,871 templates, 24,174 choices, and 2,048 interfaces, with every signatory and observer list read, and no field the pinned protos do not define. The run takes about 15 seconds; one DAR takes from a few milliseconds to about half a second.

## Not handled

- Daml-LF 1 packages: reported as unsupported, not described.
- Type synonyms, and builtins that are not serializable (`Any`, `TypeRep`, arrows, `Update`, `BigNumeric`, `RoundingMode`): marked unsupported. They cannot appear in a template's fields or a choice's argument or result.
- Interface methods, preconditions, choice controllers and observers, and key maintainers: not read.

## Tests

```sh
node --test packages/dar/src/*.test.ts
```

The decoder and the zip reader are tested against bytes built field by field in `src/testing/wire.ts`. The reader is tested against two DARs from the stack's images, committed unmodified in `fixtures/<stack>/dars`, and against packages and archives built by hand for what real DARs do not show: interning errors, every type form, Daml-LF 1, a hash that does not match, and a missing manifest.

// Message descriptors for ProtoDecoder, from the FileDescriptorProto messages that the proto loader
// produces for the .proto files it loads. They are themselves protobuf messages, so they are read
// with the decoder and a small schema of google/protobuf/descriptor.proto, the subset below. The
// field numbers are those of descriptor.proto, which protobuf keeps stable.
//
// The loader's descriptors name a referenced type relative to the message that uses it ("Con" inside
// daml_lf_2.Type means daml_lf_2.Type.Con), so names are resolved the way protoc resolves them: in
// the innermost enclosing scope first.

import {
  has,
  int,
  messages,
  ProtoDecoder,
  str,
  type DecodedMessage,
  type EnumDescriptor,
  type FieldDescriptor,
  type MessageDescriptor,
  type ProtoSchema,
  type ScalarType,
} from "./protobuf.ts";

const scalar = (name: string, number: number, type: ScalarType, repeated = false): FieldDescriptor => ({
  name,
  number,
  type,
  typeName: null,
  repeated,
  oneof: null,
});
const nested = (name: string, number: number, typeName: string, repeated = false): FieldDescriptor => ({
  name,
  number,
  type: "message",
  typeName,
  repeated,
  oneof: null,
});

const DESCRIPTOR_MESSAGES: MessageDescriptor[] = [
  {
    name: "google.protobuf.FileDescriptorProto",
    fields: [
      scalar("name", 1, "string"),
      scalar("package", 2, "string"),
      nested("message_type", 4, "google.protobuf.DescriptorProto", true),
      nested("enum_type", 5, "google.protobuf.EnumDescriptorProto", true),
      scalar("syntax", 12, "string"),
    ],
  },
  {
    name: "google.protobuf.DescriptorProto",
    fields: [
      scalar("name", 1, "string"),
      nested("field", 2, "google.protobuf.FieldDescriptorProto", true),
      nested("nested_type", 3, "google.protobuf.DescriptorProto", true),
      nested("enum_type", 4, "google.protobuf.EnumDescriptorProto", true),
      nested("oneof_decl", 8, "google.protobuf.OneofDescriptorProto", true),
    ],
  },
  {
    name: "google.protobuf.FieldDescriptorProto",
    fields: [
      scalar("name", 1, "string"),
      scalar("number", 3, "int32"),
      scalar("label", 4, "int32"),
      scalar("type", 5, "int32"),
      scalar("type_name", 6, "string"),
      scalar("oneof_index", 9, "int32"),
      scalar("proto3_optional", 17, "bool"),
    ],
  },
  { name: "google.protobuf.OneofDescriptorProto", fields: [scalar("name", 1, "string")] },
  {
    name: "google.protobuf.EnumDescriptorProto",
    fields: [scalar("name", 1, "string"), nested("value", 2, "google.protobuf.EnumValueDescriptorProto", true)],
  },
  { name: "google.protobuf.EnumValueDescriptorProto", fields: [scalar("name", 1, "string"), scalar("number", 2, "int32")] },
];

export const DESCRIPTOR_SCHEMA: ProtoSchema = {
  messages: new Map(DESCRIPTOR_MESSAGES.map((descriptor) => [descriptor.name, descriptor])),
  enums: new Map(),
};

// FieldDescriptorProto.Type.
const FIELD_TYPES: Readonly<Record<number, FieldDescriptor["type"]>> = {
  1: "double",
  2: "float",
  3: "int64",
  4: "uint64",
  5: "int32",
  6: "fixed64",
  7: "fixed32",
  8: "bool",
  9: "string",
  11: "message",
  12: "bytes",
  13: "uint32",
  14: "enum",
  15: "sfixed32",
  16: "sfixed64",
  17: "sint32",
  18: "sint64",
};
const TYPE_GROUP = 10;
const LABEL_REPEATED = 3;

interface PendingField {
  field: FieldDescriptor;
  // As the descriptor names it, resolved once every type is known.
  reference: string | null;
  scope: string;
}

// Builds a schema from encoded FileDescriptorProto messages.
export function schemaFromFileDescriptors(files: readonly Uint8Array[]): ProtoSchema {
  const decoder = new ProtoDecoder(DESCRIPTOR_SCHEMA);
  const messageMap = new Map<string, MessageDescriptor>();
  const enumMap = new Map<string, EnumDescriptor>();
  const pending: PendingField[] = [];

  function addEnum(scope: string, descriptor: DecodedMessage): void {
    const name = qualify(scope, str(descriptor, "name"));
    enumMap.set(name, { name, values: new Map(messages(descriptor, "value").map((value) => [int(value, "number"), str(value, "name")])) });
  }

  function addMessage(scope: string, descriptor: DecodedMessage): void {
    const name = qualify(scope, str(descriptor, "name"));
    const oneofs = messages(descriptor, "oneof_decl").map((oneof) => str(oneof, "name"));
    const fields: FieldDescriptor[] = [];
    for (const field of messages(descriptor, "field")) {
      const code = int(field, "type");
      if (code === TYPE_GROUP) throw new Error(`${name}.${str(field, "name")} is a group, which only proto2 has`);
      const type = FIELD_TYPES[code];
      if (type === undefined) throw new Error(`${name}.${str(field, "name")} has unknown field type ${code}`);
      // A proto3 `optional` field sits in a synthetic oneof. It is a plain field with presence, which
      // the decoder gives every field, so it is not treated as a oneof.
      const oneofIndex = has(field, "oneof_index") && field["proto3_optional"] !== true ? int(field, "oneof_index") : null;
      const oneof = oneofIndex === null ? null : (oneofs[oneofIndex] ?? null);
      if (oneofIndex !== null && oneof === null) throw new Error(`${name}.${str(field, "name")} names oneof ${oneofIndex}, which is not declared`);
      const descriptorField: FieldDescriptor = {
        name: str(field, "name"),
        number: int(field, "number"),
        type,
        typeName: null,
        repeated: int(field, "label") === LABEL_REPEATED,
        oneof,
      };
      fields.push(descriptorField);
      pending.push({ field: descriptorField, reference: type === "message" || type === "enum" ? str(field, "type_name") : null, scope: name });
    }
    messageMap.set(name, { name, fields });
    for (const child of messages(descriptor, "nested_type")) addMessage(name, child);
    for (const child of messages(descriptor, "enum_type")) addEnum(name, child);
  }

  for (const bytes of files) {
    const file = decoder.decode("google.protobuf.FileDescriptorProto", bytes);
    const pkg = str(file, "package");
    for (const descriptor of messages(file, "message_type")) addMessage(pkg, descriptor);
    for (const descriptor of messages(file, "enum_type")) addEnum(pkg, descriptor);
  }

  for (const { field, reference, scope } of pending) {
    if (reference === null) continue;
    const known = field.type === "message" ? messageMap : enumMap;
    const resolved = resolveName(reference, scope, (candidate) => known.has(candidate));
    if (resolved === null) throw new Error(`${scope}.${field.name} refers to ${reference}, which none of the loaded files defines`);
    field.typeName = resolved;
  }
  return { messages: messageMap, enums: enumMap };
}

function qualify(scope: string, name: string): string {
  return scope === "" ? name : `${scope}.${name}`;
}

// Resolves a type reference made inside `scope` (a message's full name): a reference that starts
// with a dot is already full; otherwise the innermost scope that defines it wins.
export function resolveName(reference: string, scope: string, exists: (fullName: string) => boolean): string | null {
  if (reference.startsWith(".")) return exists(reference.slice(1)) ? reference.slice(1) : null;
  const parts = scope === "" ? [] : scope.split(".");
  for (let length = parts.length; length >= 0; length--) {
    const candidate = qualify(parts.slice(0, length).join("."), reference);
    if (exists(candidate)) return candidate;
  }
  return null;
}

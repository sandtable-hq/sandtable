// A stack manifest, `stacks/<id>.json` (PLAN.md section 10.4): one supported upstream version, with
// every upstream file a unit kind or layout reads pinned by checksum.

import { z } from "zod";

const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/, { error: "a sha256 checksum is 64 lowercase hex characters" });

export const StackManifestSchema = z.strictObject({
  id: z.string().min(1),
  splice: z.string().min(1),
  canton: z.string().min(1),
  damlSdk: z.string().min(1),
  // Upstream's stated minimum.
  minCompose: z.string().min(1),
  upstream: z.strictObject({
    // GitHub repository, release tag, and the folder inside it the files are read from.
    repository: z.string().min(1),
    tag: z.string().min(1),
    path: z.string().min(1),
  }),
  // Path relative to `upstream.path`.
  upstreamFiles: z.record(z.string(), z.strictObject({ sha256: sha256Hex, executable: z.boolean().optional() })),
  // The Admin API's .proto files (PLAN.md section 4, APIs; spike F19). They ship inside one of the
  // stack's images rather than in the upstream repository, so Sandtable copies them out of the
  // local copy of that image and verifies every file against its checksum before a client loads it.
  // Optional: a stack without it has no Admin API client.
  protos: z
    .strictObject({
      // The image that holds the files, as a full reference. It is never pulled for this: the files
      // are copied out of the copy a network already uses.
      image: z.string().min(1),
      // Absolute path of the folder inside the image.
      path: z.string().regex(/^\/./, { error: "the folder inside the image is an absolute path" }),
      // Path relative to `path`. Each top-level folder is an import root: imports in the files are
      // relative to one of them.
      files: z.record(z.string(), z.strictObject({ sha256: sha256Hex })),
    })
    .optional(),
});

export type StackManifest = z.infer<typeof StackManifestSchema>;

// Which capabilities a stack is qualified for, `stacks/<id>.qualification.json` (PLAN.md section 16).
export const CAPABILITIES = ["lifecycle", "recovery", "ledger", "permissions", "privacy", "hosting", "multiSync", "traffic"] as const;
export type Capability = (typeof CAPABILITIES)[number];

export const QualificationResultSchema = z.strictObject({
  passed: z.boolean(),
  at: z.iso.datetime({ offset: true }),
  // Docker, Compose, Node, and sandtable versions the suite ran with.
  tools: z.record(z.string(), z.string()),
  // Where the suite's own report is.
  report: z.string().optional(),
});

// A record holds results only for the capabilities whose suites have run, so its keys are partial.
export const QualificationSchema = z.strictObject({
  stack: z.string().min(1),
  results: z.partialRecord(z.enum(CAPABILITIES), QualificationResultSchema),
});

export type QualificationResult = z.infer<typeof QualificationResultSchema>;

export type Qualification = z.infer<typeof QualificationSchema>;

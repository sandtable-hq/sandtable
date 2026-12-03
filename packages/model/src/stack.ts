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
  // Where Sandtable's copy of the traffic cost formula comes from (PLAN.md section 17, "Keeping it
  // current"): the Canton repository and tag, and each source file with its checksum at that tag and
  // the lines the copy follows. A stack whose formula changed is a reviewed change to the copy and
  // to this. Optional: a stack without it is not qualified for traffic.
  trafficFormula: z
    .strictObject({
      repository: z.string().min(1),
      tag: z.string().min(1),
      files: z.record(z.string(), z.strictObject({ sha256: sha256Hex, lines: z.string().regex(/^\d+-\d+$/, { error: "lines are written as first-last" }) })),
    })
    .optional(),
});

export type StackManifest = z.infer<typeof StackManifestSchema>;

// A dated snapshot of a public Splice network's traffic fees and prices, `stacks/networks/<network>.json`
// (PLAN.md section 17, milestone M5, phase T2). Read from one of the network's Scans by
// `npm run traffic:snapshot`, or entered by hand with its source, and reviewed like any change.

// A Daml Decimal as Scan writes it, such as "16.67": text, so no digit is lost.
const decimal = z.string().regex(/^\d+(\.\d+)?$/, { error: "a decimal is written as digits, with a point and more digits after it if any" });

// AmuletRules' SynchronizerFeesConfig in effect when read (Splice's DecentralizedSynchronizer.daml).
export const TrafficFeesSchema = z.strictObject({
  // The free allowance: this many bytes per window, refilled as it is spent.
  burstAmount: z.number().int().nonnegative(),
  burstWindowSeconds: z.number().positive(),
  // USD per MB of extra traffic.
  extraTrafficPrice: decimal,
  // Each recipient adds this many ten-thousandths of an envelope's size to its cost.
  readVsWriteScalingFactor: z.number().int().nonnegative(),
  // The least extra traffic one purchase buys, in bytes.
  minTopupAmount: z.number().int().nonnegative(),
  // When the entry of AmuletRules' schedule this comes from took effect. Null: the schedule's
  // initial value.
  effectiveFrom: z.string().nullable(),
});
export type TrafficFees = z.infer<typeof TrafficFeesSchema>;

// The latest open mining round (Splice's Round.daml, OpenMiningRound).
export const TrafficRoundSchema = z.strictObject({
  number: z.number().int().nonnegative(),
  // USD per Canton Coin.
  amuletPrice: decimal,
  // USD per MB, when the round sets one: it then prices traffic instead of the extra traffic price.
  trafficPrice: decimal.nullable(),
  opensAt: z.string(),
});
export type TrafficRound = z.infer<typeof TrafficRoundSchema>;

export const TrafficSnapshotSchema = z.strictObject({
  // Such as "mainnet".
  network: z.string().regex(/^[a-z][a-z0-9-]*$/, { error: "a network is lowercase letters, digits, and hyphens" }),
  // When it was read or entered, RFC 3339.
  readAt: z.string().min(1),
  source: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("scan"), url: z.url() }),
    z.strictObject({ kind: z.literal("by-hand"), from: z.string().min(1) }),
  ]),
  fees: TrafficFeesSchema,
  round: TrafficRoundSchema,
  // How many SVs the DSO rules list: each runs a mediator, which T3's projection counts.
  svs: z.number().int().positive(),
  // What Scan does not publish, the synchronizer's own parameters, taken to be what Splice's SV app
  // sets (PLAN.md section 17, "Known gaps"), with why.
  assumed: z.strictObject({
    baseEventCost: z.number().int().nonnegative(),
    freeConfirmationResponses: z.boolean(),
    protocolVersion: z.number().int().positive().nullable(),
    why: z.string().min(1),
  }),
});
export type TrafficSnapshot = z.infer<typeof TrafficSnapshotSchema>;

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

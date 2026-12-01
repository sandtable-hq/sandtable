// The lock, `sandtable.lock.json` (PLAN.md sections 10.2 and 15): resolved inputs, committed next to
// the spec. The same spec and lock give the same topology, configuration, artifacts, and ports on
// any machine. Keys, party ids, and contract ids still differ every time.

import { z } from "zod";
import { APP_ID, UNIT_ID } from "./names.ts";

const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);
const imageDigest = z.string().regex(/^sha256:[0-9a-f]{64}$/);

export const LockSchema = z.strictObject({
  lockVersion: z.literal(1),
  // Sandtable version that wrote it.
  sandtable: z.string().min(1),
  stack: z.strictObject({
    id: z.string().min(1),
    // Checksum of the stack manifest, which pins every upstream file in turn.
    manifest: sha256Hex,
  }),
  // Image name to the digest pulled. Verified after a pull, enforced with --frozen.
  images: z.record(z.string(), imageDigest),
  // Unit id to its port block: ports start at portBase + 100 * block. Block 0 is the sv unit's.
  portBlocks: z.record(z.string().regex(UNIT_ID), z.number().int().nonnegative()),
  // DAR path, as the spec writes it, to its checksum and main package.
  dars: z.record(z.string(), z.strictObject({ sha256: sha256Hex, mainPackageId: z.string().min(1) })),
  // App id to the loopback port its gateway listens on (phase A2). Every app's port is in one port
  // block that no unit uses. Absent in a lock written before apps existed.
  apps: z.record(z.string().regex(APP_ID), z.strictObject({ port: z.number().int().min(1).max(65535) })).optional(),
});

export type Lock = z.infer<typeof LockSchema>;

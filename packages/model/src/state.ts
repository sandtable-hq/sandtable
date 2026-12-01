// State, `.sandtable/<network>/state.json` and `journal.jsonl` (PLAN.md sections 7.1 and 7.5): what
// Sandtable remembers. Not committed, owner-only, because it holds onboarding secrets.
// `state.json` is replaced atomically. `journal.jsonl` is append-only and written before the step
// it records begins.

import { z } from "zod";
import { PARTY_ALIAS, UNIT_ID } from "./names.ts";
import { RUN_INTENTS } from "./status.ts";

const unitId = z.string().regex(UNIT_ID);
const at = z.iso.datetime({ offset: true });

export const SeedEntryStateSchema = z.strictObject({
  status: z.enum(["done", "failed", "uncertain"]),
  // Fingerprint of the seed entry it was applied from, so an edited entry is seen as new.
  fingerprint: z.string(),
  at,
  detail: z.string().optional(),
});

export const UnitStateSchema = z.strictObject({
  // A new instance each time the unit is created: removing and re-adding the same id gives new keys.
  instanceId: z.string().min(1),
  kind: z.enum(["sv", "validator"]),
  intent: z.enum(RUN_INTENTS),
  // Port block: ports start at portBase + 100 * block. Kept while the unit exists, parked included.
  block: z.number().int().nonnegative(),
  // Issued by the SV, kept as issued and reused, never blanked: a changed value in the rendered
  // configuration would make Compose recreate the container (spike, F14).
  onboardingSecret: z.strictObject({ value: z.string().min(1), issuedAt: at }).optional(),
  // Learned from the node once it is up.
  identity: z.strictObject({ participantId: z.string().min(1), operatorParty: z.string().min(1).optional() }).optional(),
  // Alias to party id on this unit instance.
  parties: z.record(z.string().regex(PARTY_ALIAS), z.string().min(1)).default({}),
  // Seed entry key, such as "party:alice" or "dar:./app.dar", to how it went.
  seed: z.record(z.string(), SeedEntryStateSchema).default({}),
  // Set before the first deletion of an approved removal. A condemned instance is carried to
  // completion and no later spec revision revives it (PLAN.md section 7.4).
  condemned: z.strictObject({ at, operationId: z.string().min(1) }).optional(),
});

// A removed unit. Its license, topology transactions, and party hostings remain on the
// synchronizer, so views keep showing it as departed.
export const DepartedUnitSchema = z.strictObject({
  id: unitId,
  instanceId: z.string().min(1),
  kind: z.enum(["sv", "validator"]),
  participantId: z.string().min(1).optional(),
  removedAt: at,
});

export const NetworkStateSchema = z.strictObject({
  stateVersion: z.literal(1),
  // Generated when the network is first created. In every container's labels, so two checkouts of
  // the same spec are two networks, and resources of another instance are never touched.
  instanceId: z.string().min(1),
  createdAt: at,
  // The spec revision the running network was last brought to.
  appliedSpecRevision: z.string().nullable(),
  units: z.record(unitId, UnitStateSchema),
  departed: z.array(DepartedUnitSchema).default([]),
  // The configuration that last became ready, which is what a failed change rolls back to.
  ready: z.strictObject({ configHash: z.string().min(1), units: z.array(unitId), at }).nullable(),
});

export type SeedEntryState = z.infer<typeof SeedEntryStateSchema>;
export type UnitState = z.infer<typeof UnitStateSchema>;
export type DepartedUnit = z.infer<typeof DepartedUnitSchema>;
export type NetworkState = z.infer<typeof NetworkStateSchema>;

// One line of the journal. Resuming after a crash re-asks the system first: the journal is the
// authority only for what cannot be probed, such as whether a script finished.
const entry = { at, operationId: z.string().min(1) };

export const JournalEntrySchema = z.discriminatedUnion("event", [
  z.strictObject({ ...entry, event: z.literal("operation-started"), planId: z.string(), specRevision: z.string() }),
  z.strictObject({ ...entry, event: z.literal("approved"), planId: z.string(), steps: z.array(z.string()), specRevision: z.string() }),
  z.strictObject({ ...entry, event: z.literal("step-started"), stepId: z.string() }),
  z.strictObject({ ...entry, event: z.literal("step-finished"), stepId: z.string() }),
  z.strictObject({ ...entry, event: z.literal("step-failed"), stepId: z.string(), error: z.string() }),
  // Why: an approved removal, or a rollback after the unit, joining, crashed the hosts. Journals
  // written before the reason was recorded have none.
  z.strictObject({ ...entry, event: z.literal("condemned"), unit: unitId, instanceId: z.string(), reason: z.enum(["removal", "rollback"]).optional() }),
  z.strictObject({ ...entry, event: z.literal("rolled-back"), toConfigHash: z.string(), reason: z.string() }),
  z.strictObject({ ...entry, event: z.literal("operation-finished"), state: z.enum(["done", "failed", "cancelled"]) }),
]);

export type JournalEntry = z.infer<typeof JournalEntrySchema>;

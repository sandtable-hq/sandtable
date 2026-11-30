// Compile-time check that the provisional contracts and the UI kit agree on
// the shared vocabularies. If one side changes, `tsc -p apps/web` fails here.

import type { ObservedStatus as KitStatus, PlanStepState as KitStepState, StepClass as KitStepClass } from "@canton-workbench/ui";
import type { ObservedStatus, PlanStepState, StepClass } from "../provisional-contracts.ts";

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Assert<T extends true> = T;

export type VocabularyMatches = [Assert<Same<KitStatus, ObservedStatus>>, Assert<Same<KitStepClass, StepClass>>, Assert<Same<KitStepState, PlanStepState>>];

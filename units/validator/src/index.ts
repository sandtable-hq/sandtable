// @sandtable/unit-validator: the validator unit kind. One participant, one Splice validator
// app, and two databases, contributed as configuration blocks for shared processes. Which processes
// run it is the layout's choice; this package never refers to them.

import type { ConnectivityDirection, Contribution, ContributionInput, UnitAction, UnitKind, UnitSteps, ValidatorUnitSpec } from "@sandtable/model";
import {
  DATABASE_CONNECTIONS,
  MEMORY_MIB,
  databaseNames,
  participantAuthConf,
  participantConf,
  participantPoolSettings,
  secretVariable,
  validatorAppAuthConf,
  validatorAppConf,
} from "./config.ts";
import { connectivitySteps } from "./connectivity.ts";
import { validatorBindings, validatorPorts } from "./ports.ts";
import { probeValidator } from "./probe.ts";
import { seedSteps } from "./seed.ts";
import { joinSteps, leaveSteps } from "./steps.ts";

export function contributeValidator(input: ContributionInput<ValidatorUnitSpec>): Contribution {
  const id = input.unit.id;
  const ports = validatorPorts(input.portBase);
  const databases = databaseNames(id);
  return {
    canton: { conf: participantConf(id, ports), authConf: participantAuthConf(id) },
    splice: { conf: validatorAppConf(id, ports), authConf: validatorAppAuthConf(id) },
    databases: [databases.participant, databases.validatorApp],
    ports: validatorBindings(ports),
    // Without a secret the validator cannot onboard. The engine leaves such a unit out of the
    // running configuration until its prepare step has issued one.
    env: input.onboardingSecret === null ? {} : { [secretVariable(id)]: input.onboardingSecret },
    additionalConfig: { canton: participantPoolSettings(id), splice: [] },
    memoryMiB: MEMORY_MIB,
    databaseConnections: DATABASE_CONNECTIONS,
  };
}

export function validatorSteps(action: UnitAction, unit: ValidatorUnitSpec): UnitSteps {
  switch (action) {
    case "join":
      return joinSteps(unit.id);
    case "leave":
      return leaveSteps(unit.id);
    case "seed":
      // Seed runs once the validator has joined and its hosts run: it has nothing to prepare.
      return { prepare: [], settle: seedSteps(unit.id) };
  }
}

export const validatorKind: UnitKind<ValidatorUnitSpec> = {
  kind: "validator",
  contribute: contributeValidator,
  steps: validatorSteps,
  probe: probeValidator,
  // Offline: the participant is disconnected from its synchronizers; its hosts keep running.
  connectivity: (direction: ConnectivityDirection, unit: ValidatorUnitSpec) => connectivitySteps(direction, unit.id),
};

export { ADMIN_USER, AUDIENCE, READER_USER, databaseNames, secretVariable, validatorAppName } from "./config.ts";
export { VALIDATOR_OFFSETS, validatorPorts, type ValidatorPorts } from "./ports.ts";
export { departStep, issueSecretStep, readerUserStep, recordIdentityStep, waitReadyStep } from "./steps.ts";
export { connectivitySteps, disconnectStep, offlineInterrupts, reconnectStep } from "./connectivity.ts";
export {
  darFile,
  darFingerprint,
  darKey,
  darsOn,
  hostingKey,
  partiesOn,
  partyFingerprint,
  partyKey,
  seedDarsStep,
  seedHostingStep,
  seedPartiesStep,
  seedSteps,
  seedUsersStep,
  userFingerprint,
  userKey,
  usersOn,
} from "./seed.ts";

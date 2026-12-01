// The configuration a validator adds to the shared processes. Each block is modeled on upstream
// LocalNet's `app-user` role files and sets only what differs per node, on top of upstream's own base
// blocks `_participant` and `_validator_backend`. The spike ran these blocks with ten validators
// (spike findings F14 and F18).

import { partyHint } from "@sandtable/model";
import type { ValidatorPorts } from "./ports.ts";

// Upstream LocalNet's auth settings: tokens signed with the public secret "unsafe" for this audience,
// and `ledger-api-user` as an admin user on every participant (PLAN.md section 6.6).
export const AUDIENCE = "https://canton.network.global";
export const ADMIN_USER = "ledger-api-user";
// The user Sandtable reads whole participants with (PLAN.md section 8.2).
export const READER_USER = "st-reader";

// Database pools. A participant opens about max-connections plus the indexer's ingestion parallelism
// plus a few more. Upstream's defaults give a participant 41 connections, which makes Postgres the
// memory limit at about ten validators. These sizes worked with ten validators (spike, F18).
export const PARTICIPANT_POOL = 8;
export const INGESTION_PARALLELISM = 2;
export const VALIDATOR_APP_POOL = 8;

// Connections measured with these pools: 21 for a participant, 8 for its validator app (spike, F18).
export const DATABASE_CONNECTIONS = 21 + VALIDATOR_APP_POOL;

// Pre-flight's share of one validator: 0.3 GB on top of the SV and the shared processes (PLAN.md
// section 3).
export const MEMORY_MIB = 300;

export function databaseNames(id: string): { participant: string; validatorApp: string } {
  return { participant: `participant-${id}`, validatorApp: `validator-${id}` };
}

// The variable that carries the validator's onboarding secret. The secret reaches the process as a
// variable, so no mounted file holds it, and the block below refers to it by name.
export function secretVariable(id: string): string {
  return `SANDTABLE_ONBOARDING_SECRET_${id.toUpperCase().replace(/-/g, "_")}`;
}

// Name of the validator app node in the shared Splice process, following upstream's
// `app-user-validator_backend`.
export function validatorAppName(id: string): string {
  return `${id}-validator_backend`;
}

export function participantConf(id: string, ports: ValidatorPorts): string {
  return `canton.participants.${id} = \${_participant} {
  storage.config.properties.databaseName = "${databaseNames(id).participant}"
  monitoring.http-health-server.port = ${ports.httpHealth}
  monitoring.grpc-health-server.port = ${ports.grpcHealth}
  http-ledger-api.port = ${ports.jsonApi}
  admin-api.port = ${ports.adminApi}
  ledger-api.port = ${ports.ledgerApi}
}
`;
}

export function participantAuthConf(id: string): string {
  return `canton.participants.${id}.ledger-api {
  auth-services = [{
    type = unsafe-jwt-hmac-256
    target-audience = "${AUDIENCE}"
    secret = "unsafe"
  }]
  user-management-service.additional-admin-user-id = "${ADMIN_USER}"
}
`;
}

export function validatorAppConf(id: string, ports: ValidatorPorts): string {
  return `canton.validator-apps.${validatorAppName(id)} = \${_validator_backend} {
  onboarding.secret = \${?${secretVariable(id)}}
  storage.config.properties.databaseName = "${databaseNames(id).validatorApp}"
  storage.parameters.max-connections = ${VALIDATOR_APP_POOL}
  admin-api.port = ${ports.validatorApi}
  participant-client {
    admin-api.client-config.port = ${ports.adminApi}
    ledger-api.client-config.port = ${ports.ledgerApi}
  }
  validator-party-hint = "${partyHint(id)}"
  canton-identifier-config.participant = "${id}"
  domains.global.buy-extra-traffic {
    min-topup-interval = \${MIN_TRAFFIC_TOPUP_INTERVAL}
    target-throughput = \${TARGET_TRAFFIC_THROUGHPUT}
  }
}
`;
}

export function validatorAppAuthConf(id: string): string {
  return `canton.validator-apps.${validatorAppName(id)} {
  participant-client {
    ledger-api.auth-config = {
      type = "self-signed"
      user = "${ADMIN_USER}"
      audience = "${AUDIENCE}"
      secret = "unsafe"
    }
    admin-api.auth-config.type = "none"
  }
  auth = {
    algorithm = "hs-256-unsafe"
    audience = "${AUDIENCE}"
    secret = "unsafe"
  }
  ledger-api-user = "${ADMIN_USER}"
  validator-wallet-users.0 = "${id}"
}
`;
}

// The participant's pool sizes (spike, E14), read after the main configuration. The key for the
// indexer was read from the Canton jar of the pinned stack: Canton's documentation names a key that
// does not exist in that version, and a wrong key stops the whole shared process (spike, F18).
export function participantPoolSettings(id: string): string[] {
  return [
    `canton.participants.${id}.storage.parameters.max-connections = ${PARTICIPANT_POOL}`,
    `canton.participants.${id}.parameters.ledger-api-server.indexer.ingestion-parallelism = ${INGESTION_PARALLELISM}`,
  ];
}

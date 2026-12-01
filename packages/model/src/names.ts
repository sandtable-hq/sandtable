// Names Sandtable turns into Compose project names, container names, host names, database
// names, and Canton node names (PLAN.md sections 6.2 and 10.1). The limits keep
// `st-<network>-<unit>-...` within a 63-character host name.

export const NETWORK_NAME = /^[a-z][a-z0-9-]{0,15}$/;
export const NETWORK_NAME_RULE = "1 to 16 lowercase letters, digits, or hyphens, starting with a letter";

export const UNIT_ID = /^[a-z][a-z0-9-]{0,19}$/;
export const UNIT_ID_RULE = "1 to 20 lowercase letters, digits, or hyphens, starting with a letter";

// Names upstream's own files give nodes inside the shared processes. A validator may not take one.
export const RESERVED_VALIDATOR_IDS: readonly string[] = [
  "sv",
  "app-provider",
  "app-user",
  "sequencer",
  "mediator",
  "app-sequencer",
  "app-mediator",
  "participant",
];

// How a party is named in the spec, the UI, and script inputs. Its id on the ledger is resolved per unit.
export const PARTY_ALIAS = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
export const PARTY_ALIAS_RULE = "1 to 64 letters, digits, underscores, or hyphens, starting with a letter";

// Ledger API user ids: Canton's allowed characters, lowercase.
export const USER_ID = /^[a-z0-9@^$.!`\-#+'~_|:]{1,128}$/;
export const USER_ID_RULE = "1 to 128 lowercase letters, digits, or the characters @^$.!`-#+'~_|:";

// Users Sandtable uses on every participant. ADMIN_USER is upstream's participant admin user.
// READER_USER reads as any party, for participant-wide views (PLAN.md section 8.2); Sandtable
// creates it when a unit joins.
export const ADMIN_USER = "ledger-api-user";
export const READER_USER = "st-reader";
export const SANDTABLE_USERS: readonly string[] = [ADMIN_USER, READER_USER];

// Upstream requires a validator's party hint to be <organization>-<function>-<number>, with
// alphanumeric parts. A hint that breaks it stops the whole shared Splice process (spike, F13).
export const PARTY_HINT = /^[A-Za-z0-9]+-[A-Za-z0-9]+-\d+$/;

export function partyHint(validatorId: string): string {
  return `st-${validatorId.replace(/-/g, "")}-1`;
}

// The hint a party declared with an alias is allocated with, by the seed and from the UI alike, so
// both find the same party. Every valid alias is a valid Canton party hint.
export function partyHintForAlias(alias: string): string {
  return alias;
}

// Ports: each unit gets a block of 100 from the network's port base. Blocks must stay below the
// operating system's ephemeral range.
export const PORT_BLOCK_SIZE = 100;
export const EPHEMERAL_PORT_START = 49152;
export const MIN_PORT_BASE = 10000;

// An app's id (PLAN.md section 18, phase A2): the same rule as a unit id. Apps and units have ids of
// their own: an app may share an id with a unit.
export const APP_ID = UNIT_ID;
export const APP_ID_RULE = UNIT_ID_RULE;

// The connection contract (PLAN.md section 18, phase A1): what an application needs to talk to the
// network. `GET /api/env` serves it, `sandtable env` prints it, and the daemon keeps it in
// `.sandtable/<network>/env.json` (owner-only) whenever it changes.
//
// It has a public part and secrets, kept apart in the types so a later consumer, such as the app
// gateway, can hand out the public part alone:
//   PublicEnv  the network, the token audience, and per unit its kind, endpoints, parties by alias,
//              and the ledger users the spec seeds on it. No secrets.
//   Env        the public part plus each unit's admin token.
//
// `version` changes only when a field changes meaning or goes away. A field added within a version
// is ignored by clients that do not know it: the schemas below drop unknown fields.
//
// Tokens are signed with upstream's public "unsafe" secret (PLAN.md section 6.6), so they separate
// users from each other and keep nobody out.

import { z } from "zod";
import { ENDPOINT_NAMES, EndpointSchema, type Endpoint } from "./network.ts";
import { UNIT_ID, USER_ID, USER_ID_RULE, UNIT_ID_RULE } from "./names.ts";
import { UNIT_KINDS, type UnitKindName } from "./status.ts";

export const ENV_VERSION = 1;

export interface PublicEnvUnit {
  id: string;
  kind: UnitKindName;
  // On 127.0.0.1. ENDPOINT_NAMES names them: `json-api` and `ledger-api` are the Ledger API.
  endpoints: Endpoint[];
  // Alias, as the spec's seed names it, to the party id it resolved to on this unit instance.
  // Party ids differ on every network, so an application reads them from here.
  parties: Record<string, string>;
  // Ledger API user ids the spec's seed creates on this unit, in spec order. Users made outside the
  // spec are not listed. A token for any user can be minted with `POST /api/tokens`.
  users: string[];
}

export interface PublicEnv {
  version: typeof ENV_VERSION;
  network: string;
  // The `aud` claim every Ledger API token of this network carries.
  audience: string;
  // Every unit state knows, in spec order: units the spec names that have not been created yet are
  // left out.
  units: PublicEnvUnit[];
}

export interface EnvUnit extends PublicEnvUnit {
  // A Ledger API token for ADMIN_USER, upstream's participant admin user, on this unit.
  adminToken: string;
}

export interface Env extends Omit<PublicEnv, "units"> {
  units: EnvUnit[];
}

// Run-time schemas, so a client checks what it reads (model.test.ts checks they match the
// interfaces). Unknown fields are dropped; a version other than ENV_VERSION is refused.
const PublicEnvUnitShape = {
  id: z.string(),
  kind: z.enum(UNIT_KINDS),
  endpoints: z.array(EndpointSchema),
  parties: z.record(z.string(), z.string()),
  users: z.array(z.string()),
};

export const PublicEnvSchema = z.object({
  version: z.literal(ENV_VERSION),
  network: z.string(),
  audience: z.string(),
  units: z.array(z.object(PublicEnvUnitShape)),
});

export const EnvSchema = z.object({
  version: z.literal(ENV_VERSION),
  network: z.string(),
  audience: z.string(),
  units: z.array(z.object({ ...PublicEnvUnitShape, adminToken: z.string() })),
});

// The public part of an env: the same, without any secret.
export function publicEnv(env: PublicEnv | Env): PublicEnv {
  return {
    version: env.version,
    network: env.network,
    audience: env.audience,
    units: env.units.map((unit) => ({
      id: unit.id,
      kind: unit.kind,
      endpoints: unit.endpoints.map((endpoint) => ({ ...endpoint })),
      parties: { ...unit.parties },
      users: [...unit.users],
    })),
  };
}

// The unit's admin token, when the env carries secrets. Null for a public env.
export function adminTokenOf(unit: PublicEnvUnit | EnvUnit): string | null {
  const token = (unit as Partial<EnvUnit>).adminToken;
  return typeof token === "string" ? token : null;
}

// Whether a unit hosts a participant, so a Ledger API token means something on it: it publishes the
// JSON or the gRPC Ledger API.
export function hostsLedgerApi(unit: Pick<PublicEnvUnit, "endpoints">): boolean {
  return unit.endpoints.some((endpoint) => endpoint.name === ENDPOINT_NAMES.jsonApi || endpoint.name === ENDPOINT_NAMES.ledgerApi);
}

// `POST /api/tokens`: a Ledger API token for one user on one unit. It hands out that user's rights,
// so only the person's session and agents with operate access may ask for one.
export const TokenRequestSchema = z.strictObject({
  unit: z.string().regex(UNIT_ID, { error: `a unit id is ${UNIT_ID_RULE}` }),
  user: z.string().regex(USER_ID, { error: `a user id is ${USER_ID_RULE}` }),
});
export type TokenRequest = z.infer<typeof TokenRequestSchema>;

export interface LedgerToken {
  unit: string;
  user: string;
  audience: string;
  // An HS256 JWT whose `sub` is the user and whose `aud` is the audience. No expiry.
  token: string;
}

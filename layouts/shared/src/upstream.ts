// What the shared layout relies on in upstream LocalNet's files, which it uses unmodified. Each value
// is read from the files pinned by the stack manifest. `stack-bump` diffs those files, so a change
// upstream shows up there.

import { ENDPOINT_NAMES } from "@sandtable/model";

// The processes that run nodes. Each is one service of upstream's compose.yaml.
export const HOSTS = ["postgres", "canton", "splice"] as const;
export type HostName = (typeof HOSTS)[number];

// Every service upstream's compose.yaml runs with only the `sv` profile on. The overlay names each
// of them, so each gets a container name of this network's own.
export const SERVICES = ["postgres", "canton", "splice", "nginx", "sv-web-ui", "scan-web-ui", "wallet-web-ui-sv"] as const;
export type ServiceName = (typeof SERVICES)[number];

// The only profile the shared layout starts. Upstream's two validator roles, `app-provider` and
// `app-user`, are switched off with their own variables, and every validator is generated instead.
export const PROFILES = ["sv"];

// Which service publishes an endpoint, by its name. Names beyond `ENDPOINT_NAMES` are the SV's
// synchronizer and web endpoints, which the model does not name yet.
export const ENDPOINT_SERVICE: Readonly<Record<string, "canton" | "splice" | "nginx">> = {
  [ENDPOINT_NAMES.jsonApi]: "canton",
  [ENDPOINT_NAMES.ledgerApi]: "canton",
  [ENDPOINT_NAMES.adminApi]: "canton",
  "sequencer-public-api": "canton",
  "sequencer-admin-api": "canton",
  "mediator-admin-api": "canton",
  [ENDPOINT_NAMES.validatorApi]: "splice",
  [ENDPOINT_NAMES.svApi]: "splice",
  [ENDPOINT_NAMES.scanApi]: "splice",
  "web-ui": "nginx",
};

// Where the generated configuration is mounted: the include slot of upstream's `app-user` role
// (localnet/conf/canton/app.conf and localnet/conf/splice/app.conf include
// /app/app-user/on/app.conf and app-auth.conf). With that role off, upstream mounts its own files at
// /app/app-user/off, so the slot is free.
export const INCLUDE_SLOT = "/app/app-user/on";

// Node names upstream's own role files define in the shared processes. A unit may not define them.
export const UPSTREAM_NODE_NAMES: readonly string[] = [
  "canton.participants.sv",
  "canton.participants.app-user",
  "canton.participants.app-provider",
  "canton.sequencers.sequencer",
  "canton.mediators.mediator",
  "canton.sequencers.app-sequencer",
  "canton.mediators.app-mediator",
  "canton.validator-apps.sv-validator_backend",
  "canton.validator-apps.app-user-validator_backend",
  "canton.validator-apps.app-provider-validator_backend",
  "canton.scan-apps.scan-app",
  "canton.sv-apps.sv",
];

// Databases upstream creates when Postgres first starts (localnet/env/postgres.env), and Postgres's
// own. A unit may neither create nor drop them.
export const UPSTREAM_DATABASES: readonly string[] = [
  "participant-app-provider",
  "validator-app-provider",
  "participant-app-user",
  "validator-app-user",
  "participant-sv",
  "validator-sv",
  "sequencer",
  "mediator",
  "scan",
  "sv",
  "app-sequencer",
  "app-mediator",
  "postgres",
  "template0",
  "template1",
];

// Ports upstream's base blocks and sv role listen on inside the shared processes without publishing
// them: health servers and the base blocks' defaults. A unit must not listen on them.
export const UPSTREAM_INTERNAL_PORTS: Readonly<Record<"canton" | "splice" | "nginx", readonly number[]>> = {
  canton: [4900, 4961, 5001, 5002, 5061, 5062, 7000, 7575],
  splice: [5003],
  nginx: [],
};

// `max_connections` in upstream's command line for Postgres (localnet/compose.yaml).
export const POSTGRES_MAX_CONNECTIONS = 1000;

// Postgres's superuser, upstream's default DB_USER (localnet/env/common.env).
export const DB_USER = "cnadmin";

// Upstream's compose.yaml requires PARTY_HINT to be set and checks its form. Only the validator roles
// read it, and both are off, so any valid hint does.
export const UNUSED_PARTY_HINT = "st-localnet-1";

// The upstream files the shared layout reads or mounts, relative to the stack's upstream folder. Each
// must be pinned by the stack manifest.
export const UPSTREAM_FILES: readonly string[] = [
  "localnet/compose.yaml",
  "localnet/resource-constraints.yaml",
  "localnet/compose.env",
  "localnet/env/common.env",
  "localnet/env/postgres.env",
  "localnet/env/splice.env",
  "localnet/env/sv-auth-on.env",
  "localnet/conf/canton/app.conf",
  "localnet/conf/canton/sv/app.conf",
  "localnet/conf/canton/sv/app-auth.conf",
  "localnet/conf/splice/app.conf",
  "localnet/conf/splice/sv/app.conf",
  "localnet/conf/splice/sv/app-auth.conf",
  "localnet/conf/nginx/nginx.conf",
  "localnet/conf/nginx/sv.conf",
  "localnet/docker/canton/health-check.sh",
  "localnet/docker/splice/health-check.sh",
  "localnet/docker/postgres/postgres-entrypoint.sh",
];

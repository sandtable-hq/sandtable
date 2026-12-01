// Where a validator listens (PLAN.md section 6.5). Each unit owns a block of 100 ports. A validator
// listens inside its shared processes on the same numbers it is published on, so its configuration
// and its endpoints agree.

import { ENDPOINT_NAMES, PORT_BLOCK_SIZE, type Endpoint, type NetworkSpec, type PortBinding } from "@sandtable/model";

// Offsets inside the unit's block. The health servers are not published, but they listen in the
// same process as every other node, so they need numbers of their own.
export const VALIDATOR_OFFSETS = {
  httpHealth: 0,
  ledgerApi: 1,
  adminApi: 2,
  validatorApi: 3,
  grpcHealth: 61,
  jsonApi: 75,
} as const;

export type ValidatorPorts = { [K in keyof typeof VALIDATOR_OFFSETS]: number };

export function validatorPorts(portBase: number): ValidatorPorts {
  return {
    httpHealth: portBase + VALIDATOR_OFFSETS.httpHealth,
    ledgerApi: portBase + VALIDATOR_OFFSETS.ledgerApi,
    adminApi: portBase + VALIDATOR_OFFSETS.adminApi,
    validatorApi: portBase + VALIDATOR_OFFSETS.validatorApi,
    grpcHealth: portBase + VALIDATOR_OFFSETS.grpcHealth,
    jsonApi: portBase + VALIDATOR_OFFSETS.jsonApi,
  };
}

// The published endpoints, in the order the shared layout lists them.
export function validatorBindings(ports: ValidatorPorts): PortBinding[] {
  const bind = (name: string, port: number, protocol: PortBinding["protocol"], auth: PortBinding["auth"]): PortBinding => ({
    name,
    host: port,
    container: port,
    protocol,
    auth,
  });
  return [
    bind(ENDPOINT_NAMES.ledgerApi, ports.ledgerApi, "grpc", "token"),
    // The Admin API has no auth in any layout (PLAN.md section 6.6).
    bind(ENDPOINT_NAMES.adminApi, ports.adminApi, "grpc", "none"),
    bind(ENDPOINT_NAMES.validatorApi, ports.validatorApi, "http", "token"),
    bind(ENDPOINT_NAMES.jsonApi, ports.jsonApi, "http", "token"),
  ];
}

// First port of the block a unit holds in state.
export function blockBase(spec: NetworkSpec, block: number): number {
  return spec.runtime.portBase + PORT_BLOCK_SIZE * block;
}

export function endpointsOf(bindings: PortBinding[]): Endpoint[] {
  return bindings.map((binding) => ({
    name: binding.name,
    address: binding.protocol === "http" ? `http://127.0.0.1:${binding.host}` : `127.0.0.1:${binding.host}`,
    protocol: binding.protocol,
    auth: binding.auth,
  }));
}

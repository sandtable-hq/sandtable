// Where the SV's nodes listen and where they are published (PLAN.md section 6.5). Upstream LocalNet's
// own `sv` role files configure the SV, unmodified, so its nodes listen on upstream's numbers inside
// their processes. Each is published at its offset in the SV's block, block 0.

import { ENDPOINT_NAMES, PORT_BLOCK_SIZE, type Endpoint, type NetworkSpec, type PortBinding } from "@sandtable/model";

// Endpoints only the SV publishes, named in the model's ENDPOINT_NAMES. The spike published them,
// and the Admin API work in M3 reads the synchronizer through them.
export const SV_EXTRA_ENDPOINT_NAMES = {
  sequencerPublicApi: ENDPOINT_NAMES.sequencerPublicApi,
  sequencerAdminApi: ENDPOINT_NAMES.sequencerAdminApi,
  mediatorAdminApi: ENDPOINT_NAMES.mediatorAdminApi,
  // Upstream's web server for the SV, Scan, and SV wallet UIs, routed by host name (sv.localhost and
  // so on).
  webUi: ENDPOINT_NAMES.webUi,
} as const;

interface SvEndpoint {
  name: string;
  offset: number;
  // The port upstream's sv role listens on (localnet/conf/*/sv/app.conf, localnet/env/common.env).
  upstream: number;
  protocol: PortBinding["protocol"];
  auth: PortBinding["auth"];
}

// In the order the shared layout lists them.
export const SV_ENDPOINTS: readonly SvEndpoint[] = [
  { name: ENDPOINT_NAMES.ledgerApi, offset: 1, upstream: 4901, protocol: "grpc", auth: "token" },
  { name: ENDPOINT_NAMES.adminApi, offset: 2, upstream: 4902, protocol: "grpc", auth: "none" },
  { name: ENDPOINT_NAMES.jsonApi, offset: 75, upstream: 4975, protocol: "http", auth: "token" },
  { name: SV_EXTRA_ENDPOINT_NAMES.sequencerPublicApi, offset: 8, upstream: 5008, protocol: "grpc", auth: "none" },
  { name: SV_EXTRA_ENDPOINT_NAMES.sequencerAdminApi, offset: 9, upstream: 5009, protocol: "grpc", auth: "none" },
  { name: SV_EXTRA_ENDPOINT_NAMES.mediatorAdminApi, offset: 7, upstream: 5007, protocol: "grpc", auth: "none" },
  { name: ENDPOINT_NAMES.scanApi, offset: 12, upstream: 5012, protocol: "http", auth: "none" },
  { name: ENDPOINT_NAMES.svApi, offset: 14, upstream: 5014, protocol: "http", auth: "token" },
  { name: ENDPOINT_NAMES.validatorApi, offset: 3, upstream: 4903, protocol: "http", auth: "token" },
  { name: SV_EXTRA_ENDPOINT_NAMES.webUi, offset: 80, upstream: 4000, protocol: "http", auth: "none" },
];

export function svBindings(portBase: number): PortBinding[] {
  return SV_ENDPOINTS.map((endpoint) => ({
    name: endpoint.name,
    host: portBase + endpoint.offset,
    container: endpoint.upstream,
    protocol: endpoint.protocol,
    auth: endpoint.auth,
  }));
}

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

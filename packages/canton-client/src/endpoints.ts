// Finding a unit's APIs. A unit kind publishes its endpoints under the names in ENDPOINT_NAMES, with
// an HTTP endpoint's address being the URL its server listens at, such as http://127.0.0.1:21175.
// The client appends each API's paths to that address.

import { NodeError, type Endpoint, type EndpointName } from "@sandtable/model";

export type EndpointsOf = (unit: string) => readonly Endpoint[];

// The address of one of a unit's HTTP endpoints. Looked up on every request, so a unit that moves
// to another port block is followed. Throws NodeError "unreachable" with code NO_ENDPOINT when the
// unit publishes no such endpoint, because a reader must then report unknown.
export function addressOf(endpoints: EndpointsOf, unit: string, name: EndpointName): string {
  let published: readonly Endpoint[];
  try {
    published = endpoints(unit);
  } catch (error) {
    throw new NodeError("unreachable", `no endpoints for unit "${unit}": ${error instanceof Error ? error.message : String(error)}`, "NO_ENDPOINT");
  }
  const endpoint = published.find((candidate) => candidate.name === name);
  if (!endpoint) throw new NodeError("unreachable", `unit "${unit}" publishes no ${name} endpoint`, "NO_ENDPOINT");
  if (endpoint.protocol !== "http" || !URL.canParse(endpoint.address)) {
    throw new NodeError("protocol", `unit "${unit}" publishes ${name} at "${endpoint.address}", which is not an HTTP URL`, "BAD_ENDPOINT");
  }
  return endpoint.address;
}

// The base URL of a Splice API, such as http://127.0.0.1:21103/api/validator. An address that
// already ends with the API's prefix is used as it is.
export function withPrefix(address: string, prefix: string): string {
  const trimmed = address.replace(/\/+$/, "");
  return trimmed.endsWith(prefix) ? trimmed : `${trimmed}${prefix}`;
}

// The address of one of a unit's gRPC endpoints, host:port, for the Admin API. Its channels are
// insecure, because the Admin API has no auth and is published on loopback only (PLAN.md section
// 6.6), so an address on any other host is refused with NodeError "protocol", code BAD_ENDPOINT. A
// unit without the endpoint fails as addressOf does, with code NO_ENDPOINT.
export function grpcAddressOf(endpoints: EndpointsOf, unit: string, name: EndpointName): string {
  let published: readonly Endpoint[];
  try {
    published = endpoints(unit);
  } catch (error) {
    throw new NodeError("unreachable", `no endpoints for unit "${unit}": ${error instanceof Error ? error.message : String(error)}`, "NO_ENDPOINT");
  }
  const endpoint = published.find((candidate) => candidate.name === name);
  if (!endpoint) throw new NodeError("unreachable", `unit "${unit}" publishes no ${name} endpoint`, "NO_ENDPOINT");
  const match = /^(127\.0\.0\.1|localhost|\[::1\]):(\d{1,5})$/.exec(endpoint.address);
  const port = match === null ? NaN : Number(match[2]);
  if (endpoint.protocol !== "grpc" || match === null || port < 1 || port > 65535) {
    throw new NodeError(
      "protocol",
      `unit "${unit}" publishes ${name} at "${endpoint.address}" over ${endpoint.protocol}; the Admin API is reached over gRPC on a loopback host:port only`,
      "BAD_ENDPOINT",
    );
  }
  return endpoint.address;
}

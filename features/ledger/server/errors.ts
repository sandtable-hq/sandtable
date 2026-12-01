// Errors the ledger routes throw: the model's RouteError, which the daemon turns into the model's
// ApiErrorBody with the code's status from API_ERROR_STATUS.

import { NodeError, RouteError } from "@sandtable/model";
import { isPrunedError } from "./collector.ts";

export { RouteError };

// Turns a failed node read into a route error. A node that refuses the reader user is reported as
// node-unreachable, not unauthorized: "unauthorized" is about the session token, and the web app
// treats it as a signed-out session.
export function nodeFailure(error: unknown, unit: string, what: string): RouteError {
  if (error instanceof RouteError) return error;
  if (!(error instanceof NodeError)) {
    return new RouteError("internal", `${what} on ${unit} failed: ${error instanceof Error ? error.message : String(error)}`, { unit });
  }
  const details = { unit, reason: error.reason, code: error.code };
  if (isPrunedError(error)) return new RouteError("invalid-request", `${what} on ${unit} asked for history the node has pruned: ${error.message}`, details);
  switch (error.reason) {
    case "unreachable":
      return new RouteError("node-unreachable", `${unit} could not be reached for ${what}: ${error.message}`, details);
    case "unauthorized":
      return new RouteError("node-unreachable", `${unit} refused Sandtable's reader user for ${what}: ${error.message}`, details);
    case "not-found":
      return new RouteError("not-found", `${what} on ${unit}: ${error.message}`, details);
    case "rejected":
    case "conflict":
      return new RouteError("invalid-request", `${unit} rejected ${what}: ${error.message}`, details);
    case "protocol":
      return new RouteError("internal", `${unit} answered ${what} with something Sandtable could not read: ${error.message}`, details);
  }
}

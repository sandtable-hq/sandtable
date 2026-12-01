// Reaching the daemon. The CLI never changes a network itself (PLAN.md section 7.4): it finds the
// daemon for the project's network in .sandtable/<network>/daemon.json and calls its API with the
// session token.

import { daemonCommand } from "@sandtable/install";
import { NETWORK_NAME, TOKEN_HEADER, tokenHeaderValue, type ApiErrorBody, type HttpMethod } from "@sandtable/model";
import { networkPaths, projectPaths, readDaemonInfo, readTextIfExists, type DaemonInfo } from "@sandtable/store";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

// A failure to report to the user, with the exit code to end with.
export class CliError extends Error {
  readonly exitCode: number;
  constructor(message: string, exitCode = 1) {
    super(message);
    this.name = "CliError";
    this.exitCode = exitCode;
  }
}

// The daemon answered with an error body.
export class ApiFailure extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  constructor(status: number, code: string, message: string, details: unknown) {
    super(message);
    this.name = "ApiFailure";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface DaemonClient {
  info: DaemonInfo;
  call<T>(method: HttpMethod, path: string, body?: unknown): Promise<T>;
}

// The network name, read from the spec. A spec with problems still names its network when the name
// itself is fine.
async function networkName(path: string, root: string): Promise<string> {
  const text = await readTextIfExists(path);
  if (text === null) throw new CliError(`no spec at ${path}. Use --root to name the project directory, or --spec the spec file in ${root}`);
  let name: unknown;
  try {
    name = (JSON.parse(text) as { name?: unknown }).name;
  } catch {
    throw new CliError(`${path} is not JSON`);
  }
  if (typeof name !== "string" || !NETWORK_NAME.test(name)) throw new CliError(`${path} does not name a network`);
  return name;
}

// `spec` is the spec file when it is not <root>/sandtable.json.
export async function connect(root: string, fetchImpl: FetchLike, spec?: string): Promise<DaemonClient> {
  const name = await networkName(spec ?? projectPaths(root).spec, root);
  const file = networkPaths(root, name).daemon;
  let info: DaemonInfo | null;
  try {
    info = await readDaemonInfo(file);
  } catch (error) {
    throw new CliError(`${file} cannot be read: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (info === null) {
    throw new CliError(
      `no daemon is running for network ${name}. Start one with:\n  sandtable daemon --root ${root}\nor, with this Node:\n  ${daemonCommand(root)}`,
    );
  }
  const daemon = info;
  return {
    info: daemon,
    async call<T>(method: HttpMethod, path: string, body?: unknown): Promise<T> {
      let response: Response;
      try {
        response = await fetchImpl(`${daemon.url}${path}`, {
          method,
          headers: {
            [TOKEN_HEADER]: tokenHeaderValue(daemon.token),
            Accept: "application/json",
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      } catch (error) {
        throw new CliError(
          `the daemon for network ${name} at ${daemon.url} does not answer (${error instanceof Error ? error.message : String(error)}). It may have stopped; start it again`,
        );
      }
      const text = await response.text();
      let parsed: unknown = null;
      if (text !== "") {
        try {
          parsed = JSON.parse(text);
        } catch {
          throw new CliError(`the daemon answered ${response.status} with something that is not JSON`);
        }
      }
      if (!response.ok) {
        const error = (parsed as Partial<ApiErrorBody> | null)?.error;
        throw new ApiFailure(response.status, error?.code ?? "internal", error?.message ?? `the daemon answered ${response.status}`, error?.details);
      }
      return parsed as T;
    },
  };
}

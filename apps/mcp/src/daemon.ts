// Reaching the daemon as an agent: its port from .sandtable/<network>/daemon.json, read again on
// every call so a restarted daemon is found, and the agent's own token, never the session token
// that file also holds.

import { daemonCommand } from "@sandtable/install";
import { NETWORK_NAME, TOKEN_HEADER, tokenHeaderValue, type ApiErrorBody, type HttpMethod } from "@sandtable/model";
import { networkPaths, projectPaths, readDaemonInfo, readTextIfExists } from "@sandtable/store";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface Project {
  // The project directory: the folder of sandtable.json and .sandtable/.
  root: string;
  // The network's name. Read from the spec when not given.
  network?: string | undefined;
  // The spec file, when it is not <root>/sandtable.json.
  spec?: string | undefined;
}

// The daemon cannot be reached, or answered in a way that is not the API's.
export class DaemonUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DaemonUnavailable";
  }
}

// The daemon answered with an error body.
export class DaemonRefused extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  constructor(status: number, code: string, message: string, details: unknown) {
    super(message);
    this.name = "DaemonRefused";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

// How long a call may take before the agent is told the daemon does not answer. Plans run in the
// background, so even a change answers quickly; reads of a busy node take longest.
export const CALL_TIMEOUT_MS = 120_000;

export interface AgentClient {
  readonly project: Project;
  call<T>(method: HttpMethod, path: string, body?: unknown, options?: { timeoutMs?: number }): Promise<T>;
}

async function networkOf(project: Project): Promise<string> {
  if (project.network !== undefined) return project.network;
  const path = project.spec ?? projectPaths(project.root).spec;
  const text = await readTextIfExists(path).catch(() => null);
  if (text === null) throw new DaemonUnavailable(`There is no spec at ${path}. Start the MCP server with --root naming the project directory.`);
  let name: unknown;
  try {
    name = (JSON.parse(text) as { name?: unknown }).name;
  } catch {
    throw new DaemonUnavailable(`${path} is not JSON, so the network's name is not known.`);
  }
  if (typeof name !== "string" || !NETWORK_NAME.test(name)) throw new DaemonUnavailable(`${path} does not name a network.`);
  return name;
}

export function agentClient(project: Project, token: string, fetchImpl: FetchLike = (url, init) => fetch(url, init)): AgentClient {
  return {
    project,
    async call<T>(method: HttpMethod, path: string, body?: unknown, options: { timeoutMs?: number } = {}): Promise<T> {
      const network = await networkOf(project);
      const file = networkPaths(project.root, network).daemon;
      const info = await readDaemonInfo(file).catch((error: unknown) => {
        throw new DaemonUnavailable(`${file} cannot be read: ${error instanceof Error ? error.message : String(error)}`);
      });
      if (info === null)
        throw new DaemonUnavailable(
          `No Sandtable daemon is running for network ${network} in ${project.root}. Ask the person to start it with: sandtable daemon --root ${project.root} (or: ${daemonCommand(project.root)})`,
        );
      let response: Response;
      try {
        response = await fetchImpl(`${info.url}${path}`, {
          method,
          headers: {
            [TOKEN_HEADER]: tokenHeaderValue(token),
            Accept: "application/json",
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(options.timeoutMs ?? CALL_TIMEOUT_MS),
        });
      } catch (error) {
        if (error instanceof Error && error.name === "TimeoutError")
          throw new DaemonUnavailable(
            `The daemon for network ${network} at ${info.url} did not answer ${method} ${path} within ${Math.round((options.timeoutMs ?? CALL_TIMEOUT_MS) / 1000)} seconds.`,
          );
        throw new DaemonUnavailable(
          `The daemon for network ${network} at ${info.url} does not answer (${error instanceof Error ? error.message : String(error)}). It may have stopped: ask the person to start it again.`,
        );
      }
      const text = await response.text();
      let parsed: unknown = null;
      if (text !== "") {
        try {
          parsed = JSON.parse(text);
        } catch {
          throw new DaemonUnavailable(`The daemon answered ${response.status} with something that is not JSON.`);
        }
      }
      if (!response.ok) {
        const error = (parsed as Partial<ApiErrorBody> | null)?.error;
        throw new DaemonRefused(response.status, error?.code ?? "internal", error?.message ?? `The daemon answered ${response.status}.`, error?.details);
      }
      return parsed as T;
    },
  };
}

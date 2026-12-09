// Sandtable as an MCP ToolServer: the tools an agent's access allows, run against the daemon
// with the agent's token. A tool that fails answers why, as text the model reads, so it can tell the
// person or try again. Without a client, it serves the documentation tools alone (`--docs-only`):
// no network, daemon, or token, for someone learning Sandtable with an agent.

import { callerMay, coreRoutes, type Caller } from "@sandtable/model";
import { DaemonRefused, DaemonUnavailable, type AgentClient } from "./daemon.ts";
import { ERROR, ProtocolError, type ServerInfo, type ToolResult, type ToolServer } from "./protocol.ts";
import { ArgumentError, type Tool } from "./tools.ts";

// A long answer is cut, so one call cannot fill the model's context.
export const MAX_ANSWER_CHARS = 100_000;
// How long the agent's access, as the daemon last said, is trusted for the tools list, and how long
// asking may take: the handshake waits for it.
const CALLER_TTL_MS = 10_000;
const CALLER_TIMEOUT_MS = 3_000;

export const INSTRUCTIONS = [
  "Sandtable runs a local Canton Network for development: a super validator (sv) and validators, each a participant with parties, users, DARs, and a ledger. A network can be composed of apps: an app is its validators, and the parties, users, and DARs its app spec declares on them.",
  "The network is declared in the project's sandtable.json and the app specs it names: its validators, and a seed of parties, users, and DARs. A seed party can be hosted on several validators with alsoOn, permission, and threshold. After the files are edited, plan_from_spec makes the plan. change_network writes the common changes itself.",
  "Read the network with network_status (units, apps, and the spec revision), network_env (endpoints, party ids by alias, and users: what the person's own app connects with), list_plans, and unit_logs, and each feature's tools: the ledger (updates, transactions, active contracts, privacy, lineage), workflows (each app's designed workflows, checked), topology (hosting, vetting, members, transactions), deploy (DARs, parties, users, commands), permissions (users, rights, who may act as a party), and the wallet. Tools that list things take app, to keep one app's part.",
  "Every change to the network becomes a plan. Safe steps run at once. Steps that interrupt nodes or delete data wait for approval: approve_plan states what they interrupt or lose and returns a code, and approves nothing until it is called again with it. Tell the person, and approve only what they agreed to.",
  "Sandtable's documentation, for the version this server runs, is in docs_search and docs_read. Look up a file's format or a workflow there before guessing: reference/spec-fields and reference/app-spec-fields give every field of sandtable.json and of an app spec.",
  "To write a workflow spec for an app's Workflows screen, read apps/workflows and reference/workflow-spec-fields with docs_read, write the file next to the app, list it in the app spec's workflows, and call workflows_check until it reports no problem.",
  "Sandtable's CIP-103 wallet serves the person's dApps. Its connections and transactions are approved by the person on the Wallet screen, never through these tools.",
  "Deleting a network is the person's own: no tool does it, because it deletes every node's ledger data. When asked to free disk space or remove a network, suggest the commands they run: sandtable list, which shows every network on the machine with the size of its volumes, sandtable destroy <folder>, and sandtable destroy --orphaned for networks whose folder is gone (cli/guide, section removing-networks). Stopping a network keeps its data, and change_network can do that.",
  "Credentials here are upstream's public demo defaults. Never use this network for anything of real value.",
].join("\n");

// What an agent is told when the server serves the documentation alone.
export const DOCS_ONLY_INSTRUCTIONS = [
  INSTRUCTIONS.split("\n")[0] ?? "",
  "This server runs with --docs-only: it offers Sandtable's documentation, for the version installed, through docs_search and docs_read, and reads no network. Answer questions about Sandtable from it, and look a file's format up there before guessing: reference/spec-fields, reference/app-spec-fields, and reference/workflow-spec-fields give every field of sandtable.json, of an app spec, and of a workflow spec.",
  "To read or change a network, the person starts one with `sandtable start <folder>` (start/first-network) and connects an agent on the Agents screen, which gives the full server's setup (agents/mcp).",
  "Deleting a network is the person's own: no tool does it, because it deletes every node's ledger data. When asked to free disk space or remove a network, suggest the commands they run: sandtable list, which shows every network on the machine with the size of its volumes, sandtable destroy <folder>, and sandtable destroy --orphaned for networks whose folder is gone (cli/guide, section removing-networks).",
].join("\n");

// The client of a docs-only server: no tool it offers calls the daemon.
const NO_DAEMON: AgentClient = {
  project: { root: "" },
  call: () => Promise.reject(new DaemonUnavailable("This server runs with --docs-only, so it reads no network.")),
};

export interface SandtableServerOptions {
  // The daemon, as the agent. Null: the server serves the documentation tools alone.
  client: AgentClient | null;
  tools: readonly Tool[];
  version: string;
  now?: () => number;
}

export function createSandtableServer(options: SandtableServerOptions): ToolServer {
  const { tools } = options;
  const client = options.client ?? NO_DAEMON;
  const docsOnly = options.client === null;
  const now = options.now ?? (() => Date.now());
  const byName = new Map(tools.map((tool) => [tool.description.name, tool]));
  let known: { caller: Caller | null; at: number } | null = null;

  // Who the daemon says this token is, or null when it cannot tell now.
  async function caller(): Promise<Caller | null> {
    if (docsOnly) return null;
    if (known !== null && now() - known.at < CALLER_TTL_MS) return known.caller;
    const answer = await client.call<Caller>("GET", coreRoutes.access.path, undefined, { timeoutMs: CALLER_TIMEOUT_MS }).catch(() => null);
    known = { caller: answer, at: now() };
    return answer;
  }

  function answer(text: string, isError = false): ToolResult {
    const cut =
      text.length > MAX_ANSWER_CHARS
        ? `${text.slice(0, MAX_ANSWER_CHARS)}\n… cut at ${MAX_ANSWER_CHARS} characters. Ask for less: a smaller limit, tail, or page.`
        : text;
    return { content: [{ type: "text", text: cut }], ...(isError ? { isError: true } : {}) };
  }

  function explain(error: unknown): string {
    if (error instanceof ArgumentError || error instanceof DaemonUnavailable) return error.message;
    if (error instanceof DaemonRefused) {
      if (error.code === "unauthorized")
        return "Sandtable did not accept this agent's token: it may have been revoked. Ask the person to add the agent again, on the Agents screen or with `sandtable agents add`, and to put the new token in SANDTABLE_AGENT_TOKEN.";
      const details = error.details === undefined ? "" : `\n${JSON.stringify(error.details, null, 2)}`;
      return `Sandtable refused (${error.code}): ${error.message}${details}`;
    }
    return `The tool failed: ${error instanceof Error ? error.message : String(error)}`;
  }

  return {
    info: { name: "sandtable", title: "Sandtable", version: options.version } satisfies ServerInfo,
    async instructions() {
      if (docsOnly) return DOCS_ONLY_INSTRUCTIONS;
      const who = await caller();
      if (who === null) return `${INSTRUCTIONS}\nThe daemon cannot be reached right now, or does not accept this agent's token: tools say why when called.`;
      if (who.kind === "session") return `${INSTRUCTIONS}\nThis server uses the person's own session.`;
      const may = who.access === "operate" ? "read and change the network" : "read only: tools that change things are not offered";
      return `${INSTRUCTIONS}\nYou are connected as agent ${who.name}, with ${who.access} access: you may ${may}.`;
    },
    async list() {
      const who = await caller();
      // Unknown access: offer what any agent may be allowed, and let the daemon decide per call.
      const offered = tools.filter((tool) => (who === null ? tool.access !== "session" : callerMay(who, tool.access)));
      return offered.map((tool) => tool.description);
    },
    async call(name, args) {
      const tool = byName.get(name);
      if (tool === undefined) throw new ProtocolError(ERROR.invalidParams, `Unknown tool: ${name}`);
      try {
        const result = await tool.run(args, client);
        return answer("text" in result ? result.text : JSON.stringify(result.json, null, 2));
      } catch (error) {
        return answer(explain(error), true);
      }
    },
  };
}

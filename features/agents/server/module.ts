// The agents feature's ServerModule: its routes, and the Credentials that let agents in with their
// tokens. Removing this feature removes agent access: the daemon then lets in only the person's
// session.

import { handler, RouteError, type ServerContext, type ServerModule } from "@sandtable/model";
import { claudeCodeCommand, mcpServersJson } from "../shared/connect.ts";
import { agentRoutes, AGENTS_FEATURE } from "../shared/routes.ts";
import { AddAgentRequestSchema, type McpLaunch } from "../shared/types.ts";
import { findMcpEntry, launchFor } from "./launch.ts";
import { AgentStore, AgentStoreError } from "./store.ts";

export interface AgentsModuleOptions {
  // The MCP server's entry file. Found through packages/install when not given; null for none.
  mcpEntry?: string | null;
  node?: string;
  now?: () => Date;
  newToken?: () => string;
}

export function createAgentsModule(options: AgentsModuleOptions = {}): ServerModule {
  let store: AgentStore | null = null;
  let context: ServerContext | null = null;
  let entry: string | null = null;

  function opened(): AgentStore {
    if (store === null) throw new RouteError("internal", "The agents feature has not started.");
    return store;
  }

  async function launch(): Promise<McpLaunch | null> {
    if (entry === null || context === null) return null;
    // The network's name finds its daemon even when the spec file has another name.
    const network = await context.network.spec().then(
      (spec) => spec.name,
      () => null,
    );
    return launchFor(entry, { root: context.paths.specDir, network }, options.node);
  }

  function failure(error: unknown): never {
    if (error instanceof AgentStoreError) {
      if (error.kind === "exists") throw new RouteError("invalid-request", error.message);
      if (error.kind === "missing") throw new RouteError("not-found", error.message);
      throw new RouteError("internal", `${error.message}. Until then no agent is let in.`);
    }
    throw error;
  }

  return {
    name: AGENTS_FEATURE,
    credentials: { verify: (token) => store?.verify(token) ?? null },
    async init(ctx) {
      context = ctx;
      store = new AgentStore({
        dir: ctx.paths.stateDir,
        ...(options.now ? { now: options.now } : {}),
        ...(options.newToken ? { newToken: options.newToken } : {}),
      });
      await store.load();
      if (store.problem !== null) ctx.log(`no agent is let in: ${store.problem}`);
      entry = options.mcpEntry === undefined ? await findMcpEntry() : options.mcpEntry;
    },
    routes: [
      handler(agentRoutes.list, undefined, async () => {
        const agents = opened();
        return { agents: agents.list(), launch: await launch(), problem: agents.problem };
      }),
      handler(agentRoutes.add, AddAgentRequestSchema, async ({ body }, ctx) => {
        const access = body.access ?? "read";
        const added = await opened().add(body.name, access).catch(failure);
        ctx.log(`agent ${body.name} added, with ${access} access`);
        const how = await launch();
        return {
          ...added,
          launch: how,
          setup: how === null ? null : { claudeCode: claudeCodeCommand(how, added.token), json: mcpServersJson(how, added.token) },
        };
      }),
      handler(agentRoutes.revoke, undefined, async ({ params }, ctx) => {
        const revoked = await opened().revoke(params.name).catch(failure);
        ctx.log(`agent ${params.name} revoked`);
        return { revoked };
      }),
    ],
  };
}

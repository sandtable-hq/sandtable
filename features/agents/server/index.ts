// What the daemon loads: the agents feature's ServerModule, as the default export.

import { createAgentsModule } from "./module.ts";

export { createAgentsModule, type AgentsModuleOptions } from "./module.ts";
export { AGENTS_FILE, AgentStore, TOKEN_PREFIX } from "./store.ts";

export default createAgentsModule();

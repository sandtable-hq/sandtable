// The wallet feature's CLI command, which the MCP server also offers as a tool. Approving and
// rejecting stay on the Wallet screen: those routes are for the person's session only.

import type { CliCommand } from "@sandtable/model";
import { walletRoutes } from "./routes.ts";

export const cliCommands: CliCommand[] = [
  {
    name: "wallet",
    summary:
      "Show Sandtable's CIP-103 wallet: the endpoint URL to give a dApp and whether it listens, the accounts (each seed user with a primary party), the dApps connected to it, the requests that wait for your approval on the Wallet screen, and the last transactions with their update ids or errors",
    route: walletRoutes.status,
    arguments: [],
  },
];

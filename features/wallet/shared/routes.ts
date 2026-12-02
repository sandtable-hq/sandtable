// The wallet feature's routes and event topic. Reading the wallet is for any caller that may read: it
// holds no token. Every decision is the person's: approving or rejecting a request, a dApp's
// settings, and disconnecting a dApp are for the person's own session only, so an agent never
// approves a connection or a transaction.

import { route, type NoParams } from "@sandtable/model";
import type { ApproveBody, DappSettings, WalletStatus } from "./types.ts";

export const WALLET_FEATURE = "wallet";

export const walletRoutes = {
  status: route<NoParams, undefined, WalletStatus>("GET", "/api/wallet"),
  approve: route<{ id: string }, ApproveBody, WalletStatus>("POST", "/api/wallet/requests/:id/approve", "session"),
  reject: route<{ id: string }, undefined, WalletStatus>("POST", "/api/wallet/requests/:id/reject", "session"),
  settings: route<{ id: string }, DappSettings, WalletStatus>("POST", "/api/wallet/dapps/:id/settings", "session"),
  disconnect: route<{ id: string }, undefined, WalletStatus>("POST", "/api/wallet/dapps/:id/disconnect", "session"),
} as const;

export const WALLET_TOPICS = {
  // Data: WalletStatus, the same as GET /api/wallet, each time it changes.
  status: "wallet/status",
} as const;

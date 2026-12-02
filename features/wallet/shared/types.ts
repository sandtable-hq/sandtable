// What the wallet feature serves to Sandtable's UI and CLI: its endpoint, the accounts, the dApps
// connected to it, what waits for the person's approval, and the transactions it ran. Never a token
// or a ticket: GET /api/wallet is for any caller that may read.

import { z } from "zod";

// One account: a seed user with a primary party (seed.users[].primaryParty). The dApp sees the party
// as a CIP-103 account, with the alias as its hint. Executing as it uses a token for the user on the
// unit.
export interface WalletAccount {
  alias: string;
  unit: string;
  user: string;
  // Null until the network is up and the seed has allocated the party.
  partyId: string | null;
}

// listening  dApps can reach it at `url`
// starting   it has not tried to listen yet
// failed     it cannot listen: `problem` says why, and it tries again every few seconds
// off        it will not listen until `problem` is fixed, such as a wallet.json it cannot read
export const ENDPOINT_STATES = ["listening", "starting", "failed", "off"] as const;
export type EndpointState = (typeof ENDPOINT_STATES)[number];

export interface WalletEndpoint {
  state: EndpointState;
  // The JSON-RPC URL to give a dApp, once the port is known.
  url: string | null;
  port: number | null;
  problem: string | null;
}

// A dApp connected through the wallet: one session, bound to the origin it connected from.
export interface ConnectedDapp {
  id: string;
  // The page's origin, or null for a client that is not a browser and sends none.
  origin: string | null;
  connectedAt: string;
  // The party id the dApp acts and reads as unless it names another account.
  primary: string;
  // Transactions from this origin run without asking, until Sandtable stops.
  autoApprove: boolean;
  // Whether the dApp has picked up its connection yet, and how many event streams it has open.
  pickedUp: boolean;
  streams: number;
}

// A command as the request shows it: what it creates or exercises. Arguments are left out.
export interface CommandSummary {
  kind: "create" | "exercise" | "create-and-exercise" | "exercise-by-key";
  templateId: string;
  choice: string | null;
  contractId: string | null;
  argumentsBytes: number;
}

export interface AccountRef {
  alias: string;
  unit: string;
  user: string;
  partyId: string;
}

// A request that waits for the person: a dApp that asks to connect, or a transaction to run.
export type PendingRequest =
  | { kind: "connect"; id: string; origin: string | null; createdAt: string; expiresAt: string }
  | {
      kind: "transaction";
      id: string;
      origin: string | null;
      createdAt: string;
      expiresAt: string;
      dapp: string;
      commandId: string;
      // The account it runs as: its user submits on its unit.
      account: AccountRef;
      actAs: string[];
      readAs: string[];
      commands: CommandSummary[];
      disclosedContracts: number;
      synchronizerId: string | null;
    };

// waiting     for the person's approval
// submitting  approved, and on its way to the node
// executed    committed: `updateId` and `completionOffset` say where
// failed      the node refused it, or could not be reached: `error`
// rejected    the person rejected it
// expired     nobody decided in time
export const TRANSACTION_STATES = ["waiting", "submitting", "executed", "failed", "rejected", "expired"] as const;
export type TransactionState = (typeof TRANSACTION_STATES)[number];

export interface WalletTransaction {
  id: string;
  dapp: string;
  origin: string | null;
  commandId: string;
  account: AccountRef;
  actAs: string[];
  commands: CommandSummary[];
  state: TransactionState;
  // Ran without asking, because the dApp's origin has auto-approve on.
  autoApproved: boolean;
  createdAt: string;
  finishedAt: string | null;
  updateId: string | null;
  completionOffset: number | null;
  // What the dApp was told: a CIP-103 error code and message, with the node's own error code.
  error: { code: number; message: string; nodeCode: string | null } | null;
}

export interface WalletStatus {
  network: string;
  // The CAIP-2 network id the dApps see.
  networkId: string;
  endpoint: WalletEndpoint;
  accounts: WalletAccount[];
  // Why the accounts cannot be read now, or null. The last accounts read are kept.
  accountsProblem: string | null;
  dapps: ConnectedDapp[];
  // Oldest first.
  requests: PendingRequest[];
  // Newest first, the last TRANSACTIONS_KEPT, waiting ones included.
  transactions: WalletTransaction[];
}

// How many transactions the wallet keeps in memory.
export const TRANSACTIONS_KEPT = 100;
// How long a request waits for the person. The dApp SDK stops waiting after 5 minutes too
// (sdk-controller.ts, withTimeout), so nothing runs after the dApp gave up on it.
export const REQUEST_TTL_MS = 5 * 60 * 1000;

// ---------------------------------------------------------------------------------------------
// Bodies of the routes for the person's session

// Approving a connection may pick the primary account, by party id. Approving a transaction takes an
// empty body.
export const ApproveBodySchema = z.strictObject({
  primary: z.string().min(1).optional(),
});
export type ApproveBody = z.infer<typeof ApproveBodySchema>;

export const DappSettingsSchema = z.strictObject({
  primary: z.string().min(1).optional(),
  autoApprove: z.boolean().optional(),
});
export type DappSettings = z.infer<typeof DappSettingsSchema>;

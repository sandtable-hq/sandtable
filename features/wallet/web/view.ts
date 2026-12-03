// What the Wallet screen says, without React, so it is tested without a browser.

import type { AccountRef, CommandSummary, ConnectedDapp, PendingRequest, TransactionState, WalletAccount, WalletEndpoint } from "../shared/types.ts";

// The app filter's view of the accounts and transactions lives in shared/, where the server uses it too.
export { accountsByApp, appOfAccount, transactionsOfApps } from "../shared/apps.ts";

export type Tone = "ok" | "busy" | "warn" | "danger" | "neutral" | "attention" | "unknown";

// The snippet that adds Sandtable's wallet to a dApp built on the dApp SDK, as docs.canton.network's
// "Wallet discovery" guide registers a custom remote wallet: a RemoteAdapter with a name and the
// rpcUrl, among `additionalAdapters` of `init`. It calls only functions the dApp SDK 1.10.0 exports:
// getPrimaryAccount is a wallet method the SDK does not export, so the primary account comes from
// listAccounts.
export function sdkSnippet(url: string): string {
  return `import * as sdk from "@canton-network/dapp-sdk";
import { RemoteAdapter } from "@canton-network/dapp-sdk";

// Once, when the app loads: Sandtable's wallet joins the wallet picker.
await sdk.init({
  additionalAdapters: [new RemoteAdapter({ name: "Sandtable", rpcUrl: "${url}" })],
});

// On a "Connect wallet" click: the SDK opens the wallet's window, which browsers allow only from a
// click. Approve the connection on Sandtable's Wallet screen.
await sdk.connect();
const primary = (await sdk.listAccounts()).find((account) => account.primary);`;
}

export function endpointBadge(endpoint: WalletEndpoint): { label: string; tone: Tone } {
  switch (endpoint.state) {
    case "listening":
      return { label: "Listening", tone: "ok" };
    case "starting":
      return { label: "Starting", tone: "busy" };
    case "failed":
      return { label: "Not listening", tone: "danger" };
    case "off":
      return { label: "Off", tone: "warn" };
  }
}

export function originText(origin: string | null): string {
  return origin ?? "A client without an origin (not a browser)";
}

export function accountText(account: Pick<AccountRef, "alias" | "user" | "unit">): string {
  return `${account.alias} (${account.user} on ${account.unit})`;
}

function shortId(id: string): string {
  return id.length > 20 ? `${id.slice(0, 12)}…${id.slice(-6)}` : id;
}

// One command in words: what it creates or exercises.
export function commandText(command: CommandSummary): string {
  switch (command.kind) {
    case "create":
      return `Create ${command.templateId}`;
    case "exercise":
      return `Exercise ${command.choice ?? "?"} on ${command.templateId}${command.contractId === null ? "" : ` contract ${shortId(command.contractId)}`}`;
    case "create-and-exercise":
      return `Create ${command.templateId} and exercise ${command.choice ?? "?"} on it`;
    case "exercise-by-key":
      return `Exercise ${command.choice ?? "?"} on ${command.templateId}, by key`;
  }
}

// What approving a request does, said before it runs.
export function approveStatement(request: PendingRequest): string {
  if (request.kind === "connect")
    return `Approving lets ${originText(request.origin)} see the wallet's accounts, read the ledger as the primary account you pick, and send transactions, each of which waits for you here unless you turn on auto-approve for it.`;
  const parties = request.actAs.length === 1 ? "that party" : `${request.actAs.length} parties`;
  return `Approving submits ${request.commands.length === 1 ? "this command" : `these ${request.commands.length} commands`} as ${request.account.user} on ${request.account.unit}, acting as ${parties}. A committed transaction cannot be undone.`;
}

export const AUTO_APPROVE_TEXT =
  "Its transactions run as soon as it sends them, without waiting for you, until Sandtable stops or you turn this off. Each one still shows under Transactions. Use it only for quick local testing.";

export function transactionBadge(state: TransactionState): { label: string; tone: Tone } {
  switch (state) {
    case "waiting":
      return { label: "Waiting for you", tone: "attention" };
    case "submitting":
      return { label: "Submitting", tone: "busy" };
    case "executed":
      return { label: "Executed", tone: "ok" };
    case "failed":
      return { label: "Failed", tone: "danger" };
    case "rejected":
      return { label: "Rejected", tone: "neutral" };
    case "expired":
      return { label: "Expired", tone: "warn" };
  }
}

// The ledger screen's page for an update on a unit.
export function updatePath(unit: string, updateId: string): string {
  return `/ledger/units/${encodeURIComponent(unit)}/updates/${encodeURIComponent(updateId)}`;
}

// "4 min 10 s left", or "expiring" once the time is up.
export function timeLeft(expiresAt: string, now: number): string {
  const seconds = Math.ceil((new Date(expiresAt).getTime() - now) / 1000);
  if (!Number.isFinite(seconds) || seconds <= 0) return "expiring";
  const minutes = Math.floor(seconds / 60);
  return minutes > 0 ? `${minutes} min ${seconds % 60} s left` : `${seconds} s left`;
}

export function ago(iso: string, now: number): string {
  const seconds = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (!Number.isFinite(seconds)) return iso;
  if (seconds < 60) return `${seconds} s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  return `${Math.round(minutes / 60)} h ago`;
}

// The accounts a dApp can act as, for a picker: allocated ones only.
export function accountOptions(accounts: readonly WalletAccount[]): { value: string; label: string }[] {
  return accounts
    .filter((account): account is WalletAccount & { partyId: string } => account.partyId !== null)
    .map((account) => ({ value: account.partyId, label: accountText(account) }));
}

export function dappState(dapp: ConnectedDapp): string {
  if (!dapp.pickedUp) return "Approved, waiting for the dApp to pick up its connection";
  if (dapp.streams === 0) return "Connected, with no event stream open";
  return "Connected";
}

// ---------------------------------------------------------------------------------------------
// The screen's tabs, by the path below /wallet. The first, at /wallet itself, is what waits for you.

export const TABS = [
  { path: "", label: "Waiting for you" },
  { path: "/connect", label: "Connect a dApp" },
  { path: "/dapps", label: "dApps" },
  { path: "/transactions", label: "Transactions" },
  { path: "/accounts", label: "Accounts" },
] as const;

export type TabPath = (typeof TABS)[number]["path"];

export function tabOf(rest: string): TabPath {
  const path = rest.replace(/\/+$/, "");
  return TABS.find((tab) => tab.path !== "" && (path === tab.path || path.startsWith(`${tab.path}/`)))?.path ?? "";
}

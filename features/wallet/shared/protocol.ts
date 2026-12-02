// The wallet's own endpoint: where a dApp finds it, and what it says about itself. The wallet is a
// remote wallet in the sense of CIP-103 (the Canton dApp Standard): it serves the asynchronous dApp
// API over JSON-RPC 2.0 on HTTP POST, and its events as Server-Sent Events, on its own loopback port.
//
// Sources, read on 2026-12-01:
// - CIP-0103, https://github.com/canton-foundation/cips/blob/main/cip-0103/cip-0103.md (Active,
//   approved 2026-01-29, amended 2026-03-10).
// - The OpenRPC documents in canton-network/wallet at commit 69b01e5e055fd6a9a4af6e1ca565ea6d532ad2dd:
//   api-specs/openrpc-dapp-api.json (info.version 0.5.0) and api-specs/openrpc-dapp-remote-api.json.
// - docs.canton.network: /integrations/wallet-gateway/reference/dapp-api (base path /api/v0/dapp, the
//   event stream at <base>/events), /sdks-tools/sdks/dapp-sdk/wallet-providers/remote-wallet, and
//   /sdks-tools/sdks/dapp-sdk/guides/wallet-discovery (RemoteAdapter with name and rpcUrl).
// No Node or browser imports: the server and the Wallet screen both read this.

// The JSON-RPC endpoint's path, the Wallet Gateway's default dApp path, so the URL looks like the one
// a dApp author already configures for a remote wallet.
export const RPC_PATH = "/api/v0/dapp";
// The event stream. The dApp SDK's remote provider (core/provider-dapp, DappAsyncProvider.openSSE)
// opens `new URL("events", rpcUrl + "/")`, so it is the RPC path plus /events.
export const EVENTS_PATH = `${RPC_PATH}/events`;
// The page a dApp opens for the person (CIP-103 `userUrl`): it says what waits for approval, and
// hands a connection to the dApp once it is approved. Its ticket travels in the URL's fragment,
// which a browser never sends to a server.
export const APPROVE_PAGE_PATH = "/approve";
export const APPROVE_SCRIPT_PATH = "/approve.js";
// What the approval page asks, on the wallet's own origin only.
export const TICKET_PATH = "/approve/ticket";

// What `status` says about the provider (StatusEvent.provider).
export const PROVIDER_ID = "sandtable";
// The dApp API version this endpoint follows: openrpc-dapp-api.json's info.version at the commit
// above.
export const DAPP_API_VERSION = "0.5.0";
// Every account is a party hosted on a local participant, which signs for it: the Wallet Gateway
// names that signing provider "participant" (core/signing-lib, SigningProvider.PARTICIPANT).
export const SIGNING_PROVIDER_ID = "participant";

// A CAIP-2 chain id for the network: `canton:` and a reference of at most 32 characters from
// [-_a-zA-Z0-9]. A network name is at most 16 lowercase letters, digits, and hyphens.
export function networkIdOf(network: string): string {
  return `canton:sandtable-${network}`;
}

// The wallet's addresses on a port. 127.0.0.1, as the app gateways use, so a browser treats every
// address of Sandtable's alike.
export function walletOrigin(port: number): string {
  return `http://127.0.0.1:${port}`;
}

export function rpcUrlOf(port: number): string {
  return `${walletOrigin(port)}${RPC_PATH}`;
}

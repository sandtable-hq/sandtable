import assert from "node:assert/strict";
import { test } from "node:test";
import { appFilterOf, type AppDef } from "@sandtable/model";
import type { PendingRequest, WalletTransaction } from "../shared/types.ts";
import {
  TABS,
  tabOf,
  accountsByApp,
  appOfAccount,
  transactionsOfApps,
  accountOptions,
  ago,
  approveStatement,
  commandText,
  dappState,
  endpointBadge,
  sdkSnippet,
  timeLeft,
  transactionBadge,
  updatePath,
} from "./view.ts";

test("the snippet registers Sandtable as a RemoteAdapter with the endpoint's URL", () => {
  const snippet = sdkSnippet("http://127.0.0.1:52011/api/v0/dapp");
  assert.match(snippet, /import \{ RemoteAdapter \} from "@canton-network\/dapp-sdk";/);
  assert.match(snippet, /additionalAdapters: \[new RemoteAdapter\(\{ name: "Sandtable", rpcUrl: "http:\/\/127\.0\.0\.1:52011\/api\/v0\/dapp" \}\)\]/);
  assert.match(snippet, /await sdk\.connect\(\);/);
  // The SDK exports listAccounts, not getPrimaryAccount, which is the wallet's method only.
  assert.match(snippet, /await sdk\.listAccounts\(\)\)\.find\(\(account\) => account\.primary\)/);
  assert.doesNotMatch(snippet, /getPrimaryAccount/);
});

test("commands in words: what each creates or exercises", () => {
  const base = { templateId: "#hello:Hello:Token", argumentsBytes: 10 };
  assert.equal(commandText({ ...base, kind: "create", choice: null, contractId: null }), "Create #hello:Hello:Token");
  assert.equal(
    commandText({ ...base, kind: "exercise", choice: "Offer", contractId: "00f20cd933aa386753ebfd96516a988c64f0" }),
    "Exercise Offer on #hello:Hello:Token contract 00f20cd933aa…8c64f0",
  );
  assert.equal(commandText({ ...base, kind: "create-and-exercise", choice: "Go", contractId: null }), "Create #hello:Hello:Token and exercise Go on it");
  assert.equal(commandText({ ...base, kind: "exercise-by-key", choice: "Go", contractId: null }), "Exercise Go on #hello:Hello:Token, by key");
});

test("what approving does is said before it runs", () => {
  const connect: PendingRequest = { kind: "connect", id: "a", origin: "http://localhost:5173", createdAt: "", expiresAt: "" };
  assert.match(approveStatement(connect), /^Approving lets http:\/\/localhost:5173 see the wallet's accounts/);
  const tx: PendingRequest = {
    kind: "transaction",
    id: "b",
    origin: null,
    createdAt: "",
    expiresAt: "",
    dapp: "d",
    commandId: "c",
    account: { alias: "alice", unit: "bank-a", user: "alice-app", partyId: "alice::1" },
    actAs: ["alice::1"],
    readAs: [],
    commands: [{ kind: "create", templateId: "T", choice: null, contractId: null, argumentsBytes: 2 }],
    disclosedContracts: 0,
    synchronizerId: null,
  };
  assert.equal(approveStatement(tx), "Approving submits this command as alice-app on bank-a, acting as that party. A committed transaction cannot be undone.");
});

test("badges, times, and links", () => {
  assert.deepEqual(endpointBadge({ state: "listening", url: "u", port: 1, problem: null }), { label: "Listening", tone: "ok" });
  assert.deepEqual(endpointBadge({ state: "failed", url: null, port: 1, problem: "held" }), { label: "Not listening", tone: "danger" });
  assert.deepEqual(transactionBadge("waiting"), { label: "Waiting for you", tone: "attention" });
  assert.deepEqual(transactionBadge("executed"), { label: "Executed", tone: "ok" });
  assert.equal(updatePath("bank-a", "1220ab/cd"), "/ledger/units/bank-a/updates/1220ab%2Fcd");
  const now = Date.parse("2026-12-01T10:00:00Z");
  assert.equal(timeLeft("2026-12-01T10:04:10Z", now), "4 min 10 s left");
  assert.equal(timeLeft("2026-12-01T10:00:09Z", now), "9 s left");
  assert.equal(timeLeft("2026-12-01T09:59:00Z", now), "expiring");
  assert.equal(ago("2026-12-01T09:58:00Z", now), "2 min ago");
  assert.deepEqual(
    accountOptions([
      { alias: "alice", unit: "bank-a", user: "alice-app", partyId: "alice::1" },
      { alias: "bob", unit: "bank-b", user: "bob-app", partyId: null },
    ]),
    [{ value: "alice::1", label: "alice (alice-app on bank-a)" }],
  );
  assert.equal(
    dappState({ id: "x", origin: null, connectedAt: "", primary: "p", autoApprove: false, pickedUp: false, streams: 0 }),
    "Approved; waiting for the dApp to pick up its connection",
  );
});

// ---------------------------------------------------------------------------------------------
// Apps (PLAN.md v6, phase A8)

test("accounts are grouped by app, and the app filter keeps the selected apps' accounts and transactions", () => {
  const apps: AppDef[] = [
    {
      id: "registry",
      title: "Token registry",
      source: { kind: "path", path: "r.json" },
      validators: ["issuer"],
      parties: [],
      users: ["registry-app"],
      dars: [],
    },
    { id: "dex", title: "DEX", source: { kind: "path", path: "d.json" }, validators: ["market"], parties: [], users: [], dars: [] },
  ];
  const accounts = [
    { alias: "alice", unit: "bank-a", user: "alice-app", partyId: "alice::1" },
    { alias: "dex", unit: "market", user: "dex-app", partyId: "dex::2" },
    { alias: "admin", unit: "issuer", user: "registry-app", partyId: "admin::3" },
  ];
  const all = appFilterOf(apps, null, []);
  assert.deepEqual(
    accountsByApp(accounts, all).map((account) => [account.alias, appOfAccount(account, all)]),
    [
      ["admin", "registry"],
      ["dex", "dex"],
      ["alice", null],
    ],
  );
  const dex = appFilterOf(apps, null, ["dex"]);
  assert.deepEqual(
    accountsByApp(accounts, dex).map((account) => account.alias),
    ["dex"],
  );
  const tx = (alias: string, unit: string, user: string, actAs: string[]) =>
    ({ id: alias, account: { alias, unit, user, partyId: `${alias}::x` }, actAs }) as unknown as WalletTransaction;
  assert.deepEqual(
    transactionsOfApps([tx("alice", "bank-a", "alice-app", ["alice::1"]), tx("dex", "market", "dex-app", ["dex::2"])], dex).map((item) => item.id),
    ["dex"],
  );
});

test("each tab has its path below /wallet, and anything else is what waits for you", () => {
  assert.equal(tabOf(""), "");
  assert.equal(tabOf("/"), "");
  assert.equal(tabOf("/connect"), "/connect");
  assert.equal(tabOf("/dapps/"), "/dapps");
  assert.equal(tabOf("/transactions/x"), "/transactions");
  assert.equal(tabOf("/nowhere"), "");
  assert.deepEqual(
    TABS.map((tab) => tab.label),
    ["Waiting for you", "Connect a dApp", "dApps", "Transactions", "Accounts"],
  );
});

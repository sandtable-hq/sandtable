// Network automation (automation.ts). Template ids and parties have the shapes of the recorded local
// network in packages/canton-client/src/testdata/ledger/updates-page.json: a validator's operator
// party, the DSO party, and Splice's wallet and amulet templates.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { UpdateHeader } from "@sandtable/model";
import { isNetworkAutomation, isNetworkParty, isSpliceTemplate, networkPartiesOf, withoutAutomation } from "./automation.ts";

const AMULET = "a6c49435c39c7d5b8719d0d7be30633fb1299cd88906dc44478da7edd5442810:Splice.Amulet:Amulet";
const AMULET_RULES = "a6c49435c39c7d5b8719d0d7be30633fb1299cd88906dc44478da7edd5442810:Splice.AmuletRules:AmuletRules";
const WALLET_INSTALL = "03114908d9c05864e655229fad9f1804ee154ecd9681e36ba9b220c0dcda30ec:Splice.Wallet.Install:WalletAppInstall";
const TOKEN = "5e1f00aa:Hello:Token";
const BANK_A = "st-banka-1::12206bc0f7d3b4779013b9cb9a4ab124650297668ade209437e4881091cf950bdcbf";
const SV = "sv1::1220aa55";
const DSO = "DSO::1220ffea6ae4973038b17fc2a818b64008a2f9e3e35eb1799e56581b759e750e8892";
const ALICE = "alice::1220a11ce5eed";
const NETWORK = new Set([BANK_A, SV]);

let offset = 0;
function header(fields: Partial<UpdateHeader> & Pick<UpdateHeader, "templates" | "witnesses">): UpdateHeader {
  offset += 1;
  return {
    unit: "bank-a",
    offset,
    updateId: `1220up${offset}`,
    kind: "transaction",
    synchronizerId: "global::1220aa",
    recordTime: `2026-12-02T10:00:${String(offset).padStart(2, "0")}.000Z`,
    commandId: null,
    workflowId: null,
    paidTrafficCost: null,
    ...fields,
  };
}

test("Splice templates: the module is Splice or under it, wherever the package comes from", () => {
  assert.equal(isSpliceTemplate(AMULET), true);
  assert.equal(isSpliceTemplate(WALLET_INSTALL), true);
  assert.equal(isSpliceTemplate("#splice-amulet:Splice.Amulet:Amulet"), true);
  assert.equal(isSpliceTemplate(TOKEN), false);
  assert.equal(isSpliceTemplate("abc:SpliceLike.Module:T"), false);
  assert.equal(isSpliceTemplate("abc:My.Splice.Amulet:Amulet"), false);
  assert.equal(isSpliceTemplate("Splice.Amulet"), false);
});

test("network parties: the units' operator parties and the DSO party", () => {
  assert.equal(isNetworkParty(BANK_A, NETWORK), true);
  assert.equal(isNetworkParty(DSO, new Set()), true);
  assert.equal(isNetworkParty(ALICE, NETWORK), false);
  assert.equal(isNetworkParty("DSOish::1220aa", NETWORK), false);
  assert.deepEqual(networkPartiesOf([{ operatorParty: BANK_A }, { operatorParty: null }, { operatorParty: SV }, { operatorParty: BANK_A }]), [BANK_A, SV]);
});

test("automation: Splice templates that only network parties witnessed", () => {
  // The validator's wallet reading AmuletRules and merging its amulets.
  assert.equal(isNetworkAutomation(header({ templates: [AMULET, AMULET_RULES], witnesses: [BANK_A, DSO] }), NETWORK), true);
  assert.equal(isNetworkAutomation(header({ templates: [WALLET_INSTALL], witnesses: [BANK_A] }), NETWORK), true);
});

test("not automation: anything that names a party or a template of the developer's, or cannot be judged", () => {
  // A party of the spec's seed witnessed it.
  assert.equal(isNetworkAutomation(header({ templates: [AMULET], witnesses: [BANK_A, ALICE] }), NETWORK), false);
  // A template of the developer's DAR.
  assert.equal(isNetworkAutomation(header({ templates: [AMULET_RULES, TOKEN], witnesses: [BANK_A] }), NETWORK), false);
  // A witness Sandtable does not know: the operator parties could not be read.
  assert.equal(isNetworkAutomation(header({ templates: [AMULET], witnesses: [BANK_A] }), new Set()), false);
  // Nothing to judge by.
  assert.equal(isNetworkAutomation(header({ templates: [], witnesses: [BANK_A] }), NETWORK), false);
  assert.equal(isNetworkAutomation(header({ templates: [AMULET], witnesses: [] }), NETWORK), false);
  assert.equal(isNetworkAutomation(header({ kind: "reassignment", templates: [AMULET], witnesses: [BANK_A] }), NETWORK), false);
  assert.equal(isNetworkAutomation(header({ kind: "topology", templates: [], witnesses: [] }), NETWORK), false);
});

test("across units: an update is hidden only when it is automation on every unit whose header is given", () => {
  const rewards = header({ templates: [AMULET], witnesses: [BANK_A, DSO] });
  const rewardsOnSv = { ...rewards, unit: "global", offset: 900, witnesses: [SV, DSO] };
  // Alice's transfer: automation as the SV's node shows it, which hosts neither alice nor bank-a.
  const transfer = header({ templates: [AMULET], witnesses: [ALICE, DSO] });
  const transferOnSv = { ...transfer, unit: "global", offset: 901, witnesses: [DSO] };
  const token = header({ templates: [TOKEN], witnesses: [ALICE] });
  const judged = withoutAutomation([token, transferOnSv, rewards, transfer, rewardsOnSv], NETWORK);
  assert.deepEqual(
    judged.headers.map((h) => `${h.unit} ${h.updateId}`),
    [`bank-a ${token.updateId}`, `global ${transfer.updateId}`, `bank-a ${transfer.updateId}`],
  );
  assert.deepEqual(judged.hidden, [rewards.updateId]);
  assert.deepEqual(withoutAutomation([], NETWORK), { headers: [], hidden: [] });
});

// Experiment E6 (PLAN.md section 18): read paths, through the JSON Ledger API only.
//
// Creates two transactions with the wallet API: a tap, between bank-a and the SV, and a
// transfer offer from bank-a to bank-b, which issuer does not take part in. Then reads them
// from every participant to settle:
//   - whether the update id is the same on every participant that sees a transaction
//   - whether record-time conversion separates "before", "not observed yet", and an offset
//   - what a participant that did not take part shows for that record time
//   - whether a page of updates carries checkpoints
//   - whether a participant-wide reader sees the paid traffic cost
//   - party hosting and the vetting state, from one participant
//
//   node e2e/spike/e6-read-paths.ts [description.json]    defaults to networks/e12-ten.json

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { repoRoot, resultsDir, workDir } from "./lib/paths.ts";
import { http, sleep } from "./lib/probe.ts";
import { ADMIN_USER, AUDIENCE, partyHint, svPorts, validatorPorts, type SharedDescription } from "./lib/shared.ts";
import { hs256Token } from "./lib/token.ts";

const descriptionPath = process.argv[2] ?? join(repoRoot, "e2e", "spike", "networks", "e12-ten.json");
const description = JSON.parse(await readFile(descriptionPath, "utf8")) as SharedDescription;
const state = JSON.parse(await readFile(join(workDir, "spike", "shared", description.network, "state.json"), "utf8")) as { blocks: Record<string, number> };

const READER = "wb-reader";
const admin = { Authorization: `Bearer ${hs256Token(ADMIN_USER, AUDIENCE)}`, "Content-Type": "application/json" };
const reader = { Authorization: `Bearer ${hs256Token(READER, AUDIENCE)}`, "Content-Type": "application/json" };

interface Node {
  name: string;
  json: number;
  validatorApi?: number;
}
const node = (id: string): Node => {
  const ports = validatorPorts(description, state.blocks[id] ?? -1);
  return { name: id, json: ports.jsonApi, validatorApi: ports.validatorApi };
};
const sv: Node = { name: "sv", json: svPorts(description).jsonApi };
const bankA = node("bank-a");
const bankB = node("bank-b");
const issuer = node("issuer");
const nodes = [bankA, bankB, issuer, sv];

const url = (n: Node, path: string): string => `http://127.0.0.1:${n.json}${path}`;
const post = (address: string, body: unknown, headers: Record<string, string>) => http(address, { method: "POST", headers, body: JSON.stringify(body) }, 30000);
const errorCode = (body: string): string => /"code"\s*:\s*"([A-Z_]+)"/.exec(body)?.[1] ?? /([A-Z_]{12,})/.exec(body)?.[1] ?? body.slice(0, 120);

const wildcard = { cumulative: [{ identifierFilter: { WildcardFilter: { value: { includeCreatedEventBlob: false } } } }] };
const anyParty = { includeTransactions: { eventFormat: { filtersForAnyParty: wildcard, verbose: false }, transactionShape: "TRANSACTION_SHAPE_LEDGER_EFFECTS" } };
const forParty = (party: string) => ({ includeTransactions: { eventFormat: { filtersByParty: { [party]: wildcard }, verbose: false }, transactionShape: "TRANSACTION_SHAPE_LEDGER_EFFECTS" } });

// 1. A reader with CanReadAsAnyParty on every participant.
const readers: Record<string, string> = {};
for (const n of nodes) {
  const created = await post(url(n, "/v2/users"), { user: { id: READER }, rights: [{ kind: { CanReadAsAnyParty: { value: {} } } }] }, admin);
  readers[n.name] = created.status === 200 ? "created" : errorCode(created.body);
}
console.log(`reader user: ${JSON.stringify(readers)}`);

// 2. Who is who.
async function operatorParty(n: Node): Promise<string> {
  const parties = await http(url(n, "/v2/parties"), { headers: admin });
  const details = (JSON.parse(parties.body) as { partyDetails: { party: string; isLocal: boolean }[] }).partyDetails;
  return details.find((party) => party.isLocal && party.party.startsWith(`${partyHint(n.name)}::`))?.party ?? "";
}
const partyA = await operatorParty(bankA);
const partyB = await operatorParty(bankB);
console.log(`bank-a ${partyA.slice(0, 30)}..., bank-b ${partyB.slice(0, 30)}...`);

// 3. Two transactions through the wallet API, as each validator's wallet user.
const walletA = { Authorization: `Bearer ${hs256Token("bank-a", AUDIENCE)}`, "Content-Type": "application/json" };
const userStatus = await http(`http://127.0.0.1:${bankA.validatorApi}/api/validator/v0/wallet/user-status`, { headers: walletA });
console.log(`bank-a wallet user: ${userStatus.status} ${userStatus.body.slice(0, 160)}`);
const tap = await post(`http://127.0.0.1:${bankA.validatorApi}/api/validator/v0/wallet/tap`, { amount: "100.0" }, walletA);
console.log(`tap: ${tap.status} ${tap.body.slice(0, 160)}`);
const offer = await post(
  `http://127.0.0.1:${bankA.validatorApi}/api/validator/v0/wallet/transfer-offers`,
  { receiver_party_id: partyB, amount: "10.0", description: "E6", expires_at: (Date.now() + 3600_000) * 1000, tracking_id: `e6-${Date.now()}` },
  walletA,
);
console.log(`transfer offer: ${offer.status} ${offer.body.slice(0, 160)}`);
await sleep(5000);

// 4. Find them on bank-a with a participant-wide page.
interface Tx {
  updateId: string;
  offset: number;
  synchronizerId: string;
  recordTime: string;
  paidTrafficCost?: string | number;
  events: Record<string, Record<string, unknown>>[];
}
const ledgerEnd = async (n: Node): Promise<number> => (JSON.parse((await http(url(n, "/v2/state/ledger-end"), { headers: reader })).body) as { offset: number }).offset;

async function page(n: Node, from: number) {
  const response = await post(url(n, "/v2/updates/get-updates-page"), { updateFormat: anyParty, beginOffsetExclusive: from, maxPageSize: 200 }, reader);
  return { status: response.status, body: response.body };
}

const endA = await ledgerEnd(bankA);
const pageA = await page(bankA, Math.max(0, endA - 150));
if (pageA.status !== 200) throw new Error(`page on bank-a: ${pageA.status} ${pageA.body.slice(0, 300)}`);
// Each page item wraps one update: { update: { Transaction | OffsetCheckpoint | ...: { value } } }.
const updates = ((JSON.parse(pageA.body) as { updates?: { update: Record<string, { value: Tx }> }[] }).updates ?? []).map((item) => item.update);
const kinds: Record<string, number> = {};
for (const update of updates) for (const kind of Object.keys(update)) kinds[kind] = (kinds[kind] ?? 0) + 1;
console.log(`page on bank-a: ${updates.length} updates by kind ${JSON.stringify(kinds)}`);

const transactions = updates.filter((update) => update.Transaction).map((update) => (update.Transaction as { value: Tx }).value);
const mentions = (tx: Tx, text: string): boolean => JSON.stringify(tx.events).includes(text);
const tapTx = [...transactions].reverse().find((tx) => mentions(tx, "AmuletRules_DevNet_Tap"));
const offerTx = [...transactions].reverse().find((tx) => mentions(tx, ":TransferOffer"));
if (!tapTx || !offerTx) throw new Error(`could not find both transactions on bank-a: tap=${Boolean(tapTx)} offer=${Boolean(offerTx)}`);

// 5. The same transactions from every participant.
interface Sighting {
  byId: string;
  updateId?: string;
  recordTime?: string;
  offset?: number;
  witnesses?: string[];
  conversion: string;
  atConvertedOffset?: string;
}

async function sightings(tx: Tx): Promise<Record<string, Sighting>> {
  const out: Record<string, Sighting> = {};
  for (const n of nodes) {
    const byId = await post(url(n, "/v2/updates/update-by-id"), { updateId: tx.updateId, updateFormat: anyParty }, reader);
    const found = byId.status === 200 ? ((JSON.parse(byId.body) as { update: { Transaction?: { value: Tx } } }).update.Transaction?.value ?? undefined) : undefined;
    const conversion = await http(url(n, `/v2/state/convert-record-time-to-offset?record-time=${encodeURIComponent(tx.recordTime)}&synchronizer-id=${encodeURIComponent(tx.synchronizerId)}`), { headers: reader });
    let convertedOffset: number | undefined;
    let atConvertedOffset: string | undefined;
    if (conversion.status === 200) {
      convertedOffset = (JSON.parse(conversion.body) as { offset: number }).offset;
      const atOffset = await post(url(n, "/v2/updates/update-by-offset"), { offset: convertedOffset, updateFormat: anyParty }, reader);
      atConvertedOffset =
        atOffset.status === 200
          ? (() => {
              const update = (JSON.parse(atOffset.body) as { update: Record<string, { value: Tx }> }).update;
              const [kind, value] = Object.entries(update)[0] ?? ["?", undefined];
              return `${kind} ${value?.value.updateId === tx.updateId ? "the same update" : `another update (${value?.value.recordTime ?? "?"})`}`;
            })()
          : `${atOffset.status} ${errorCode(atOffset.body)}`;
    }
    const witnesses = found ? [...new Set(found.events.flatMap((event) => (Object.values(event)[0]?.witnessParties as string[] | undefined) ?? []))].map((party) => party.split("::")[0] ?? party) : undefined;
    out[n.name] = {
      byId: found ? "found" : `${byId.status} ${errorCode(byId.body)}`,
      ...(found ? { updateId: found.updateId === tx.updateId ? "same" : found.updateId, recordTime: found.recordTime === tx.recordTime ? "same" : found.recordTime, offset: found.offset } : {}),
      ...(witnesses ? { witnesses } : {}),
      conversion: conversion.status === 200 ? `offset ${convertedOffset}` : `${conversion.status} ${errorCode(conversion.body)}`,
      ...(atConvertedOffset ? { atConvertedOffset } : {}),
    };
  }
  return out;
}

const tapSeen = await sightings(tapTx);
const offerSeen = await sightings(offerTx);
console.log(`tap ${tapTx.updateId.slice(0, 16)}... at ${tapTx.recordTime}`);
for (const [name, seen] of Object.entries(tapSeen)) console.log(`  ${name.padEnd(7)} ${JSON.stringify(seen)}`);
console.log(`transfer offer ${offerTx.updateId.slice(0, 16)}... at ${offerTx.recordTime}`);
for (const [name, seen] of Object.entries(offerSeen)) console.log(`  ${name.padEnd(7)} ${JSON.stringify(seen)}`);

// 6. Record-time conversion at the edges.
const edges: Record<string, string> = {};
for (const [label, time] of [
  ["long before", "2000-01-01T00:00:00Z"],
  ["far ahead", "2100-01-01T00:00:00Z"],
]) {
  const response = await http(url(bankA, `/v2/state/convert-record-time-to-offset?record-time=${encodeURIComponent(time ?? "")}&synchronizer-id=${encodeURIComponent(offerTx.synchronizerId)}`), { headers: reader });
  edges[label ?? ""] = response.status === 200 ? `offset ${response.body}` : `${response.status} ${errorCode(response.body)}`;
}
console.log(`record-time conversion on bank-a: ${JSON.stringify(edges)}`);

// 7. Paid traffic cost: participant-wide reader against a read for the submitting party.
const wide = await post(url(bankA, "/v2/updates/update-by-id"), { updateId: offerTx.updateId, updateFormat: anyParty }, reader);
const narrow = await post(url(bankA, "/v2/updates/update-by-id"), { updateId: offerTx.updateId, updateFormat: forParty(partyA) }, reader);
const cost = (body: string): string => /"paidTrafficCost"\s*:\s*"?(\d+)/.exec(body)?.[1] ?? "absent";
const traffic = { participantWide: cost(wide.body), forSubmittingParty: cost(narrow.body) };
console.log(`paid traffic cost of the transfer offer on bank-a: ${JSON.stringify(traffic)}`);

// 8. Party hosting and vetting, read from one participant.
const partiesOnA = (JSON.parse((await http(url(bankA, "/v2/parties"), { headers: admin })).body) as { partyDetails: { isLocal: boolean }[] }).partyDetails;
const vetting = await post(url(bankA, "/v2/package-vetting/list"), {}, admin);
const vetted = vetting.status === 200 ? ((JSON.parse(vetting.body) as { vettedPackages?: { participantId: string; packages: unknown[] }[] }).vettedPackages ?? []) : [];
const hosting = { partiesKnown: partiesOnA.length, local: partiesOnA.filter((party) => party.isLocal).length };
const vettingSummary = vetting.status === 200 ? { participants: new Set(vetted.map((entry) => entry.participantId.split("::")[0])).size, entries: vetted.length } : { error: `${vetting.status} ${errorCode(vetting.body)}` };
console.log(`from bank-a: ${JSON.stringify(hosting)}, vetting ${JSON.stringify(vettingSummary)}`);

await mkdir(resultsDir, { recursive: true });
await writeFile(
  join(resultsDir, `e6-${Date.now()}.json`),
  JSON.stringify({ experiment: "E6", at: new Date().toISOString(), readers, pageKinds: kinds, tap: { tx: tapTx.updateId, recordTime: tapTx.recordTime, seen: tapSeen }, offer: { tx: offerTx.updateId, recordTime: offerTx.recordTime, seen: offerSeen }, edges, traffic, hosting, vetting: vettingSummary }, null, 2) + "\n",
);
console.log("E6 done");

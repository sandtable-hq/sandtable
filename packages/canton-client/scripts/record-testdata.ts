// Records the read-only calls in src/read-probes.ts against a running network, checks each answer
// against what the probe expects, and writes the exchanges to src/testdata/recorded/<name>.json.
// recorded.test.ts then replays them through the decoders on every test run.
//
//   node packages/canton-client/scripts/record-testdata.ts [options]
//
// Defaults are the e12 spike network (port base 21000): the SV in block 0, bank-a in block 1.
//
//   --json-api <url>        the validator's JSON Ledger API         http://127.0.0.1:21175
//   --validator-api <url>   the validator's validator app           http://127.0.0.1:21103
//   --sv-validator-api <url> the SV's own validator app             http://127.0.0.1:21003
//   --sv-api <url>          the SV app                              http://127.0.0.1:21014
//   --scan-api <url>        Scan                                    http://127.0.0.1:21012
//   --admin <user>          a participant admin                     ledger-api-user
//   --reader <user>         a user with CanReadAsAnyParty           st-reader (made by the spike's E6)
//   --out <dir>             where to write                          src/testdata/recorded
//
// It only reads. It never allocates, creates, grants, uploads, vets, submits, or asks for an
// onboarding secret. No token is written: request headers are not recorded. Run Prettier on the
// output before committing it.

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { Endpoint } from "@sandtable/model";
import { createNodeAccess } from "../src/access.ts";
import { READ_PROBES, judge, type ProbeIds } from "../src/read-probes.ts";
import { recordingFetch } from "../src/recording.ts";
import type { FetchFn } from "../src/transport.ts";

const { values } = parseArgs({
  options: {
    "json-api": { type: "string", default: "http://127.0.0.1:21175" },
    "validator-api": { type: "string", default: "http://127.0.0.1:21103" },
    "sv-validator-api": { type: "string", default: "http://127.0.0.1:21003" },
    "sv-api": { type: "string", default: "http://127.0.0.1:21014" },
    "scan-api": { type: "string", default: "http://127.0.0.1:21012" },
    admin: { type: "string", default: "ledger-api-user" },
    reader: { type: "string", default: "st-reader" },
    out: { type: "string", default: resolve(import.meta.dirname, "../src/testdata/recorded") },
  },
});

const http = (name: string, address: string): Endpoint => ({ name, address, protocol: "http", auth: "none" });
const endpoints: Record<string, Endpoint[]> = {
  validator: [http("json-api", values["json-api"]), http("validator-api", values["validator-api"])],
  sv: [http("validator-api", values["sv-validator-api"]), http("sv-api", values["sv-api"]), http("scan-api", values["scan-api"])],
};
const nodesWith = (fetch: FetchFn, secret?: string) =>
  createNodeAccess({ endpoints: (unit) => endpoints[unit] ?? [], svUnit: "sv", fetch, ...(secret === undefined ? {} : { secret }) });

// Ids the probes need, read without recording.
const plain = nodesWith(fetch);
const admin = { userId: values.admin };
const reader = { userId: values.reader };
const synchronizers = await plain.ledger("validator", admin).connectedSynchronizers();
const synchronizerId = synchronizers[0]?.synchronizerId;
if (synchronizerId === undefined) throw new Error("the validator is connected to no synchronizer");
const end = await plain.ledger("validator", admin).ledgerEnd([synchronizerId]);
const page = await plain
  .ledger("validator", reader)
  .updatesPage({ afterOffset: Math.max(0, end.offset - 200), maxPageSize: 200, filter: { kind: "any-party" } });
const transaction = [...page.updates].reverse().find((update) => update.header.kind === "transaction");
const ids: ProbeIds = {
  validator: "validator",
  sv: "sv",
  admin,
  reader,
  synchronizerId,
  ledgerEnd: end.offset,
  updateId: transaction?.header.updateId ?? "",
  offset: transaction?.header.offset ?? 0,
  recordTime: transaction?.header.recordTime ?? "",
};
console.log(`synchronizer ${synchronizerId}, ledger end ${end.offset}, transaction ${transaction ? `${ids.updateId} at ${ids.offset}` : "none"}`);

let problems = 0;
for (const probe of READ_PROBES) {
  if (probe.needsUpdate && transaction === undefined) {
    console.log(`skip  ${probe.name}: no transaction on the validator`);
    continue;
  }
  const recorder = recordingFetch(fetch);
  const outcome = await probe.run({ access: nodesWith(recorder.fetch), badToken: nodesWith(recorder.fetch, "not-the-secret") }, ids).then(
    (result) => ({ result }),
    (error: unknown) => ({ error }),
  );
  const problem = judge(probe, outcome);
  if (problem !== null) problems++;
  console.log(`${problem === null ? "ok   " : "FAIL "} ${probe.name}${problem === null ? "" : `: ${problem}`}`);
  const path = join(values.out, `${probe.name}.json`);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(recorder.exchanges, null, 2) + "\n");
}
console.log(`${READ_PROBES.length} probes, ${problems} not as expected. Recordings in ${values.out}`);
process.exitCode = problems === 0 ? 0 : 1;

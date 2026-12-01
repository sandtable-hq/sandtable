// Replays every recording in testdata/recorded/ through the call that made it, and checks the outcome
// the way scripts/record-testdata.ts checked it live. This is the shape check against real answers:
// a decoder that no longer reads what the pinned stack sends fails here. A probe with no recording
// yet is skipped.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { createNodeAccess } from "./access.ts";
import { READ_PROBES, judge, type ProbeIds } from "./read-probes.ts";
import type { Exchange } from "./recording.ts";
import { replay } from "./test-support.ts";

// Replay matches by method and path, so these only need the right form.
const ids: ProbeIds = {
  validator: "validator",
  sv: "sv",
  admin: { userId: "ledger-api-user" },
  reader: { userId: "st-reader" },
  synchronizerId: "global-domain::1220",
  ledgerEnd: 100,
  updateId: "1220",
  offset: 1,
  recordTime: "2026-01-01T00:00:00Z",
};

const http = (name: string, port: number) => ({ name, address: `http://127.0.0.1:${port}`, protocol: "http" as const, auth: "none" as const });
const endpoints = {
  validator: [http("json-api", 21175), http("validator-api", 21103)],
  sv: [http("validator-api", 21003), http("sv-api", 21014), http("scan-api", 21012)],
};

for (const probe of READ_PROBES) {
  const file = new URL(`./testdata/recorded/${probe.name}.json`, import.meta.url);
  test(`recorded ${probe.name}`, { skip: existsSync(file) ? false : "not recorded yet" }, async () => {
    const exchanges = JSON.parse(readFileSync(file, "utf8")) as Exchange[];
    const fake = replay(...exchanges);
    const nodes = (secret?: string) =>
      createNodeAccess({
        endpoints: (unit) => endpoints[unit as keyof typeof endpoints] ?? [],
        svUnit: "sv",
        fetch: fake.fetch,
        ...(secret === undefined ? {} : { secret }),
      });
    const outcome = await probe.run({ access: nodes(), badToken: nodes("not-the-secret") }, ids).then(
      (result) => ({ result }),
      (error: unknown) => ({ error }),
    );
    assert.equal(judge(probe, outcome), null);
    assert.deepEqual(fake.unused(), [], "every recorded exchange is used");
  });
}

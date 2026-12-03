// The snapshot a refresh writes, the review's list of changes, the command line, and every snapshot
// in stacks/networks/, which a maintainer may also edit by hand.

import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { TrafficSnapshotSchema, type TrafficSnapshot } from "@sandtable/model";
import type { ScanTraffic } from "@sandtable/canton-client";
import { changes, DEFAULT_ASSUMED, parseCommandLine, snapshotFrom, UsageError } from "./snapshot.ts";

const READ: ScanTraffic = {
  dsoParty: "DSO::1220ff",
  fees: {
    burstAmount: 400_000,
    burstWindowSeconds: 1200,
    extraTrafficPrice: "16.67",
    readVsWriteScalingFactor: 4,
    minTopupAmount: 200_000,
    effectiveFrom: null,
  },
  round: { number: 12345, amuletPrice: "0.005", trafficPrice: null, opensAt: "2026-12-02T10:00:00Z" },
  svs: 13,
};

test("a first snapshot: the Scan's fees and round, its source, and the default assumptions", () => {
  const snapshot = snapshotFrom(READ, { network: "mainnet", url: "https://scan.example.org", readAt: "2026-12-02T12:00:00.000Z", previous: null });
  assert.deepEqual(snapshot, {
    network: "mainnet",
    readAt: "2026-12-02T12:00:00.000Z",
    source: { kind: "scan", url: "https://scan.example.org" },
    fees: READ.fees,
    round: READ.round,
    svs: 13,
    assumed: DEFAULT_ASSUMED,
  });
  assert.deepEqual(changes(null, snapshot), ["A new snapshot: there was none before."]);
});

test("a refresh keeps the assumptions the file says, and lists each value that changed", () => {
  const previous: TrafficSnapshot = {
    ...snapshotFrom(READ, { network: "mainnet", url: "https://scan.example.org", readAt: "2026-11-01T12:00:00.000Z", previous: null }),
    assumed: { ...DEFAULT_ASSUMED, protocolVersion: 34, why: "Entered by hand from the network's announcement." },
  };
  const next = snapshotFrom(
    {
      ...READ,
      fees: { ...READ.fees, extraTrafficPrice: "60", effectiveFrom: "2026-11-20T00:00:00Z" },
      round: { ...READ.round, number: 12999, amuletPrice: "0.0047" },
    },
    { network: "mainnet", url: "https://scan.example.org", readAt: "2026-12-02T12:00:00.000Z", previous },
  );
  assert.equal(next.assumed.protocolVersion, 34);
  assert.deepEqual(changes(previous, next), [
    'readAt: "2026-11-01T12:00:00.000Z" → "2026-12-02T12:00:00.000Z"',
    'fees.extraTrafficPrice: "16.67" → "60"',
    'fees.effectiveFrom: null → "2026-11-20T00:00:00Z"',
    "round.number: 12345 → 12999",
    'round.amuletPrice: "0.005" → "0.0047"',
  ]);
});

test("the command line: one of a Scan or a DSO info URL is required, the network defaults to mainnet", () => {
  assert.deepEqual(parseCommandLine(["--scan", "https://scan.example.org"]), {
    scan: "https://scan.example.org",
    dso: null,
    network: "mainnet",
    dryRun: false,
    help: false,
  });
  assert.deepEqual(parseCommandLine(["--scan", "https://s.example", "--network", "testnet", "--dry-run"]), {
    scan: "https://s.example",
    dso: null,
    network: "testnet",
    dryRun: true,
    help: false,
  });
  assert.deepEqual(parseCommandLine(["--dso", "https://docs.example.org/dso"]), {
    scan: null,
    dso: "https://docs.example.org/dso",
    network: "mainnet",
    dryRun: false,
    help: false,
  });
  assert.equal(parseCommandLine(["--help"]).help, true);
  assert.throws(() => parseCommandLine([]), UsageError);
  assert.throws(() => parseCommandLine(["--scan", "https://s.example", "--dso", "https://docs.example.org/dso"]), /not both/);
  assert.throws(() => parseCommandLine(["--scan", "scan.example.org"]), /is a URL/);
  assert.throws(() => parseCommandLine(["--dso", "ftp://docs.example.org/dso"]), /is a URL/);
  assert.throws(() => parseCommandLine(["--dso", "https://docs.example.org/dso?round=1"]), /without a query/);
  assert.throws(() => parseCommandLine(["--scan"]), /needs a value/);
  assert.throws(() => parseCommandLine(["--scan", "https://s.example", "--network", "Main Net"]), /lowercase/);
  assert.throws(() => parseCommandLine(["--fast"]), /unknown argument/);
});

test("every snapshot in stacks/networks/ is one Sandtable can read, named after its network", async () => {
  const dir = join(resolve(import.meta.dirname, "../../.."), "stacks", "networks");
  let files: string[];
  try {
    files = (await readdir(dir)).filter((name) => name.endsWith(".json"));
  } catch {
    files = [];
  }
  for (const file of files) {
    const snapshot = TrafficSnapshotSchema.parse(JSON.parse(await readFile(join(dir, file), "utf8")));
    assert.equal(`${snapshot.network}.json`, file);
  }
});

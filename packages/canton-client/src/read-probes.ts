// The read-only calls that scripts/record-testdata.ts makes against a running network, with what
// each must show. The same table replays the recordings in recorded.test.ts, so every decoder is
// checked against real answers once they exist. Not exported from the package.
//
// Only reads belong here. Nothing in this table may allocate a party, create a user, change rights,
// upload a DAR, change vetting, submit a command, or ask for an onboarding secret.

import type { Actor, LedgerUpdate, NodeAccess, NodeError, RecordTimeLookup } from "@sandtable/model";

export interface ProbeIds {
  // The validator unit and the sv unit, as the NodeAccess knows them.
  validator: string;
  sv: string;
  // A participant admin, and a user with CanReadAsAnyParty for participant-wide reads.
  admin: Actor;
  reader: Actor;
  synchronizerId: string;
  ledgerEnd: number;
  // A transaction the validator holds.
  updateId: string;
  offset: number;
  recordTime: string;
}

export interface ReadProbe {
  // The file under testdata/recorded/, without .json.
  name: string;
  // Calls that need a transaction are skipped on a participant that has none.
  needsUpdate?: boolean;
  // `access` signs with the right secret, `badToken` with a wrong one.
  run(nodes: { access: NodeAccess; badToken: NodeAccess }, ids: ProbeIds): Promise<unknown>;
  // What the answer must be: a result that passes `check`, or a NodeError with this reason.
  expect: { check: (result: unknown) => string | null } | { reason: NodeError["reason"] };
}

const anyParty = { kind: "any-party" } as const;
const ok = { check: () => null };
const is = (description: string, test: (result: unknown) => boolean) => ({
  check: (result: unknown) => (test(result) ? null : `expected ${description}, got ${JSON.stringify(result)?.slice(0, 200)}`),
});
const lookup = (kind: RecordTimeLookup["kind"], offset?: number) =>
  is(offset === undefined ? kind : `${kind} ${offset}`, (result) => {
    const value = result as RecordTimeLookup;
    return value.kind === kind && (offset === undefined || (value.kind === "offset" && value.offset === offset));
  });

export const READ_PROBES: readonly ReadProbe[] = [
  { name: "ledger/readyz", run: ({ access }, ids) => access.ledger(ids.validator, ids.admin).ready(), expect: is("true", (result) => result === true) },
  { name: "ledger/participant-id", run: ({ access }, ids) => access.ledger(ids.validator, ids.admin).participantId(), expect: ok },
  { name: "ledger/connected-synchronizers", run: ({ access }, ids) => access.ledger(ids.validator, ids.admin).connectedSynchronizers(), expect: ok },
  {
    name: "ledger/ledger-end",
    run: ({ access }, ids) => access.ledger(ids.validator, ids.admin).ledgerEnd([ids.synchronizerId]),
    expect: is("a record time for the synchronizer asked about", (result) => Object.keys((result as { recordTimes: object }).recordTimes).length === 1),
  },
  { name: "ledger/parties", run: ({ access }, ids) => access.ledger(ids.validator, ids.admin).parties(), expect: ok },
  { name: "ledger/users", run: ({ access }, ids) => access.ledger(ids.validator, ids.admin).users(), expect: ok },
  { name: "ledger/rights", run: ({ access }, ids) => access.ledger(ids.validator, ids.admin).rights(ids.reader.userId), expect: ok },
  { name: "ledger/packages", run: ({ access }, ids) => access.ledger(ids.validator, ids.admin).packages(), expect: ok },
  { name: "ledger/vetting", run: ({ access }, ids) => access.ledger(ids.validator, ids.admin).vetting(), expect: ok },
  {
    name: "ledger/updates-page",
    run: ({ access }, ids) =>
      access.ledger(ids.validator, ids.reader).updatesPage({ afterOffset: Math.max(0, ids.ledgerEnd - 50), maxPageSize: 50, filter: anyParty }),
    expect: ok,
  },
  {
    name: "ledger/update-by-id",
    needsUpdate: true,
    run: ({ access }, ids) => access.ledger(ids.validator, ids.reader).updateById(ids.updateId, anyParty),
    expect: is("an update", (result) => (result as LedgerUpdate | null) !== null),
  },
  {
    name: "ledger/update-by-id-not-found",
    run: ({ access }, ids) => access.ledger(ids.validator, ids.reader).updateById(`1220${"0".repeat(64)}`, anyParty),
    expect: is("null", (result) => result === null),
  },
  {
    name: "ledger/update-by-offset",
    needsUpdate: true,
    run: ({ access }, ids) => access.ledger(ids.validator, ids.reader).updateByOffset(ids.offset, anyParty),
    expect: is("an update", (result) => (result as LedgerUpdate | null) !== null),
  },
  {
    name: "ledger/convert-record-time",
    needsUpdate: true,
    run: ({ access }, ids) => access.ledger(ids.validator, ids.reader).recordTimeToOffset(ids.synchronizerId, ids.recordTime),
    expect: lookup("offset"),
  },
  {
    name: "ledger/convert-record-time-before-join",
    run: ({ access }, ids) => access.ledger(ids.validator, ids.reader).recordTimeToOffset(ids.synchronizerId, "2000-01-01T00:00:00Z"),
    // Spike, F19: offset 1 rather than RECORD_TIME_NOT_FOUND.
    expect: lookup("offset", 1),
  },
  {
    name: "ledger/convert-record-time-not-observed",
    run: ({ access }, ids) => access.ledger(ids.validator, ids.reader).recordTimeToOffset(ids.synchronizerId, "2100-01-01T00:00:00Z"),
    expect: lookup("not-observed-yet"),
  },
  {
    name: "ledger/active-contracts-page",
    run: ({ access }, ids) =>
      access.ledger(ids.validator, ids.reader).activeContracts({ atOffset: ids.ledgerEnd, filter: anyParty, pageSize: 20, pageToken: null }),
    expect: ok,
  },
  { name: "ledger/bad-token", run: ({ badToken }, ids) => badToken.ledger(ids.validator, ids.admin).parties(), expect: { reason: "unauthorized" } },
  {
    name: "ledger/unknown-user",
    run: ({ access }, ids) => access.ledger(ids.validator, { userId: "st-no-such-user" }).parties(),
    expect: { reason: "unauthorized" },
  },
  { name: "splice/validator-readyz", run: ({ access }, ids) => access.validatorApp(ids.validator).ready(), expect: is("true", (result) => result === true) },
  { name: "splice/validator-user", run: ({ access }, ids) => access.validatorApp(ids.validator).operatorParty(), expect: ok },
  { name: "splice/sv-validator-user", run: ({ access }, ids) => access.validatorApp(ids.sv).operatorParty(), expect: ok },
  { name: "splice/sv-readyz", run: ({ access }) => access.svApp().ready(), expect: is("true", (result) => result === true) },
  { name: "splice/scan-readyz", run: ({ access }) => access.scan().ready(), expect: is("true", (result) => result === true) },
  {
    name: "splice/validator-licenses",
    run: ({ access }) => access.scan().validatorLicenses(),
    expect: is("at least one license", (result) => (result as unknown[]).length > 0),
  },
];

// Checks one probe's outcome. Returns a problem, or null when the outcome is what the probe expects.
export function judge(probe: ReadProbe, outcome: { result: unknown } | { error: unknown }): string | null {
  if ("check" in probe.expect) {
    if ("error" in outcome) return `expected a result, got ${describe(outcome.error)}`;
    return probe.expect.check(outcome.result);
  }
  if ("result" in outcome) return `expected a NodeError "${probe.expect.reason}", got ${JSON.stringify(outcome.result)?.slice(0, 200)}`;
  const reason = (outcome.error as { reason?: unknown }).reason;
  return reason === probe.expect.reason ? null : `expected a NodeError "${probe.expect.reason}", got ${describe(outcome.error)}`;
}

function describe(error: unknown): string {
  if (error instanceof Error)
    return `${error.name} ${(error as { reason?: string }).reason ?? ""} ${(error as { code?: string | null }).code ?? ""}: ${error.message}`;
  return String(error);
}

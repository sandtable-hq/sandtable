// Small fakes of the model's interfaces for this feature's tests: a scripted LedgerApi, node
// access, and a server context. Not used outside tests. packages/testkit will replace them once it
// lands with recorded fixtures.

import {
  NodeError,
  type ActiveContract,
  type CollectorService,
  type Env,
  type EventPublisher,
  type LedgerApi,
  type LedgerEvent,
  type LedgerUpdate,
  type NetworkService,
  type NetworkSnapshot,
  type NodeAccess,
  type RecordTimeLookup,
  type ServerContext,
  type UnitSnapshot,
  type UpdateFilter,
} from "@sandtable/model";
import { PRUNED_CODE, type PrunableLedgerApi } from "./collector.ts";

export const SYNC = "global-domain::1220aaaa";
export const T0 = Date.parse("2026-11-30T12:00:00Z");
export const ALICE = "alice::1220a11ce";
export const BOB = "bob::1220b0b";
export const DSO = "dso::1220d50";

export function at(ms: number): string {
  return new Date(ms).toISOString();
}

// A transaction at an offset: a create, then an exercise with a child create, witnessed by `parties`.
export function makeUpdate(offset: number, options: { parties?: string[]; updateId?: string; recordTime?: string; template?: string } = {}): LedgerUpdate {
  const parties = options.parties ?? [ALICE];
  const template = options.template ?? "pkg1:Main:Iou";
  const updateId = options.updateId ?? `update-${offset}`;
  const events: LedgerEvent[] = [
    {
      kind: "exercised",
      eventId: `${updateId}:0`,
      contractId: `contract-${offset}-old`,
      templateId: template,
      interfaceId: null,
      choice: "Transfer",
      consuming: true,
      actingParties: parties.slice(0, 1),
      witnesses: parties,
      argument: { newOwner: parties[parties.length - 1] },
      result: `contract-${offset}`,
      children: [`${updateId}:1`],
    },
    {
      kind: "created",
      eventId: `${updateId}:1`,
      contractId: `contract-${offset}`,
      templateId: template,
      witnesses: parties,
      signatories: parties.slice(0, 1),
      observers: parties.slice(1),
      payload: { amount: String(offset) },
    },
  ];
  return {
    header: {
      unit: "",
      offset,
      updateId,
      kind: "transaction",
      synchronizerId: SYNC,
      recordTime: options.recordTime ?? at(T0 + offset * 1000),
      commandId: null,
      workflowId: null,
      templates: [template],
      witnesses: parties,
      paidTrafficCost: null,
    },
    events,
  };
}

type Page = { updates: LedgerUpdate[]; highestOffset: number };

// A participant's Ledger API, scripted. Pages follow /v2/updates/get-updates-page: offset 0 starts
// at the pruning offset, and a positive offset below it fails with PARTICIPANT_PRUNED_DATA_ACCESSED.
export class FakeLedger implements PrunableLedgerApi {
  updates: LedgerUpdate[] = [];
  prunedUpTo = 0;
  recordTimes: Record<string, string> = {};
  synchronizers = [{ alias: "global", synchronizerId: SYNC }];
  contracts: (ActiveContract & { archivedAtOffset?: number })[] = [];
  knownParties: { party: string; local: boolean }[] = [];
  packageList: { packageId: string; name: string | null; version: string | null }[] = [];
  calls: { method: string; input: unknown }[] = [];
  // Rewrites a page before it is returned, to deliver duplicates or overlaps.
  pageHook: ((page: Page, input: { afterOffset: number; maxPageSize: number }) => Page) | null = null;
  private readonly failures: { method: string; error: Error }[] = [];

  failNext(method: keyof PrunableLedgerApi, error: Error, times = 1): void {
    for (let i = 0; i < times; i += 1) this.failures.push({ method, error });
  }

  add(...updates: LedgerUpdate[]): void {
    this.updates.push(...updates);
    this.updates.sort((a, b) => a.header.offset - b.header.offset);
  }

  // Prunes everything at or below the offset.
  prune(offset: number): void {
    this.prunedUpTo = offset;
    this.updates = this.updates.filter((update) => update.header.offset > offset);
  }

  get end(): number {
    return Math.max(this.prunedUpTo, ...this.updates.map((update) => update.header.offset));
  }

  callsOf(method: keyof PrunableLedgerApi): unknown[] {
    return this.calls.filter((call) => call.method === method).map((call) => call.input);
  }

  async ledgerEnd(synchronizerIds: string[]): Promise<{ offset: number; recordTimes: Record<string, string> }> {
    this.enter("ledgerEnd", synchronizerIds);
    const recordTimes: Record<string, string> = {};
    for (const id of synchronizerIds) if (this.recordTimes[id] !== undefined) recordTimes[id] = this.recordTimes[id];
    return { offset: this.end, recordTimes };
  }

  async latestPrunedOffset(): Promise<number> {
    this.enter("latestPrunedOffset", null);
    return this.prunedUpTo;
  }

  async connectedSynchronizers(): Promise<{ alias: string; synchronizerId: string }[]> {
    this.enter("connectedSynchronizers", null);
    return this.synchronizers;
  }

  async updatesPage(input: { afterOffset: number; maxPageSize: number; filter: UpdateFilter }): Promise<Page> {
    this.enter("updatesPage", input);
    if (input.afterOffset > 0 && input.afterOffset < this.prunedUpTo) {
      throw new NodeError("rejected", `${PRUNED_CODE}(9,0): Updates request from ${input.afterOffset} precedes pruned offset ${this.prunedUpTo}`, PRUNED_CODE);
    }
    const lower = Math.max(input.afterOffset, this.prunedUpTo);
    const updates = this.updates
      .filter((update) => update.header.offset > lower)
      .map((update) => project(update, input.filter))
      .filter((update): update is LedgerUpdate => update !== null)
      .slice(0, input.maxPageSize);
    const last = updates[updates.length - 1];
    let page: Page = { updates, highestOffset: updates.length === input.maxPageSize && last ? last.header.offset : this.end };
    if (this.pageHook) page = this.pageHook(page, input);
    return page;
  }

  async updateById(updateId: string, filter: UpdateFilter): Promise<LedgerUpdate | null> {
    this.enter("updateById", { updateId, filter });
    const update = this.updates.find((u) => u.header.updateId === updateId);
    return update ? project(update, filter) : null;
  }

  async updateByOffset(offset: number, filter: UpdateFilter): Promise<LedgerUpdate | null> {
    this.enter("updateByOffset", { offset, filter });
    const update = this.updates.find((u) => u.header.offset === offset);
    return update ? project(update, filter) : null;
  }

  async recordTimeToOffset(synchronizerId: string, recordTime: string): Promise<RecordTimeLookup> {
    this.enter("recordTimeToOffset", { synchronizerId, recordTime });
    return { kind: "not-found" };
  }

  async activeContracts(input: { atOffset: number; filter: UpdateFilter; pageSize: number; pageToken: string | null }): Promise<{
    contracts: ActiveContract[];
    nextPageToken: string | null;
  }> {
    this.enter("activeContracts", input);
    if (input.atOffset > 0 && input.atOffset < this.prunedUpTo)
      throw new NodeError("rejected", `${PRUNED_CODE}: offset ${input.atOffset} is pruned`, PRUNED_CODE);
    const active = this.contracts
      .filter((c) => (c.createdAtOffset ?? 0) <= input.atOffset && (c.archivedAtOffset === undefined || c.archivedAtOffset > input.atOffset))
      .filter(
        (c) =>
          input.filter.kind === "any-party" ||
          [...c.signatories, ...c.observers].some((p) => input.filter.kind === "parties" && input.filter.parties.includes(p)),
      );
    const start = input.pageToken === null ? 0 : Number(input.pageToken);
    const contracts = active.slice(start, start + input.pageSize).map(({ archivedAtOffset: _archived, ...contract }) => contract);
    const next = start + input.pageSize;
    return { contracts, nextPageToken: next < active.length ? String(next) : null };
  }

  async parties(): Promise<{ party: string; local: boolean }[]> {
    this.enter("parties", null);
    return this.knownParties;
  }

  async ready(): Promise<boolean> {
    return true;
  }
  participantId(): Promise<string> {
    return unused("participantId");
  }
  allocateParty(): Promise<string> {
    return unused("allocateParty");
  }
  users(): Promise<{ id: string; primaryParty: string | null }[]> {
    return unused("users");
  }
  createUser(): Promise<{ created: boolean }> {
    return unused("createUser");
  }
  deleteUser(): Promise<void> {
    return unused("deleteUser");
  }
  setPrimaryParty(): Promise<void> {
    return unused("setPrimaryParty");
  }
  rights(): Promise<never> {
    return unused("rights");
  }
  grantRights(): Promise<void> {
    return unused("grantRights");
  }
  revokeRights(): Promise<void> {
    return unused("revokeRights");
  }
  uploadDar(): Promise<void> {
    return unused("uploadDar");
  }
  async packages(): Promise<{ packageId: string; name: string | null; version: string | null }[]> {
    this.enter("packages", null);
    return this.packageList;
  }
  vetting(): Promise<never> {
    return unused("vetting");
  }
  submit(): Promise<LedgerUpdate> {
    return unused("submit");
  }

  private enter(method: string, input: unknown): void {
    this.calls.push({ method, input });
    const i = this.failures.findIndex((failure) => failure.method === method);
    if (i >= 0) {
      const [failure] = this.failures.splice(i, 1);
      throw (failure as { error: Error }).error;
    }
  }
}

// What a party sees of an update: the events it witnessed. Null when it witnessed none.
function project(update: LedgerUpdate, filter: UpdateFilter): LedgerUpdate | null {
  if (filter.kind === "any-party") return update;
  const events = update.events.filter((event) => event.witnesses.some((party) => filter.parties.includes(party)));
  if (events.length === 0) return null;
  return { header: { ...update.header, witnesses: update.header.witnesses.filter((p) => filter.parties.includes(p)) }, events };
}

function unused(method: string): Promise<never> {
  return Promise.reject(new Error(`${method} is not used by the ledger feature`));
}

export class FakeNodes implements NodeAccess {
  readonly ledgers = new Map<string, FakeLedger>();
  readonly actors: { unit: string; userId: string }[] = [];

  ledger(unit: string, actor: { userId: string }): LedgerApi {
    this.actors.push({ unit, userId: actor.userId });
    const ledger = this.ledgers.get(unit);
    if (!ledger) throw new NodeError("unreachable", `no node for ${unit}`);
    return ledger;
  }

  add(unit: string, ledger = new FakeLedger()): FakeLedger {
    this.ledgers.set(unit, ledger);
    return ledger;
  }

  validatorApp(): never {
    throw new Error("not used by the ledger feature");
  }
  svApp(): never {
    throw new Error("not used by the ledger feature");
  }
  scan(): never {
    throw new Error("not used by the ledger feature");
  }
}

export function unitSnapshot(id: string, overrides: Partial<UnitSnapshot> = {}): UnitSnapshot {
  return {
    id,
    instanceId: `${id}-1`,
    kind: id === "global" ? "sv" : "validator",
    status: "running",
    statusDetail: null,
    activity: null,
    intent: "running",
    inSpec: true,
    hosts: ["canton", "splice"],
    portBase: 20000,
    participantId: `PAR::${id}::1220`,
    operatorParty: null,
    endpoints: [],
    ...overrides,
  };
}

export function networkSnapshot(units: UnitSnapshot[]): NetworkSnapshot {
  return {
    name: "demo",
    instanceId: "net-1",
    layout: "shared",
    specRevision: "rev-1",
    appliedSpecRevision: "rev-1",
    observedAt: at(T0),
    hosts: [],
    units,
    links: [],
    departed: [],
    memory: null,
    apps: [],
  };
}

// A server context whose network is a snapshot the test sets. `setUnits` delivers the new snapshot to
// subscribers, as the daemon does after a change.
export class FakeContext implements ServerContext {
  readonly paths = { specDir: "/work", stateDir: "/work/.sandtable/demo" };
  snapshot: NetworkSnapshot;
  snapshotError: Error | null = null;
  // How often `network.snapshot()` was read.
  snapshotReads = 0;
  private readonly followers = new Set<(snapshot: NetworkSnapshot) => void>();
  envValue: Env = { version: 1, network: "demo", audience: "aud", units: [], apps: [] };
  envError: Error | null = null;
  readonly published: { topic: string; data: unknown }[] = [];
  readonly logs: string[] = [];
  readonly nodes = new FakeNodes();
  readonly network: NetworkService;
  readonly collectors: CollectorService = { status: () => [], headers: () => [] };
  readonly events: EventPublisher;

  constructor(units: UnitSnapshot[]) {
    this.snapshot = networkSnapshot(units);
    this.network = {
      snapshot: async () => {
        this.snapshotReads += 1;
        if (this.snapshotError) throw this.snapshotError;
        return this.snapshot;
      },
      subscribe: (listener) => {
        this.followers.add(listener);
        // The current snapshot soon after subscribing.
        queueMicrotask(() => {
          if (this.followers.has(listener) && !this.snapshotError) listener(this.snapshot);
        });
        return () => {
          this.followers.delete(listener);
        };
      },
      lock: () => Promise.reject(new Error("not used")),
      spec: () => Promise.reject(new Error("not used")),
      state: () => Promise.reject(new Error("not used")),
      env: async () => {
        if (this.envError) throw this.envError;
        return this.envValue;
      },
      token: () => Promise.reject(new Error("not used")),
      change: () => Promise.reject(new Error("not used")),
    };
    this.events = { publish: (topic, data) => void this.published.push({ topic, data }) };
  }

  log(message: string): void {
    this.logs.push(message);
  }

  get subscribers(): number {
    return this.followers.size;
  }

  // Replaces the snapshot and delivers it to subscribers, unless the network cannot be read.
  setUnits(units: UnitSnapshot[]): void {
    this.snapshot = networkSnapshot(units);
    if (this.snapshotError) return;
    for (const listener of [...this.followers]) listener(this.snapshot);
  }
}

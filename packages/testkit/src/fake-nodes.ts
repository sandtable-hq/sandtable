// An in-memory NodeAccess (packages/model/src/nodes.ts): a small world of participants, one per
// unit, on synchronizers run by the sv unit. It keeps the semantics the spike observed on a real
// network (docs/spike-findings.md, F14 to F19) and the model documents:
//
// - Offsets are local to a participant and strictly increasing. An update id and its record time are
//   the same on every participant that sees the update (F19).
// - A transaction is seen by the participants that host one of its stakeholders. Each sees only the
//   events, and the witnesses, of the parties it hosts.
// - updateById returns null when the participant has no such update, or the filter hides it.
// - recordTimeToOffset says "not observed yet" past what the participant has observed, returns the
//   offset of its last update at or before the time, and returns offset 1 for a time before it joined.
// - createUser on an existing user reports created: false. Party allocation records a topology
//   update for the hosting participant.
// - The SV issues onboarding secrets. A validator onboards once per participant: one license, one
//   operator party, even when it resumes with the same secret (F15). Licenses, parties, and vetting
//   outlive a removed participant (F16, F19).
// - Every call needs a user that exists on the participant, and the rights for what it reads or
//   submits. Failures are NodeErrors. Codes are Canton's error codes from docs.canton.network's
//   error code reference, where one applies.
//
// Not modeled: Daml. Every exercise is consuming unless its choice is listed as non-consuming, a
// created contract's signatories are the submission's act-as parties, and its observers are the
// known parties named anywhere in its arguments.

import { createHash } from "node:crypto";
import {
  NodeError,
  partyHint,
  type ActiveContract,
  type Actor,
  type LedgerApi,
  type LedgerCallOptions,
  type LedgerEvent,
  type LedgerRight,
  type LedgerUpdate,
  type NodeAccess,
  type PackageRef,
  type RecordTimeLookup,
  type ScanApi,
  type Submission,
  type SvAppApi,
  type UpdateFilter,
  type UpdateKind,
  type ValidatorAppApi,
  type VettingEntry,
} from "@sandtable/model";
import { fakeFingerprint, fakeHex, systemClock, type Clock } from "./clock.ts";

// The user that is an admin on every participant (PLAN.md section 6.6).
export const ADMIN_USER = "ledger-api-user";

export type NodeApiName = "ledger" | "validator-app" | "sv-app" | "scan";
// up: answers. starting: answers that it is not ready. down: cannot be reached.
export type NodeStatus = "up" | "starting" | "down";

export interface NodeCall {
  api: NodeApiName;
  unit: string | null;
  method: string;
  // The user the call was made as, for Ledger API calls.
  actor: string | null;
  at: string;
}

export interface NodeFault {
  api?: NodeApiName;
  unit?: string;
  method?: string;
  reason: NodeError["reason"];
  code?: string | null;
  message?: string;
  // How many matching calls fail. Defaults to 1.
  times?: number;
}

// Which calls `hangNext` holds. Every field left out matches any.
export interface NodeHang {
  api?: NodeApiName;
  unit?: string;
  method?: string;
  // How many matching calls hang. Defaults to 1.
  times?: number;
}

export interface FakeNodeAccessOptions {
  clock?: Clock;
  // The sv unit's id. Its participant hosts the DSO party.
  sv?: string;
  // Alias of the synchronizer the sv unit runs.
  synchronizer?: string;
  // Defaults to true. False lets every existing user do everything.
  enforceRights?: boolean;
  nonConsumingChoices?: readonly string[];
  // Bytes paid for a confirmation request, from the number of events. Defaults to 1000 + 500 per event.
  trafficCost?: (events: number) => number;
}

// The fake's Ledger API. The model's LedgerApi now has `latestPrunedOffset`, so this adds nothing;
// the name stays for the tests that use it.
export type FakeLedgerApi = LedgerApi;

export interface OnboardResult {
  onboarded: boolean;
  reason: string | null;
}

interface Synchronizer {
  id: string;
  alias: string;
  // Milliseconds of the newest record time on it. 0 before anything happened.
  time: number;
}

interface WorldUpdate {
  updateId: string;
  kind: UpdateKind;
  synchronizerId: string;
  recordTime: number;
  commandId: string | null;
  workflowId: string | null;
  // With every stakeholder as witness.
  events: LedgerEvent[];
  // Witnesses of an update without events, such as a topology transaction.
  witnesses: string[];
  submitter: string | null;
  paidTrafficCost: number | null;
}

interface Entry {
  offset: number;
  update: WorldUpdate;
  // Projected to the parties this participant hosts.
  events: LedgerEvent[];
  witnesses: string[];
}

interface UserRecord {
  primaryParty: string | null;
  rights: LedgerRight[];
}

interface Participant {
  unit: string;
  instance: number;
  participantId: string;
  fingerprint: string;
  status: NodeStatus;
  departed: boolean;
  // Synchronizer id to when it connected, in milliseconds.
  connections: Map<string, number>;
  // Synchronizers this participant ever connected to, departed included.
  everConnected: Set<string>;
  // Lagging: the record time it has observed is frozen per synchronizer.
  frozen: Map<string, number>;
  users: Map<string, UserRecord>;
  packages: Map<string, PackageRef>;
  entries: Entry[];
  prunedOffset: number;
  commands: Map<string, string>;
  validator: { status: NodeStatus; operatorParty: string | null; secret: string | null } | null;
}

interface Contract {
  contractId: string;
  templateId: string;
  synchronizerId: string;
  signatories: string[];
  observers: string[];
  payload: unknown;
  active: boolean;
}

const unique = <T>(items: Iterable<T>): T[] => [...new Set(items)];

export class FakeNodeAccess implements NodeAccess {
  readonly calls: NodeCall[] = [];
  readonly svUnit: string;
  // The synchronizer the sv unit runs.
  readonly synchronizerId: string;
  readonly dsoParty: string;

  readonly #clock: Clock;
  readonly #enforceRights: boolean;
  readonly #nonConsuming: Set<string>;
  readonly #trafficCost: (events: number) => number;
  readonly #participants = new Map<string, Participant>();
  readonly #everyParticipant: Participant[] = [];
  readonly #instances = new Map<string, number>();
  readonly #partyHosts = new Map<string, Participant>();
  readonly #contracts = new Map<string, Contract>();
  readonly #updates = new Map<string, WorldUpdate>();
  readonly #synchronizers = new Map<string, Synchronizer>();
  readonly #secrets = new Map<string, { issuedAt: string; usedBy: string | null }>();
  readonly #licenses: { validatorParty: string; contractId: string }[] = [];
  readonly #vetted = new Map<string, Map<string, PackageRef[]>>();
  readonly #dars = new Map<string, PackageRef[]>();
  readonly #faults: (NodeFault & { remaining: number })[] = [];
  readonly #hangs: (NodeHang & { remaining: number })[] = [];
  // Calls a hang holds, and how to let each go on.
  readonly #held = new Set<() => void>();
  #svStatus: NodeStatus = "up";
  #scanStatus: NodeStatus = "up";
  #counter = 0;

  constructor(options: FakeNodeAccessOptions = {}) {
    this.#clock = options.clock ?? systemClock;
    this.#enforceRights = options.enforceRights ?? true;
    this.#nonConsuming = new Set(options.nonConsumingChoices ?? []);
    this.#trafficCost = options.trafficCost ?? ((events) => 1000 + 500 * events);
    this.svUnit = options.sv ?? "global";
    this.synchronizerId = this.addSynchronizer(options.synchronizer ?? "global");
    this.addParticipant(this.svUnit);
    this.dsoParty = this.allocate(this.svUnit, "DSO");
    // The SV's own validator app, onboarded with the network.
    this.#require(this.svUnit).validator = { status: "up", operatorParty: this.allocate(this.svUnit, "sv"), secret: null };
  }

  // -------------------------------------------------------------------------------------------
  // NodeAccess

  ledger(unit: string, actor: Actor): FakeLedgerApi {
    // Every call takes the model's LedgerCallOptions: an aborted signal rejects with its reason, and a
    // call held by `hangNext` waits for its signal or its timeout.
    const call = async <T>(method: string, options: LedgerCallOptions | undefined, run: (participant: Participant) => T | Promise<T>): Promise<T> => {
      options?.signal?.throwIfAborted();
      this.#record("ledger", unit, method, actor.userId);
      await this.#hang("ledger", unit, method, options);
      this.#fault("ledger", unit, method);
      const participant = this.#participants.get(unit);
      if (!participant || participant.status === "down") throw new NodeError("unreachable", `the participant of ${unit} cannot be reached`);
      if (participant.status === "starting" && method !== "ready") throw new NodeError("unreachable", `the participant of ${unit} is starting`);
      return run(participant);
    };
    return {
      ready: (options) => call("ready", options, (participant) => participant.status === "up"),
      participantId: (options) =>
        call("participantId", options, (participant) => {
          this.#user(participant, actor);
          return participant.participantId;
        }),
      connectedSynchronizers: (options) =>
        call("connectedSynchronizers", options, (participant) => {
          this.#user(participant, actor);
          return [...participant.connections.keys()].map((id) => ({ alias: this.#synchronizers.get(id)!.alias, synchronizerId: id }));
        }),
      ledgerEnd: (synchronizerIds, options) =>
        call("ledgerEnd", options, (participant) => {
          this.#user(participant, actor);
          const visible = this.#visible(participant);
          const recordTimes: Record<string, string> = {};
          for (const id of synchronizerIds) {
            const observed = this.#observed(participant, id);
            if (observed !== null && observed > 0) recordTimes[id] = new Date(observed).toISOString();
          }
          return { offset: visible[visible.length - 1]?.offset ?? 0, recordTimes };
        }),
      latestPrunedOffset: (options) =>
        call("latestPrunedOffset", options, (participant) => {
          this.#user(participant, actor);
          return participant.prunedOffset;
        }),

      parties: (options) =>
        call("parties", options, (participant) => {
          this.#admin(participant, actor);
          return [...this.#partyHosts]
            .filter(([, host]) => [...host.everConnected].some((id) => participant.connections.has(id)))
            .map(([party, host]) => ({ party, local: host === participant }));
        }),
      allocateParty: (input, options) =>
        call("allocateParty", options, (participant) => {
          this.#admin(participant, actor);
          if (input.synchronizerId === undefined && participant.connections.size > 1)
            throw new NodeError(
              "rejected",
              "the participant is connected to several synchronizers: name one",
              "PARTY_ALLOCATION_CANNOT_DETERMINE_SYNCHRONIZER",
            );
          if (input.synchronizerId !== undefined && !participant.connections.has(input.synchronizerId))
            throw new NodeError("not-found", `not connected to ${input.synchronizerId}`, "SYNCHRONIZER_NOT_FOUND");
          if (input.grantActAsTo !== undefined && !participant.users.has(input.grantActAsTo))
            throw new NodeError("not-found", `no user ${input.grantActAsTo}`, "USER_NOT_FOUND");
          const party = this.allocate(unit, input.hint, input.synchronizerId);
          if (input.grantActAsTo !== undefined) participant.users.get(input.grantActAsTo)!.rights.push({ kind: "actAs", party });
          return party;
        }),

      users: (options) =>
        call("users", options, (participant) => {
          this.#admin(participant, actor);
          return [...participant.users].map(([id, user]) => ({ id, primaryParty: user.primaryParty }));
        }),
      createUser: (input, options) =>
        call("createUser", options, (participant) => {
          this.#admin(participant, actor);
          if (participant.users.has(input.id)) return { created: false };
          participant.users.set(input.id, { primaryParty: input.primaryParty ?? null, rights: dedupeRights(input.rights) });
          return { created: true };
        }),
      deleteUser: (userId, options) =>
        call("deleteUser", options, (participant) => {
          this.#admin(participant, actor);
          if (!participant.users.delete(userId)) throw new NodeError("not-found", `no user ${userId}`, "USER_NOT_FOUND");
        }),
      setPrimaryParty: (userId, party, options) =>
        call("setPrimaryParty", options, (participant) => {
          this.#admin(participant, actor);
          const user = participant.users.get(userId);
          if (!user) throw new NodeError("not-found", `no user ${userId}`, "USER_NOT_FOUND");
          user.primaryParty = party;
        }),
      rights: (userId, options) =>
        call("rights", options, (participant) => {
          if (userId !== actor.userId) this.#admin(participant, actor);
          else this.#user(participant, actor);
          const user = participant.users.get(userId);
          if (!user) throw new NodeError("not-found", `no user ${userId}`, "USER_NOT_FOUND");
          return user.rights.map((right) => ({ ...right }));
        }),
      grantRights: (userId, rights, options) =>
        call("grantRights", options, (participant) => {
          this.#admin(participant, actor);
          const user = participant.users.get(userId);
          if (!user) throw new NodeError("not-found", `no user ${userId}`, "USER_NOT_FOUND");
          user.rights = dedupeRights([...user.rights, ...rights]);
        }),
      revokeRights: (userId, rights, options) =>
        call("revokeRights", options, (participant) => {
          this.#admin(participant, actor);
          const user = participant.users.get(userId);
          if (!user) throw new NodeError("not-found", `no user ${userId}`, "USER_NOT_FOUND");
          const revoked = new Set(rights.map(rightKey));
          user.rights = user.rights.filter((right) => !revoked.has(rightKey(right)));
        }),

      uploadDar: (dar, upload, options) =>
        call("uploadDar", options, (participant) => {
          this.#admin(participant, actor);
          if (upload.synchronizerId !== undefined && !participant.connections.has(upload.synchronizerId))
            throw new NodeError("rejected", `not connected to ${upload.synchronizerId}`, "PACKAGE_SERVICE_NOT_CONNECTED_TO_SYNCHRONIZER");
          const packages = this.#packagesOf(dar);
          for (const ref of packages) participant.packages.set(ref.packageId, ref);
          if (upload.vetAllPackages) {
            const targets = upload.synchronizerId !== undefined ? [upload.synchronizerId] : [...participant.connections.keys()];
            for (const id of targets) this.#vet(participant, id, packages);
          }
        }),
      packages: (options) =>
        call("packages", options, (participant) => {
          this.#user(participant, actor);
          return [...participant.packages.values()].map((ref) => ({ ...ref }));
        }),
      vetting: (options) =>
        call("vetting", options, (participant) => {
          this.#user(participant, actor);
          const entries: VettingEntry[] = [];
          for (const synchronizerId of participant.connections.keys()) {
            for (const other of this.#everyParticipant) {
              if (!other.everConnected.has(synchronizerId)) continue;
              entries.push({
                participantId: other.participantId,
                unit: other.departed ? null : other.unit,
                synchronizerId,
                packages: (this.#vetted.get(other.participantId)?.get(synchronizerId) ?? []).map((ref) => ({ ...ref })),
              });
            }
          }
          return entries;
        }),

      updatesPage: (input, options) =>
        call("updatesPage", options, (participant) => {
          this.#reader(participant, actor, input.filter);
          this.#checkPruned(participant, input.afterOffset);
          const visible = this.#visible(participant);
          const updates: LedgerUpdate[] = [];
          let highestOffset = visible[visible.length - 1]?.offset ?? input.afterOffset;
          for (const entry of visible) {
            if (entry.offset <= input.afterOffset) continue;
            const update = this.#project(unit, entry, input.filter);
            if (!update) continue;
            updates.push(update);
            if (updates.length >= input.maxPageSize) {
              highestOffset = entry.offset;
              break;
            }
          }
          return { updates, highestOffset: Math.max(highestOffset, input.afterOffset) };
        }),
      updateById: (updateId, filter, options) =>
        call("updateById", options, (participant) => {
          this.#reader(participant, actor, filter);
          const entry = this.#visible(participant).find((item) => item.update.updateId === updateId);
          if (!entry || entry.offset <= participant.prunedOffset) return null;
          return this.#project(unit, entry, filter);
        }),
      updateByOffset: (offset, filter, options) =>
        call("updateByOffset", options, (participant) => {
          this.#reader(participant, actor, filter);
          this.#checkPruned(participant, offset - 1);
          const entry = this.#visible(participant).find((item) => item.offset === offset);
          return entry ? this.#project(unit, entry, filter) : null;
        }),
      recordTimeToOffset: (synchronizerId, recordTime, options) =>
        call("recordTimeToOffset", options, (participant): RecordTimeLookup => {
          this.#user(participant, actor);
          const observed = this.#observed(participant, synchronizerId);
          if (observed === null) return { kind: "not-found" };
          const time = new Date(recordTime).getTime();
          if (time > observed) return { kind: "not-observed-yet" };
          const onSynchronizer = this.#visible(participant).filter((entry) => entry.update.synchronizerId === synchronizerId);
          const pruned = onSynchronizer.filter((entry) => entry.offset <= participant.prunedOffset);
          if (pruned.length > 0 && time <= pruned[pruned.length - 1]!.update.recordTime) return { kind: "not-found" };
          const before = onSynchronizer.filter((entry) => entry.update.recordTime <= time);
          // A time before the participant's first update returns offset 1 (spike, F19).
          return { kind: "offset", offset: before[before.length - 1]?.offset ?? 1 };
        }),
      activeContracts: (input, options) =>
        call("activeContracts", options, (participant) => {
          this.#reader(participant, actor, input.filter);
          const visible = this.#visible(participant);
          const end = visible[visible.length - 1]?.offset ?? 0;
          if (input.atOffset > end) throw new NodeError("rejected", `offset ${input.atOffset} is after the ledger end ${end}`, "OFFSET_AFTER_LEDGER_END");
          this.#checkPruned(participant, input.atOffset);
          const active = new Map<string, ActiveContract>();
          for (const entry of visible) {
            if (entry.offset > input.atOffset) break;
            const update = this.#project(unit, entry, input.filter);
            for (const event of update?.events ?? []) {
              if (event.kind === "created")
                active.set(event.contractId, {
                  contractId: event.contractId,
                  templateId: event.templateId,
                  synchronizerId: entry.update.synchronizerId,
                  signatories: [...event.signatories],
                  observers: [...event.observers],
                  payload: event.payload,
                  createdAtOffset: entry.offset,
                });
              if ((event.kind === "exercised" && event.consuming) || event.kind === "archived") active.delete(event.contractId);
            }
          }
          const all = [...active.values()];
          const start = input.pageToken === null ? 0 : Number.parseInt(input.pageToken, 10);
          if (!Number.isInteger(start) || start < 0 || start > all.length) throw new NodeError("rejected", "invalid page token", "INVALID_ACS_PAGE_TOKEN");
          const page = all.slice(start, start + input.pageSize);
          return { contracts: page, nextPageToken: start + page.length < all.length ? String(start + page.length) : null };
        }),

      submit: (submission, options) =>
        call("submit", options, (participant) => {
          this.#submitter(participant, actor, submission);
          return this.#submit(participant, submission);
        }),
    };
  }

  validatorApp(unit: string): ValidatorAppApi {
    const app = (method: string): NonNullable<Participant["validator"]> => {
      this.#record("validator-app", unit, method, null);
      this.#fault("validator-app", unit, method);
      const validator = this.#participants.get(unit)?.validator;
      if (!validator || validator.status === "down") throw new NodeError("unreachable", `the validator app of ${unit} cannot be reached`);
      return validator;
    };
    return {
      ready: async () => {
        const validator = app("ready");
        return validator.status === "up" && validator.operatorParty !== null;
      },
      operatorParty: async () => {
        const validator = app("operatorParty");
        if (validator.status === "starting") throw new NodeError("unreachable", `the validator app of ${unit} is starting`);
        if (validator.operatorParty === null) throw new NodeError("not-found", `${unit} has not onboarded`);
        return validator.operatorParty;
      },
    };
  }

  svApp(): SvAppApi {
    const sv = (method: string): void => {
      this.#record("sv-app", this.svUnit, method, null);
      this.#fault("sv-app", this.svUnit, method);
      if (this.#svStatus === "down") throw new NodeError("unreachable", "the SV app cannot be reached");
    };
    return {
      ready: async () => {
        sv("ready");
        return this.#svStatus === "up";
      },
      issueOnboardingSecret: async () => {
        sv("issueOnboardingSecret");
        if (this.#svStatus !== "up") throw new NodeError("unreachable", "the SV app is starting");
        return this.issueSecret();
      },
    };
  }

  scan(): ScanApi {
    const scan = (method: string): void => {
      this.#record("scan", this.svUnit, method, null);
      this.#fault("scan", this.svUnit, method);
      if (this.#scanStatus === "down") throw new NodeError("unreachable", "Scan cannot be reached");
    };
    return {
      ready: async () => {
        scan("ready");
        return this.#scanStatus === "up";
      },
      validatorLicenses: async () => {
        scan("validatorLicenses");
        if (this.#scanStatus !== "up") throw new NodeError("unreachable", "Scan is starting");
        return [...this.#licenses].reverse().map((license) => ({ ...license }));
      },
    };
  }

  // -------------------------------------------------------------------------------------------
  // Building the world. These act directly, without rights or recorded calls.

  addSynchronizer(alias: string): string {
    const id = `${alias}::${fakeFingerprint(`synchronizer:${alias}`)}`;
    if (!this.#synchronizers.has(id)) this.#synchronizers.set(id, { id, alias, time: 0 });
    return id;
  }

  // A participant for the unit, connected to the given synchronizers (aliases or ids), the sv's by
  // default, with the admin user. A unit added again after removal gets a new participant id.
  addParticipant(unit: string, options: { synchronizers?: readonly string[]; status?: NodeStatus } = {}): string {
    const existing = this.#participants.get(unit);
    if (existing) return existing.participantId;
    const instance = (this.#instances.get(unit) ?? 0) + 1;
    this.#instances.set(unit, instance);
    const fingerprint = fakeFingerprint(`participant:${unit}:${instance}`);
    const participant: Participant = {
      unit,
      instance,
      participantId: `${unit}::${fingerprint}`,
      fingerprint,
      status: options.status ?? "up",
      departed: false,
      connections: new Map(),
      everConnected: new Set(),
      frozen: new Map(),
      users: new Map([[ADMIN_USER, { primaryParty: null, rights: [{ kind: "participantAdmin" }] }]]),
      packages: new Map(),
      entries: [],
      prunedOffset: 0,
      commands: new Map(),
      validator: { status: "starting", operatorParty: null, secret: null },
    };
    this.#participants.set(unit, participant);
    this.#everyParticipant.push(participant);
    for (const synchronizer of options.synchronizers ?? [this.#synchronizerAt(0)]) this.connect(unit, synchronizer);
    return participant.participantId;
  }

  // A participant whose validator app has onboarded with a fresh secret.
  addValidator(unit: string, options: { synchronizers?: readonly string[] } = {}): { participantId: string; operatorParty: string } {
    const participantId = this.addParticipant(unit, options);
    const result = this.startValidator(unit, this.issueSecret());
    if (!result.onboarded) throw new Error(`could not onboard ${unit}: ${result.reason}`);
    return { participantId, operatorParty: this.#participants.get(unit)!.validator!.operatorParty! };
  }

  issueSecret(): string {
    this.#counter += 1;
    const secret = `onboarding-${fakeHex(`secret:${this.#counter}`, 48)}`;
    this.#secrets.set(secret, { issuedAt: this.#clock.now().toISOString(), usedBy: null });
    return secret;
  }

  // What the validator app does when its host starts with this secret. A secret the SV never issued,
  // or one another participant used, leaves the app not ready (spike, F15). Onboarding again with
  // the secret it already used changes nothing.
  startValidator(unit: string, secret: string): OnboardResult {
    this.addParticipant(unit);
    const participant = this.#participants.get(unit)!;
    const validator = participant.validator;
    if (!validator || unit === this.svUnit) throw new Error(`${unit} is the sv unit, which onboards no one`);
    const record = this.#secrets.get(secret);
    if (!record) {
      validator.status = "starting";
      return { onboarded: false, reason: "the SV did not issue this secret" };
    }
    if (record.usedBy !== null && record.usedBy !== participant.participantId) {
      validator.status = "starting";
      return { onboarded: false, reason: "the secret was used by another participant" };
    }
    record.usedBy = participant.participantId;
    if (validator.operatorParty === null) validator.operatorParty = this.allocate(unit, partyHint(unit));
    if (!this.#licenses.some((license) => license.validatorParty === validator.operatorParty)) {
      this.#counter += 1;
      this.#licenses.push({ validatorParty: validator.operatorParty, contractId: `00${fakeHex(`license:${this.#counter}`, 64)}` });
    }
    validator.status = "up";
    validator.secret = secret;
    return { onboarded: true, reason: null };
  }

  // The unit leaves: its participant can no longer be reached, and adding the unit again creates a
  // new one. Its parties, vetting, and license stay on the synchronizer (spike, F16).
  removeParticipant(unit: string): void {
    const participant = this.#participants.get(unit);
    if (!participant) return;
    participant.departed = true;
    participant.status = "down";
    if (participant.validator) participant.validator.status = "down";
    participant.connections.clear();
    this.#participants.delete(unit);
  }

  setParticipantStatus(unit: string, status: NodeStatus): void {
    this.#require(unit).status = status;
  }

  setValidatorAppStatus(unit: string, status: NodeStatus): void {
    const validator = this.#require(unit).validator;
    if (!validator) throw new Error(`${unit} has no validator app`);
    validator.status = status;
  }

  // The shared hosts going down or coming up: every participant and validator app at once.
  setAllStatus(status: NodeStatus): void {
    for (const participant of this.#participants.values()) {
      participant.status = status;
      if (participant.validator && (status !== "up" || participant.validator.operatorParty !== null)) participant.validator.status = status;
    }
    this.#svStatus = status;
    this.#scanStatus = status;
  }

  setSvStatus(status: NodeStatus): void {
    this.#svStatus = status;
  }

  setScanStatus(status: NodeStatus): void {
    this.#scanStatus = status;
  }

  connect(unit: string, synchronizer: string): void {
    const participant = this.#require(unit);
    const id = this.#synchronizerId(synchronizer);
    participant.connections.set(id, this.#clock.now().getTime());
    participant.everConnected.add(id);
  }

  disconnect(unit: string, synchronizer: string): void {
    this.#require(unit).connections.delete(this.#synchronizerId(synchronizer));
  }

  // Allocates a party on the unit's participant and records the topology update.
  allocate(unit: string, hint: string, synchronizer?: string): string {
    const participant = this.#require(unit);
    const party = `${hint}::${participant.fingerprint}`;
    if (this.#partyHosts.has(party)) throw new NodeError("conflict", `party ${party} already exists`);
    this.#partyHosts.set(party, participant);
    const synchronizerId = synchronizer === undefined ? [...participant.connections.keys()][0] : this.#synchronizerId(synchronizer);
    if (synchronizerId !== undefined)
      this.#append({ kind: "topology", synchronizerId, events: [], witnesses: [party], commandId: null, submitter: null }, [participant]);
    return party;
  }

  createUser(unit: string, id: string, rights: readonly LedgerRight[] = [], primaryParty: string | null = null): void {
    this.#require(unit).users.set(id, { primaryParty, rights: dedupeRights(rights) });
  }

  // The packages a DAR's bytes stand for. Unregistered bytes are one package named by their sha256.
  registerDar(dar: Uint8Array, packages: readonly PackageRef[]): void {
    this.#dars.set(
      sha256(dar),
      packages.map((ref) => ({ ...ref })),
    );
  }

  // Submits as the unit's participant, without checking any user's rights.
  submitAs(unit: string, submission: Partial<Submission> & Pick<Submission, "actAs" | "commands">): LedgerUpdate {
    this.#counter += 1;
    return this.#submit(this.#require(unit), { readAs: [], commandId: `cmd-${this.#counter}`, synchronizerId: null, ...submission });
  }

  // An update the fake cannot make by itself, such as a reassignment: one update id, delivered to the
  // given units or to every participant hosting one of the witnesses.
  appendUpdate(input: { kind: UpdateKind; synchronizer?: string; witnesses: readonly string[]; events?: LedgerEvent[]; units?: readonly string[] }): string {
    const synchronizerId = input.synchronizer === undefined ? this.synchronizerId : this.#synchronizerId(input.synchronizer);
    const targets = input.units?.map((unit) => this.#require(unit));
    return this.#append(
      { kind: input.kind, synchronizerId, events: input.events ?? [], witnesses: [...input.witnesses], commandId: null, submitter: null },
      targets,
    ).updateId;
  }

  // Time passes on the synchronizer without an update, as with time proofs: idle participants
  // observe it too.
  tick(synchronizer?: string): void {
    const sync = this.#synchronizers.get(synchronizer === undefined ? this.synchronizerId : this.#synchronizerId(synchronizer))!;
    sync.time = Math.max(sync.time + 1, this.#clock.now().getTime());
  }

  // The participant stops observing new record times on its synchronizers. Updates after that are
  // held back until it catches up.
  lag(unit: string): void {
    const participant = this.#require(unit);
    for (const id of participant.connections.keys()) participant.frozen.set(id, this.#synchronizers.get(id)!.time);
  }

  catchUp(unit: string): void {
    this.#require(unit).frozen.clear();
  }

  // Prunes the participant's ledger up to and including the offset.
  prune(unit: string, upToOffset: number): void {
    this.#require(unit).prunedOffset = upToOffset;
  }

  // The next matching calls throw a NodeError.
  failNext(fault: NodeFault): void {
    this.#faults.push({ ...fault, remaining: fault.times ?? 1 });
  }

  // The next matching Ledger API calls do not answer, as a node that stopped answering. A held call
  // rejects with its signal's reason when the signal aborts, and with NodeError "unreachable", code
  // TIMEOUT, when its timeoutMs passes. Without either it waits until `releaseHung`.
  hangNext(hang: NodeHang = {}): void {
    this.#hangs.push({ ...hang, remaining: hang.times ?? 1 });
  }

  // Lets every held call go on and answer, late.
  releaseHung(): void {
    for (const release of [...this.#held]) release();
  }

  // How many calls a hang holds now.
  get hungCalls(): number {
    return this.#held.size;
  }

  // -------------------------------------------------------------------------------------------
  // Inspecting

  participantIdOf(unit: string): string {
    return this.#require(unit).participantId;
  }

  operatorPartyOf(unit: string): string | null {
    return this.#require(unit).validator?.operatorParty ?? null;
  }

  // Parties hosted on the unit's participant.
  partiesOn(unit: string): string[] {
    const participant = this.#require(unit);
    return [...this.#partyHosts].filter(([, host]) => host === participant).map(([party]) => party);
  }

  units(): string[] {
    return [...this.#participants.keys()];
  }

  licenses(): { validatorParty: string; contractId: string }[] {
    return this.#licenses.map((license) => ({ ...license }));
  }

  issuedSecrets(): { secret: string; issuedAt: string; usedBy: string | null }[] {
    return [...this.#secrets].map(([secret, record]) => ({ secret, ...record }));
  }

  ledgerEndOf(unit: string): number {
    const visible = this.#visible(this.#require(unit));
    return visible[visible.length - 1]?.offset ?? 0;
  }

  // "api unit method" for each call, for short assertions.
  callLog(): string[] {
    return this.calls.map((call) => `${call.api} ${call.unit ?? "-"} ${call.method}`);
  }

  // -------------------------------------------------------------------------------------------

  #record(api: NodeApiName, unit: string | null, method: string, actor: string | null): void {
    this.calls.push({ api, unit, method, actor, at: this.#clock.now().toISOString() });
  }

  #fault(api: NodeApiName, unit: string, method: string): void {
    const index = this.#faults.findIndex(
      (fault) =>
        (fault.api === undefined || fault.api === api) &&
        (fault.unit === undefined || fault.unit === unit) &&
        (fault.method === undefined || fault.method === method),
    );
    if (index < 0) return;
    const fault = this.#faults[index]!;
    fault.remaining -= 1;
    if (fault.remaining <= 0) this.#faults.splice(index, 1);
    throw new NodeError(fault.reason, fault.message ?? `scripted ${fault.reason} for ${api} ${unit} ${method}`, fault.code ?? null);
  }

  async #hang(api: NodeApiName, unit: string, method: string, options: LedgerCallOptions | undefined): Promise<void> {
    const index = this.#hangs.findIndex(
      (hang) =>
        (hang.api === undefined || hang.api === api) &&
        (hang.unit === undefined || hang.unit === unit) &&
        (hang.method === undefined || hang.method === method),
    );
    if (index < 0) return;
    const hang = this.#hangs[index]!;
    hang.remaining -= 1;
    if (hang.remaining <= 0) this.#hangs.splice(index, 1);
    await new Promise<void>((resolve, reject) => {
      const signal = options?.signal;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const settle = (error: unknown): void => {
        this.#held.delete(release);
        clearTimeout(timer);
        signal?.removeEventListener("abort", aborted);
        if (error === undefined) resolve();
        else reject(error);
      };
      const release = (): void => settle(undefined);
      const aborted = (): void => settle(signal?.reason);
      this.#held.add(release);
      signal?.addEventListener("abort", aborted, { once: true });
      if (options?.timeoutMs !== undefined)
        timer = setTimeout(
          () => settle(new NodeError("unreachable", `${api} ${unit} ${method}: no answer within ${options.timeoutMs} ms`, "TIMEOUT")),
          options.timeoutMs,
        );
    });
  }

  #require(unit: string): Participant {
    const participant = this.#participants.get(unit);
    if (!participant) throw new Error(`no participant for ${unit}`);
    return participant;
  }

  #synchronizerAt(index: number): string {
    return [...this.#synchronizers.keys()][index]!;
  }

  #synchronizerId(aliasOrId: string): string {
    if (this.#synchronizers.has(aliasOrId)) return aliasOrId;
    const found = [...this.#synchronizers.values()].find((sync) => sync.alias === aliasOrId);
    if (!found) throw new Error(`no synchronizer ${aliasOrId}`);
    return found.id;
  }

  // The newest record time the participant has observed on the synchronizer, or null when it is not
  // connected to it.
  #observed(participant: Participant, synchronizerId: string): number | null {
    if (!participant.connections.has(synchronizerId)) return null;
    return participant.frozen.get(synchronizerId) ?? this.#synchronizers.get(synchronizerId)!.time;
  }

  // Entries the participant has processed: those up to the first one past what it has observed.
  #visible(participant: Participant): Entry[] {
    const visible: Entry[] = [];
    for (const entry of participant.entries) {
      const frozen = participant.frozen.get(entry.update.synchronizerId);
      if (frozen !== undefined && entry.update.recordTime > frozen) break;
      visible.push(entry);
    }
    return visible;
  }

  #checkPruned(participant: Participant, afterOffset: number): void {
    if (afterOffset < participant.prunedOffset)
      throw new NodeError("rejected", `offsets up to ${participant.prunedOffset} are pruned`, "PARTICIPANT_PRUNED_DATA_ACCESSED");
  }

  #rights(participant: Participant, actor: Actor): LedgerRight[] {
    const user = participant.users.get(actor.userId);
    if (!user) throw new NodeError("unauthorized", `no user ${actor.userId} on ${participant.unit}`, "UNAUTHENTICATED");
    return user.rights;
  }

  #user(participant: Participant, actor: Actor): void {
    if (this.#enforceRights) this.#rights(participant, actor);
  }

  #admin(participant: Participant, actor: Actor): void {
    if (!this.#enforceRights) return;
    if (!this.#rights(participant, actor).some((right) => right.kind === "participantAdmin"))
      throw new NodeError("unauthorized", `${actor.userId} is not a participant admin on ${participant.unit}`, "PERMISSION_DENIED");
  }

  #canRead(rights: readonly LedgerRight[], party: string): boolean {
    return rights.some(
      (right) =>
        right.kind === "readAsAnyParty" || right.kind === "actAsAnyParty" || ((right.kind === "readAs" || right.kind === "actAs") && right.party === party),
    );
  }

  #reader(participant: Participant, actor: Actor, filter: UpdateFilter): void {
    // The real client refuses an empty party list before sending anything.
    if (filter.kind === "parties" && filter.parties.length === 0) throw new TypeError("a party filter names at least one party");
    if (!this.#enforceRights) return;
    const rights = this.#rights(participant, actor);
    if (filter.kind === "any-party") {
      if (!rights.some((right) => right.kind === "readAsAnyParty" || right.kind === "actAsAnyParty"))
        throw new NodeError("unauthorized", `${actor.userId} cannot read as any party on ${participant.unit}`, "PERMISSION_DENIED");
      return;
    }
    const denied = filter.parties.filter((party) => !this.#canRead(rights, party));
    if (denied.length > 0) throw new NodeError("unauthorized", `${actor.userId} cannot read as ${denied.join(", ")}`, "PERMISSION_DENIED");
  }

  #submitter(participant: Participant, actor: Actor, submission: Submission): void {
    if (!this.#enforceRights) return;
    const rights = this.#rights(participant, actor);
    const cannotAct = submission.actAs.filter(
      (party) => !rights.some((right) => right.kind === "actAsAnyParty" || (right.kind === "actAs" && right.party === party)),
    );
    if (cannotAct.length > 0) throw new NodeError("unauthorized", `${actor.userId} cannot act as ${cannotAct.join(", ")}`, "PERMISSION_DENIED");
    const cannotRead = submission.readAs.filter((party) => !this.#canRead(rights, party));
    if (cannotRead.length > 0) throw new NodeError("unauthorized", `${actor.userId} cannot read as ${cannotRead.join(", ")}`, "PERMISSION_DENIED");
  }

  #packagesOf(dar: Uint8Array): PackageRef[] {
    const sum = sha256(dar);
    return (this.#dars.get(sum) ?? [{ packageId: sum, name: null, version: null }]).map((ref) => ({ ...ref }));
  }

  #vet(participant: Participant, synchronizerId: string, packages: readonly PackageRef[]): void {
    const bySynchronizer = this.#vetted.get(participant.participantId) ?? new Map<string, PackageRef[]>();
    const current = bySynchronizer.get(synchronizerId) ?? [];
    bySynchronizer.set(synchronizerId, [...current, ...packages.filter((ref) => !current.some((known) => known.packageId === ref.packageId))]);
    this.#vetted.set(participant.participantId, bySynchronizer);
  }

  #submit(participant: Participant, submission: Submission): LedgerUpdate {
    const readers: UpdateFilter = { kind: "parties", parties: unique([...submission.actAs, ...submission.readAs]) };
    const earlier = participant.commands.get(submission.commandId);
    if (earlier !== undefined) {
      const entry = participant.entries.find((item) => item.update.updateId === earlier)!;
      return this.#project(participant.unit, entry, readers)!;
    }
    const notHosted = submission.actAs.filter((party) => this.#partyHosts.get(party) !== participant);
    if (notHosted.length > 0) throw new NodeError("rejected", `not hosted on ${participant.unit}: ${notHosted.join(", ")}`, "UNKNOWN_SUBMITTERS");
    const synchronizerId = submission.synchronizerId ?? [...participant.connections.keys()][0];
    if (synchronizerId === undefined || !participant.connections.has(synchronizerId))
      throw new NodeError("rejected", `${participant.unit} is not connected to ${synchronizerId ?? "any synchronizer"}`, "NOT_CONNECTED_TO_SYNCHRONIZER");

    this.#counter += 1;
    const updateKey = `update:${this.#counter}`;
    const events: LedgerEvent[] = [];
    const created: Contract[] = [];
    const archived: Contract[] = [];
    submission.commands.forEach((command, index) => {
      const eventId = `#${fakeFingerprint(updateKey)}:${index}`;
      if (command.kind === "create") {
        const signatories = unique(submission.actAs);
        const observers = unique(partiesIn(command.arguments, (value) => this.#partyHosts.has(value))).filter((party) => !signatories.includes(party));
        const contractId = `00${fakeHex(`contract:${updateKey}:${index}`, 64)}`;
        created.push({ contractId, templateId: command.templateId, synchronizerId, signatories, observers, payload: command.arguments, active: true });
        events.push({
          kind: "created",
          eventId,
          contractId,
          templateId: command.templateId,
          witnesses: [...signatories, ...observers],
          signatories,
          observers,
          payload: command.arguments,
        });
        return;
      }
      const contract = this.#contracts.get(command.contractId) ?? created.find((item) => item.contractId === command.contractId);
      const visible = contract && [...contract.signatories, ...contract.observers].some((party) => [...submission.actAs, ...submission.readAs].includes(party));
      if (!contract || !contract.active || !visible)
        throw new NodeError("rejected", `contract ${command.contractId} is not active or not visible`, "CONTRACT_NOT_FOUND");
      const consuming = !this.#nonConsuming.has(command.choice);
      const actingParties = unique(submission.actAs);
      const witnesses = unique([...actingParties, ...contract.signatories, ...(consuming ? contract.observers : [])]);
      if (consuming) archived.push(contract);
      events.push({
        kind: "exercised",
        eventId,
        contractId: contract.contractId,
        templateId: command.templateId,
        interfaceId: null,
        choice: command.choice,
        consuming,
        actingParties,
        witnesses,
        argument: command.argument,
        result: null,
        children: [],
      });
    });
    // Nothing changes until every command is known to be valid.
    for (const contract of created) this.#contracts.set(contract.contractId, contract);
    for (const contract of archived) contract.active = false;
    const update = this.#append(
      { kind: "transaction", synchronizerId, events, witnesses: [], commandId: submission.commandId, submitter: participant.participantId, updateKey },
      undefined,
    );
    participant.commands.set(submission.commandId, update.updateId);
    const entry = participant.entries.find((item) => item.update.updateId === update.updateId)!;
    return this.#project(participant.unit, entry, readers)!;
  }

  // Records an update and delivers it to the participants that see it, each with its next offset.
  #append(
    input: Pick<WorldUpdate, "kind" | "synchronizerId" | "events" | "witnesses" | "commandId" | "submitter"> & { updateKey?: string },
    targets: Participant[] | undefined,
  ): WorldUpdate {
    if (input.updateKey === undefined) this.#counter += 1;
    const sync = this.#synchronizers.get(input.synchronizerId)!;
    sync.time = Math.max(sync.time + 1, this.#clock.now().getTime());
    const update: WorldUpdate = {
      updateId: fakeFingerprint(input.updateKey ?? `update:${this.#counter}`),
      kind: input.kind,
      synchronizerId: input.synchronizerId,
      recordTime: sync.time,
      commandId: input.commandId,
      workflowId: null,
      events: input.events,
      witnesses: input.witnesses,
      submitter: input.submitter,
      paidTrafficCost: input.submitter === null ? null : this.#trafficCost(input.events.length),
    };
    this.#updates.set(update.updateId, update);
    const allWitnesses = unique([...update.witnesses, ...update.events.flatMap((event) => event.witnesses)]);
    for (const participant of targets ?? this.#participants.values()) {
      if (!participant.connections.has(update.synchronizerId)) continue;
      const hosted = new Set(allWitnesses.filter((party) => this.#partyHosts.get(party) === participant));
      if (hosted.size === 0 && targets === undefined) continue;
      const events = update.events
        .map((event) => ({ ...event, witnesses: event.witnesses.filter((party) => hosted.has(party)) }))
        .filter((event) => event.witnesses.length > 0);
      const witnesses = targets === undefined ? [...hosted] : allWitnesses;
      participant.entries.push({ offset: (participant.entries[participant.entries.length - 1]?.offset ?? 0) + 1, update, events, witnesses });
    }
    return update;
  }

  #project(unit: string, entry: Entry, filter: UpdateFilter): LedgerUpdate | null {
    const allowed = filter.kind === "any-party" ? null : new Set(filter.parties);
    const keep = (parties: readonly string[]): string[] => (allowed === null ? [...parties] : parties.filter((party) => allowed.has(party)));
    const events = entry.events.map((event) => ({ ...event, witnesses: keep(event.witnesses) })).filter((event) => event.witnesses.length > 0);
    const witnesses = keep(entry.witnesses);
    if (witnesses.length === 0) return null;
    const submitted = entry.update.submitter !== null && this.#participants.get(unit)?.participantId === entry.update.submitter;
    return {
      header: {
        unit,
        offset: entry.offset,
        updateId: entry.update.updateId,
        kind: entry.update.kind,
        synchronizerId: entry.update.synchronizerId,
        recordTime: new Date(entry.update.recordTime).toISOString(),
        commandId: submitted ? entry.update.commandId : null,
        workflowId: entry.update.workflowId,
        templates: unique(events.map((event) => event.templateId)),
        witnesses,
        paidTrafficCost: submitted ? entry.update.paidTrafficCost : null,
      },
      events,
    };
  }
}

function rightKey(right: LedgerRight): string {
  return "party" in right ? `${right.kind}:${right.party}` : right.kind;
}

function dedupeRights(rights: readonly LedgerRight[]): LedgerRight[] {
  const seen = new Map<string, LedgerRight>();
  for (const right of rights) seen.set(rightKey(right), { ...right });
  return [...seen.values()];
}

// Every string in a value that passes the test, at any depth.
function partiesIn(value: unknown, isParty: (value: string) => boolean): string[] {
  if (typeof value === "string") return isParty(value) ? [value] : [];
  if (Array.isArray(value)) return value.flatMap((item) => partiesIn(item, isParty));
  if (typeof value === "object" && value !== null) return Object.values(value).flatMap((item) => partiesIn(item, isParty));
  return [];
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

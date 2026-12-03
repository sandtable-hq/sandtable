// What Sandtable needs from the nodes, for M1 and M2. packages/canton-client implements these
// over the JSON Ledger API and the Splice HTTP APIs, and is the only code that speaks their wire
// formats. Unit kinds, layouts, services, and features use these interfaces and never a client.
//
// Every Ledger API call is made as an explicit actor: the user id that signs the request's token.
// The Admin API (gRPC) is not part of this surface. It arrives with M3.

import type { ActiveContract, LedgerRight, LedgerUpdate, PackageRef, RecordTimeLookup, Submission, UpdateFilter, VettingEntry } from "./ledger.ts";

export interface Actor {
  userId: string;
}

export interface NodeAccess {
  ledger(unit: string, actor: Actor): LedgerApi;
  validatorApp(unit: string): ValidatorAppApi;
  // The sv unit's apps.
  svApp(): SvAppApi;
  scan(): ScanApi;
  // A unit's Admin APIs: its participant's, and for the sv unit its sequencer's and mediator's.
  // Optional until every NodeAccess implementation has it. A caller that finds it missing reports
  // what it would have read as unknown.
  admin?(unit: string): AdminApi;
}

// Thrown by every implementation, so callers can tell failures apart without reading messages.
// "unreachable" and "unauthorized" make a reader report unknown, never absent. `code` is the
// upstream error id when there is one, such as UPDATE_NOT_FOUND or PARTICIPANT_PRUNED_DATA_ACCESSED.
export class NodeError extends Error {
  readonly reason: "unreachable" | "unauthorized" | "not-found" | "conflict" | "rejected" | "protocol";
  readonly code: string | null;
  constructor(reason: NodeError["reason"], message: string, code: string | null = null) {
    super(message);
    this.name = "NodeError";
    this.reason = reason;
    this.code = code;
  }
}

// What every LedgerApi call accepts as its optional last argument. `signal` cancels the call and
// every request it makes: the call rejects with the signal's reason, as it is, since cancelling is
// not a failure of the node. `timeoutMs` bounds the whole call, which may make several requests (a
// paged list, say), and may only shorten the implementation's own limits; running out of time is a
// NodeError "unreachable" with code TIMEOUT. The same shape as the runtime driver's CallOptions.
export interface LedgerCallOptions {
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
}

// `ready()` on every API: false when the node answers 503, does not answer, or has no endpoint;
// it throws a NodeError on 401 or 404, which mean the request itself is wrong.
export interface LedgerApi {
  ready(options?: LedgerCallOptions): Promise<boolean>;
  participantId(options?: LedgerCallOptions): Promise<string>;
  connectedSynchronizers(options?: LedgerCallOptions): Promise<{ alias: string; synchronizerId: string }[]>;
  // The ledger end and, for the synchronizers asked about, the final record time observed there.
  ledgerEnd(synchronizerIds: string[], options?: LedgerCallOptions): Promise<{ offset: number; recordTimes: Record<string, string> }>;
  // The offset up to which the participant has pruned, inclusive. 0 when nothing is pruned.
  latestPrunedOffset(options?: LedgerCallOptions): Promise<number>;

  parties(options?: LedgerCallOptions): Promise<{ party: string; local: boolean }[]>;
  // Returns the party id the participant allocated. The hint may be ignored, so callers record
  // the returned id rather than deriving it.
  allocateParty(input: { hint: string; synchronizerId?: string; grantActAsTo?: string }, options?: LedgerCallOptions): Promise<string>;

  users(options?: LedgerCallOptions): Promise<{ id: string; primaryParty: string | null }[]>;
  // Creating a user that exists is not an error: it reports `created: false`.
  createUser(input: { id: string; primaryParty?: string; rights: LedgerRight[] }, options?: LedgerCallOptions): Promise<{ created: boolean }>;
  // Deletes the user and every right it has (DELETE /v2/users/{user-id}). Tokens for it stop being
  // accepted. A user that does not exist is a NodeError "not-found" with code USER_NOT_FOUND.
  deleteUser(userId: string, options?: LedgerCallOptions): Promise<void>;
  // Sets the party the user reads and acts as by default (PATCH /v2/users/{user-id}, update path
  // primary_party). A user that does not exist is a NodeError "not-found" with code USER_NOT_FOUND.
  setPrimaryParty(userId: string, party: string, options?: LedgerCallOptions): Promise<void>;
  rights(userId: string, options?: LedgerCallOptions): Promise<LedgerRight[]>;
  grantRights(userId: string, rights: LedgerRight[], options?: LedgerCallOptions): Promise<void>;
  revokeRights(userId: string, rights: LedgerRight[], options?: LedgerCallOptions): Promise<void>;

  uploadDar(dar: Uint8Array, upload: { vetAllPackages: boolean; synchronizerId?: string }, options?: LedgerCallOptions): Promise<void>;
  packages(options?: LedgerCallOptions): Promise<PackageRef[]>;
  // Vetting of every participant on the synchronizers this one is connected to.
  vetting(options?: LedgerCallOptions): Promise<VettingEntry[]>;

  // `highestOffset` is the highest offset the page covers, inclusive (the API's
  // highestPageOffsetInclusive). It can be above the last update returned, so the next page starts
  // after it.
  updatesPage(
    input: { afterOffset: number; maxPageSize: number; filter: UpdateFilter },
    options?: LedgerCallOptions,
  ): Promise<{ updates: LedgerUpdate[]; highestOffset: number }>;
  // Null when this participant has no such update.
  updateById(updateId: string, filter: UpdateFilter, options?: LedgerCallOptions): Promise<LedgerUpdate | null>;
  updateByOffset(offset: number, filter: UpdateFilter, options?: LedgerCallOptions): Promise<LedgerUpdate | null>;
  recordTimeToOffset(synchronizerId: string, recordTime: string, options?: LedgerCallOptions): Promise<RecordTimeLookup>;
  activeContracts(
    input: {
      atOffset: number;
      filter: UpdateFilter;
      pageSize: number;
      pageToken: string | null;
    },
    options?: LedgerCallOptions,
  ): Promise<{ contracts: ActiveContract[]; nextPageToken: string | null }>;

  // Submits and waits for the transaction. A command id already used returns the earlier outcome.
  submit(submission: Submission, options?: LedgerCallOptions): Promise<LedgerUpdate>;
}

export interface ValidatorAppApi {
  ready(): Promise<boolean>;
  // The party the validator operates as, which its join records in state.
  operatorParty(): Promise<string>;
}

export interface SvAppApi {
  ready(): Promise<boolean>;
  // DevNet-mode onboarding secret for one new validator.
  issueOnboardingSecret(): Promise<string>;
}

export interface ScanApi {
  ready(): Promise<boolean>;
  // Validators the DSO has approved, newest first. Licenses outlive removed validators.
  validatorLicenses(): Promise<{ validatorParty: string; contractId: string }[]>;
}

// ---------------------------------------------------------------------------------------------
// The Admin API (M3), appended here so the surface above stays as it was reviewed. Its types are in
// admin.ts.

import type {
  AdminNodeStatus,
  HostingProposal,
  MediatorVerdict,
  MemberTraffic,
  SynchronizerConnection,
  TopologyQuery,
  TopologyStoreRef,
  TopologyTransaction,
  TrafficState,
  TrafficSummary,
} from "./admin.ts";

// The Admin API. gRPC, published on loopback only, and without auth in every layout (PLAN.md
// section 6.6), so its calls carry no actor. A failure is a NodeError like any other: "unreachable"
// when the node does not answer, or when the unit publishes no such endpoint (code NO_ENDPOINT).

// Topology reads, which every node's Admin API serves: a participant's, a sequencer's, a mediator's.
export interface TopologyReadApi {
  // The stores the node has: its authorized store and one per synchronizer it is on.
  stores(): Promise<TopologyStoreRef[]>;
  // Transactions of one mapping kind in one store, oldest first.
  transactions(query: TopologyQuery): Promise<TopologyTransaction[]>;
}

export interface ParticipantAdminApi {
  topology: TopologyReadApi;
  status(): Promise<AdminNodeStatus>;
  // Every synchronizer the participant has registered, connected or not.
  synchronizers(): Promise<SynchronizerConnection[]>;
  // Disconnects from one synchronizer by alias: "take a validator offline" (PLAN.md section 6.7). A
  // step probes with synchronizers() before and after.
  disconnect(alias: string): Promise<void>;
  // Connects to a registered synchronizer again. False when the synchronizer did not answer.
  reconnect(alias: string): Promise<boolean>;
  // The participant's own traffic state on one synchronizer.
  traffic(synchronizerId: string): Promise<TrafficState>;
  // Proposes a party's hosting, signed with the keys the participant holds for it. A step probes the
  // mapping in effect with topology.transactions before and after.
  proposeHosting(proposal: HostingProposal): Promise<void>;
}

export interface SynchronizerNodeAdminApi {
  topology: TopologyReadApi;
}

// Traffic reads (milestone M5, phase T1).
export interface SequencerAdminApi extends SynchronizerNodeAdminApi {
  // The traffic summaries of the events sequenced at these times, oldest first. The sequencer refuses
  // the whole call for a time at which it sequenced nothing, or one in the future.
  trafficSummaries(sequencingTimes: readonly string[]): Promise<TrafficSummary[]>;
  // The traffic of the named members, or of every member when none is named, at the latest time the
  // sequencer can state it safely.
  membersTraffic(members?: readonly string[]): Promise<MemberTraffic[]>;
}

export interface MediatorAdminApi extends SynchronizerNodeAdminApi {
  // Verdicts with a record time after `after`, oldest first, at most `limit`. Null: from the
  // mediator's oldest. The call returns what the mediator has now; it does not wait for more.
  verdicts(query: { after: string | null; limit: number }): Promise<MediatorVerdict[]>;
}

// The endpoints are found by the names in ENDPOINT_NAMES: admin-api, sequencer-admin-api, and
// mediator-admin-api. Only the sv unit publishes the last two.
export interface AdminApi {
  participant: ParticipantAdminApi;
  sequencer: SequencerAdminApi;
  mediator: MediatorAdminApi;
}

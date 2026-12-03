// An in-memory Admin API (packages/model/src/nodes.ts, AdminApi): per unit, a participant node and,
// for an sv unit, a sequencer and a mediator node, each with its topology stores; per participant,
// its registered synchronizers and traffic. Use `api(unit)` as NodeAccess.admin, alone or next to
// FakeNodeAccess (`withAdmin`).
//
// It keeps what the Admin API documents in the stack's protos and what packages/canton-client
// returns:
// - Every node has its authorized store. A node gets a synchronizer's store when a transaction is
//   recorded there, or with addStore.
// - transactions() returns one store's transactions of one mapping kind, oldest first. "head" keeps
//   those still in effect (validUntil null); "history" keeps all. The filter keeps rows whose
//   filtered field starts with it. That the node filters by prefix is a guess, not verified.
// - A later serial of the same key ends the earlier one: `record` sets the earlier row's validUntil
//   to the new row's validFrom, as a node's store does.
// - Keys are built as the client builds them: what upstream makes the mapping unique by, joined
//   with " / ".
// - A node that is down, or a unit without the node, fails with NodeError "unreachable".
// - A participant's hosting proposal (proposeHosting) takes effect once the party's owner, the
//   participant whose namespace the party's is, and every host the mapping adds have proposed the
//   same mapping with the serial after the one in effect, as docs.canton.network's multi-hosting
//   procedure describes. It is then recorded on every participant that has the store. A host being
//   removed or changed need not sign, as experiment E21 and the hosting suite found (spike F29, F30).
// - Disconnecting and reconnecting go by alias. Reconnecting answers false while the synchronizer is
//   marked unreachable. `restartParticipant` connects a participant to its registrations again, as
//   a restart of its host does; `reconnectsBySelf` makes every disconnect come undone at once.
//
// - The sv unit's sequencer answers traffic summaries recorded with addTrafficSummary, and refuses
//   the whole call for a time it has none for, as Canton's own test shows the node does; its
//   members' traffic is what setMemberTraffic set. Its mediator answers the verdicts recorded with
//   addVerdict after the time asked, oldest first. Nothing here computes a cost: tests give the
//   numbers, such as the ones spike F27 recorded.
//
// Error codes it throws are its own where no live node has shown the real one.

import {
  NodeError,
  topologyStoreKey,
  type AdminApi,
  type AdminNodeStatus,
  type HostingProposal,
  type SynchronizerConnection,
  type TopologyMappingContent,
  type TopologyQuery,
  type TopologyReadApi,
  type TopologyStoreRef,
  type TopologyTransaction,
  type MediatorVerdict,
  type MemberTraffic,
  type TrafficState,
  type TrafficSummary,
} from "@sandtable/model";
import { fakeHex, systemClock, type Clock } from "./clock.ts";

export type AdminNodeName = "participant" | "sequencer" | "mediator";

export interface FakeAdminCall {
  unit: string;
  node: AdminNodeName;
  method: string;
  at: string;
}

export interface FakeAdminFault {
  unit?: string;
  node?: AdminNodeName;
  method?: string;
  reason: NodeError["reason"];
  code?: string | null;
  message?: string;
  // How many matching calls fail. Defaults to 1.
  times?: number;
}

interface FakeNode {
  status: "up" | "down";
  uid: string;
  // Store key -> store and its transactions, in the order recorded.
  stores: Map<string, { store: TopologyStoreRef; rows: TopologyTransaction[] }>;
}

interface FakeParticipantState {
  connections: SynchronizerConnection[];
  traffic: Map<string, TrafficState>;
}

// What upstream makes each mapping unique by, as the client joins it.
export function topologyKeyOf(content: TopologyMappingContent): string {
  switch (content.kind) {
    case "namespace-delegation":
      return `${content.namespace} / ${content.target.digest}`;
    case "owner-to-key":
      return content.member;
    case "synchronizer-trust-certificate":
      return `${content.participant} / ${content.synchronizerId}`;
    case "vetted-packages":
      return content.participant;
    case "party-to-participant":
      return content.party;
    case "mediator-state":
      return `${content.synchronizerId} / ${content.group}`;
    case "sequencer-state":
    case "synchronizer-parameters":
      return content.synchronizerId;
  }
}

// The field each kind is filtered by on the node.
function filteredField(content: TopologyMappingContent): string {
  switch (content.kind) {
    case "namespace-delegation":
      return content.namespace;
    case "owner-to-key":
      return content.member.replace(/^[A-Z]{3}::/, "");
    case "synchronizer-trust-certificate":
    case "vetted-packages":
      return content.participant;
    case "party-to-participant":
      return content.party;
    case "mediator-state":
    case "sequencer-state":
    case "synchronizer-parameters":
      return content.synchronizerId;
  }
}

// Times in the client's format: RFC 3339, UTC, six fractional digits.
export function adminTime(at: Date | string): string {
  const iso = new Date(at).toISOString();
  return `${iso.slice(0, 23)}000Z`;
}

export class FakeAdmin {
  readonly calls: FakeAdminCall[] = [];
  readonly #clock: Clock;
  readonly #nodes = new Map<string, FakeNode>();
  readonly #participants = new Map<string, FakeParticipantState>();
  readonly #unreachableSynchronizers = new Set<string>();
  readonly #selfReconnecting = new Set<string>();
  readonly #faults: (FakeAdminFault & { remaining: number })[] = [];
  // Hosting proposals not yet in effect, by store, party, serial, and content, with who proposed them.
  readonly #hostingProposals = new Map<string, Set<string>>();
  // The sv unit's sequencer and mediator, by unit.
  readonly #summaries = new Map<string, TrafficSummary[]>();
  readonly #members = new Map<string, Map<string, MemberTraffic>>();
  readonly #verdicts = new Map<string, MediatorVerdict[]>();

  constructor(options: { clock?: Clock } = {}) {
    this.#clock = options.clock ?? systemClock;
  }

  // -------------------------------------------------------------------------------------------
  // Building the world

  // A node of a unit, with its authorized store. `uid` defaults to "<node>-<unit>::1220<hex>".
  addNode(unit: string, node: AdminNodeName, options: { uid?: string } = {}): string {
    const uid = options.uid ?? `${node === "participant" ? unit : `${node}-${unit}`}::1220${fakeHex(`${unit}/${node}`, 64)}`;
    this.#nodes.set(`${unit}/${node}`, { status: "up", uid, stores: new Map([["authorized", { store: { kind: "authorized" }, rows: [] }]]) });
    if (node === "participant" && !this.#participants.has(unit)) this.#participants.set(unit, { connections: [], traffic: new Map() });
    return uid;
  }

  uidOf(unit: string, node: AdminNodeName = "participant"): string {
    return this.#require(unit, node).uid;
  }

  setNodeStatus(unit: string, node: AdminNodeName, status: "up" | "down"): void {
    this.#require(unit, node).status = status;
  }

  addStore(unit: string, node: AdminNodeName, store: TopologyStoreRef): void {
    const found = this.#require(unit, node);
    const key = topologyStoreKey(store);
    if (!found.stores.has(key)) found.stores.set(key, { store, rows: [] });
  }

  // A transaction with defaults: serial 1 more than the store's last of the same key on `on`, or 1;
  // add-replace; valid from now; a made-up hash; signed by one made-up key.
  transaction(input: {
    store: TopologyStoreRef;
    content: TopologyMappingContent;
    serial?: number;
    operation?: TopologyTransaction["operation"];
    validFrom?: string;
    proposal?: boolean;
    signedBy?: string[];
  }): TopologyTransaction {
    const validFrom = input.validFrom ?? adminTime(this.#clock.now());
    const key = topologyKeyOf(input.content);
    const serial = input.serial ?? 1;
    return {
      store: input.store,
      mapping: input.content.kind,
      key,
      serial,
      operation: input.operation ?? "add-replace",
      proposal: input.proposal ?? false,
      sequenced: input.store.kind === "synchronizer" ? validFrom : null,
      validFrom,
      validUntil: null,
      hash: `1220${fakeHex(`${topologyStoreKey(input.store)}/${key}/${serial}`, 64)}`,
      signedBy: input.signedBy ?? [`1220${fakeHex(key, 8)}`],
      content: input.content,
    };
  }

  // Records a transaction in its store on one node. A row with the same key and a lower serial that
  // is still in effect ends where this one starts.
  record(unit: string, node: AdminNodeName, transaction: TopologyTransaction): void {
    this.addStore(unit, node, transaction.store);
    const rows = this.#require(unit, node).stores.get(topologyStoreKey(transaction.store))!.rows;
    for (const row of rows) {
      if (row.mapping === transaction.mapping && row.key === transaction.key && row.serial < transaction.serial && row.validUntil === null) {
        row.validUntil = transaction.validFrom;
      }
    }
    rows.push(structuredClone(transaction));
  }

  // Records the same transaction on several nodes: how a synchronizer's store fills on every node.
  publish(transaction: TopologyTransaction, to: readonly { unit: string; node: AdminNodeName }[]): void {
    for (const target of to) this.record(target.unit, target.node, transaction);
  }

  register(unit: string, connection: Partial<SynchronizerConnection> & { alias: string; synchronizerId: string }): void {
    const state = this.#participant(unit);
    state.connections = state.connections.filter((entry) => entry.alias !== connection.alias);
    const connected = connection.connected ?? true;
    state.connections.push({
      physicalSynchronizerId: `${connection.synchronizerId}::34-0`,
      healthy: connected ? true : null,
      manualConnect: false,
      status: "active",
      sequencers: [],
      ...connection,
      connected,
    });
  }

  // A participant that starts again, as when the shared hosts restart: it connects to every active
  // registration that is not marked manual-connect, as Canton does at startup. Unreachable
  // synchronizers stay disconnected.
  restartParticipant(unit: string): void {
    for (const connection of this.#participant(unit).connections) {
      const reachable = !this.#unreachableSynchronizers.has(connection.synchronizerId ?? "");
      const connects = connection.status === "active" && !connection.manualConnect && reachable;
      connection.connected = connects;
      connection.healthy = connects ? true : null;
    }
  }

  // Stands in for something that connects a disconnected participant again at once, such as its
  // validator app, which is the open question of spike E13: while set, every disconnect of the unit
  // is followed by a reconnect.
  reconnectsBySelf(unit: string, enabled = true): void {
    if (enabled) this.#selfReconnecting.add(unit);
    else this.#selfReconnecting.delete(unit);
  }

  setSynchronizerReachable(synchronizerId: string, reachable: boolean): void {
    if (reachable) this.#unreachableSynchronizers.delete(synchronizerId);
    else this.#unreachableSynchronizers.add(synchronizerId);
  }

  setTraffic(unit: string, state: TrafficState): void {
    this.#participant(unit).traffic.set(state.synchronizerId, { ...state });
  }

  // The traffic of an event the unit's sequencer sequenced. A later one at the same time replaces it.
  addTrafficSummary(unit: string, summary: TrafficSummary): void {
    const list = (this.#summaries.get(unit) ?? []).filter((entry) => entry.sequencingTime !== summary.sequencingTime);
    this.#summaries.set(unit, [...list, structuredClone(summary)]);
  }

  setMemberTraffic(unit: string, traffic: MemberTraffic): void {
    const members = this.#members.get(unit) ?? new Map<string, MemberTraffic>();
    members.set(traffic.member, { ...traffic });
    this.#members.set(unit, members);
  }

  addVerdict(unit: string, verdict: MediatorVerdict): void {
    this.#verdicts.set(unit, [...(this.#verdicts.get(unit) ?? []), structuredClone(verdict)]);
  }

  failNext(fault: FakeAdminFault): void {
    this.#faults.push({ ...fault, remaining: fault.times ?? 1 });
  }

  // -------------------------------------------------------------------------------------------
  // Inspecting

  connectionsOf(unit: string): SynchronizerConnection[] {
    return this.#participant(unit).connections.map((entry) => ({ ...entry, sequencers: [...entry.sequencers] }));
  }

  rowsOf(unit: string, node: AdminNodeName, store: TopologyStoreRef): TopologyTransaction[] {
    return structuredClone(this.#require(unit, node).stores.get(topologyStoreKey(store))?.rows ?? []);
  }

  // "unit/node method" for each call.
  callLog(): string[] {
    return this.calls.map((call) => `${call.unit}/${call.node} ${call.method}`);
  }

  // -------------------------------------------------------------------------------------------
  // The API

  api(unit: string): AdminApi {
    return {
      participant: {
        topology: this.#topology(unit, "participant"),
        status: () => this.#call(unit, "participant", "status", (node) => this.#status(unit, node)),
        synchronizers: () => this.#call(unit, "participant", "synchronizers", () => this.connectionsOf(unit)),
        disconnect: (alias) =>
          this.#call(unit, "participant", "disconnect", () => {
            const connection = this.#connection(unit, alias);
            const back = this.#selfReconnecting.has(unit) && !this.#unreachableSynchronizers.has(connection.synchronizerId ?? "");
            connection.connected = back;
            connection.healthy = back ? true : null;
          }),
        reconnect: (alias) =>
          this.#call(unit, "participant", "reconnect", () => {
            const connection = this.#connection(unit, alias);
            if (connection.status !== "active") throw new NodeError("rejected", `${alias} is ${connection.status}`, "FAKE_SYNCHRONIZER_NOT_ACTIVE");
            if (this.#unreachableSynchronizers.has(connection.synchronizerId ?? "")) return false;
            connection.connected = true;
            connection.healthy = true;
            return true;
          }),
        traffic: (synchronizerId) =>
          this.#call(unit, "participant", "traffic", () => {
            const state = this.#participant(unit).traffic.get(synchronizerId);
            if (state === undefined) throw new NodeError("not-found", `${unit} has no traffic state on ${synchronizerId}`, "FAKE_TRAFFIC_STATE_NOT_FOUND");
            return { ...state };
          }),
        proposeHosting: (proposal) => this.#call(unit, "participant", "proposeHosting", (node) => this.#proposeHosting(node, proposal)),
      },
      sequencer: {
        topology: this.#topology(unit, "sequencer"),
        trafficSummaries: (times) =>
          this.#call(unit, "sequencer", "trafficSummaries", () => {
            const recorded = this.#summaries.get(unit) ?? [];
            const missing = times.filter((time) => !recorded.some((entry) => entry.sequencingTime === time));
            if (missing.length > 0) throw new NodeError("rejected", `no event was sequenced at ${missing.join(", ")}`, "FAKE_NO_EVENT_AT_TIMESTAMPS");
            return recorded
              .filter((entry) => times.includes(entry.sequencingTime))
              .sort((a, b) => a.sequencingTime.localeCompare(b.sequencingTime))
              .map((entry) => structuredClone(entry));
          }),
        membersTraffic: (members = []) =>
          this.#call(unit, "sequencer", "membersTraffic", () =>
            [...(this.#members.get(unit) ?? new Map<string, MemberTraffic>()).values()]
              .filter((entry) => members.length === 0 || members.includes(entry.member))
              .sort((a, b) => a.member.localeCompare(b.member))
              .map((entry) => ({ ...entry })),
          ),
      },
      mediator: {
        topology: this.#topology(unit, "mediator"),
        verdicts: ({ after, limit }) =>
          this.#call(unit, "mediator", "verdicts", () =>
            (this.#verdicts.get(unit) ?? [])
              .filter((verdict) => after === null || verdict.recordTime > after)
              .sort((a, b) => a.recordTime.localeCompare(b.recordTime))
              .slice(0, limit)
              .map((verdict) => structuredClone(verdict)),
          ),
      },
    };
  }

  #topology(unit: string, name: AdminNodeName): TopologyReadApi {
    return {
      stores: () => this.#call(unit, name, "stores", (node) => [...node.stores.values()].map((entry) => structuredClone(entry.store))),
      transactions: (query: TopologyQuery) =>
        this.#call(unit, name, `transactions ${query.mapping} ${topologyStoreKey(query.store)}`, (node) => {
          const entry = node.stores.get(topologyStoreKey(query.store));
          if (entry === undefined)
            throw new NodeError("not-found", `${unit}'s ${name} has no store ${topologyStoreKey(query.store)}`, "FAKE_TOPOLOGY_STORE_NOT_FOUND");
          const filter = query.filter ?? "";
          return entry.rows
            .filter((row) => row.mapping === query.mapping)
            .filter((row) => row.proposal === (query.proposals ?? false))
            .filter((row) => (query.time ?? "head") === "history" || row.validUntil === null)
            .filter((row) => filteredField(row.content).startsWith(filter))
            .sort((a, b) => (a.validFrom < b.validFrom ? -1 : a.validFrom > b.validFrom ? 1 : a.serial - b.serial))
            .map((row) => structuredClone(row));
        }),
    };
  }

  #proposeHosting(node: FakeNode, proposal: HostingProposal): void {
    const storeKey = topologyStoreKey(proposal.store);
    const store = node.stores.get(storeKey);
    if (store === undefined) throw new NodeError("not-found", `${node.uid} has no store ${storeKey}`, "FAKE_TOPOLOGY_STORE_NOT_FOUND");
    const current = store.rows.find((row) => row.mapping === "party-to-participant" && row.key === proposal.party && row.validUntil === null && !row.proposal);
    const expected = (current?.serial ?? 0) + 1;
    if (proposal.serial !== expected)
      throw new NodeError("rejected", `serial ${proposal.serial} is not the next one, ${expected}`, "FAKE_TOPOLOGY_SERIAL_MISMATCH");
    const hosts = [...proposal.hosts].sort((a, b) => a.participant.localeCompare(b.participant));
    const key = `${storeKey}|${proposal.party}|${proposal.serial}|${proposal.threshold}|${JSON.stringify(hosts)}`;
    const signers = this.#hostingProposals.get(key) ?? new Set<string>();
    signers.add(node.uid);
    this.#hostingProposals.set(key, signers);
    const namespace = proposal.party.slice(proposal.party.lastIndexOf("::") + 2);
    const owner = [...this.#nodes.entries()].find(([id, candidate]) => id.endsWith("/participant") && candidate.uid.endsWith(`::${namespace}`))?.[1].uid;
    const before = new Set(current?.content.kind === "party-to-participant" ? current.content.participants.map((host) => host.participant) : []);
    const required = [owner, ...proposal.hosts.map((host) => host.participant).filter((participant) => !before.has(participant))];
    if (!required.every((participant) => participant !== undefined && signers.has(participant))) return;
    this.#hostingProposals.delete(key);
    const transaction = this.transaction({
      store: proposal.store,
      serial: proposal.serial,
      signedBy: [...signers].map((signer) => signer.slice(signer.lastIndexOf("::") + 2, signer.lastIndexOf("::") + 14)),
      content: {
        kind: "party-to-participant",
        party: proposal.party,
        threshold: proposal.threshold,
        participants: proposal.hosts.map((host) => ({ participant: host.participant, permission: host.permission, state: "active" })),
      },
    });
    for (const [id, candidate] of this.#nodes)
      if (id.endsWith("/participant") && candidate.stores.has(storeKey)) this.record(id.slice(0, -"/participant".length), "participant", transaction);
  }

  #status(unit: string, node: FakeNode): AdminNodeStatus {
    return {
      state: "running",
      uid: node.uid,
      version: "fake",
      active: true,
      uptimeSeconds: 60,
      synchronizers: this.#participant(unit)
        .connections.filter((entry) => entry.connected)
        .map((entry) => ({ physicalSynchronizerId: entry.physicalSynchronizerId ?? "", healthy: entry.healthy })),
      components: [],
    };
  }

  async #call<T>(unit: string, name: AdminNodeName, method: string, run: (node: FakeNode) => T): Promise<T> {
    this.calls.push({ unit, node: name, method, at: this.#clock.now().toISOString() });
    const index = this.#faults.findIndex(
      (fault) =>
        (fault.unit === undefined || fault.unit === unit) &&
        (fault.node === undefined || fault.node === name) &&
        (fault.method === undefined || fault.method === method || method.startsWith(`${fault.method} `)),
    );
    if (index >= 0) {
      const fault = this.#faults[index]!;
      fault.remaining -= 1;
      if (fault.remaining <= 0) this.#faults.splice(index, 1);
      throw new NodeError(fault.reason, fault.message ?? `scripted ${fault.reason} for ${unit}/${name} ${method}`, fault.code ?? null);
    }
    const node = this.#nodes.get(`${unit}/${name}`);
    if (node === undefined) throw new NodeError("unreachable", `unit "${unit}" publishes no ${name} Admin API endpoint`, "NO_ENDPOINT");
    if (node.status === "down") throw new NodeError("unreachable", `${unit}'s ${name} does not answer`, "ECONNREFUSED");
    return run(node);
  }

  #require(unit: string, node: AdminNodeName): FakeNode {
    const found = this.#nodes.get(`${unit}/${node}`);
    if (found === undefined) throw new Error(`no ${node} node for ${unit}: call addNode first`);
    return found;
  }

  #participant(unit: string): FakeParticipantState {
    const found = this.#participants.get(unit);
    if (found === undefined) throw new Error(`no participant node for ${unit}: call addNode first`);
    return found;
  }

  #connection(unit: string, alias: string): SynchronizerConnection {
    const found = this.#participant(unit).connections.find((entry) => entry.alias === alias);
    if (found === undefined) throw new NodeError("not-found", `${unit} has no synchronizer registered as ${alias}`, "FAKE_SYNCHRONIZER_ALIAS_NOT_FOUND");
    return found;
  }
}

// Another node access, such as a FakeNodeAccess, with the fake Admin API as its `admin`. Every other
// property is the original's, with methods bound to it, so its own helpers keep working.
export function withAdmin<T extends object>(nodes: T, admin: FakeAdmin): T & { admin(unit: string): AdminApi } {
  const adminOf = (unit: string): AdminApi => admin.api(unit);
  return new Proxy(nodes, {
    get(target, property) {
      if (property === "admin") return adminOf;
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
    has: (target, property) => property === "admin" || Reflect.has(target, property),
  }) as T & { admin(unit: string): AdminApi };
}

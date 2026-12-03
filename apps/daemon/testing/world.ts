// The fake world the demo daemon runs on, without Docker: the testkit's fake runtime driver with a
// fake Postgres, its fake nodes with a fake Admin API, and the links that make them agree. Nodes
// answer while their hosts run, a validator onboards when the Splice host starts with its secret, the
// SV records each onboarding on its ledger, every node's topology stores follow what the Ledger API
// knows, and the hosts write log lines.
//
// It plays the parts test/e2e.test.ts plays: what `docker compose config` would resolve for the
// configuration the layout wrote, and the validator apps onboarding with the secrets in state.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { INCLUDE_SLOT, SERVICES, projectName, type SharedRecord } from "@sandtable/layout-shared";
import {
  ADMIN_USER,
  type ComposeProject,
  type ContainerStats,
  type LedgerUpdate,
  type NetworkState,
  type NodeAccess,
  type RuntimeDriver,
  type SvAppApi,
  type TopologyKey,
  type TopologyMappingContent,
  type TopologyStoreRef,
  type TopologyTransaction,
} from "@sandtable/model";
import { adminTime, FakeAdmin, FakeNodeAccess, FakeRuntimeDriver, fakeHex, linkFakes, type AdminNodeName } from "@sandtable/testkit";

export interface WorldOptions {
  network: string;
  // The sv unit's id, which is also the synchronizer's alias.
  sv: string;
  // Choices that do not archive their contract. The fake treats every other choice as consuming.
  nonConsumingChoices?: readonly string[];
  // How long a validator's participant takes to pick up a topology change the synchronizer
  // sequenced, by unit. Others take `topologyLagMs`. The SV's nodes take it up at once.
  topologyLagMs?: number;
  slowTopology?: Record<string, number>;
}

export interface WorldHooks {
  // The SV issued an onboarding secret.
  secretIssued?: (secret: string) => void;
  // A validator onboarded with a secret for the first time.
  validatorOnboarded?: (unit: string, secret: string) => void;
}

export type LogLevel = "INFO" | "WARN" | "DEBUG";

const LOGGERS = { canton: "c.d.c.participant.ParticipantNode", splice: "o.l.splice.SpliceApp", postgres: "" } as const;

export interface DemoWorld {
  project: string;
  driver: FakeRuntimeDriver;
  nodes: FakeNodeAccess;
  admin: FakeAdmin;
  // What the daemon is given: the driver, whose `up` returns once onboarding is done and whose stats
  // report memory, and node access with the Admin API next to the Ledger API.
  daemonDriver: RuntimeDriver;
  daemonNodes: NodeAccess;
  hooks: WorldHooks;
  // Where onboarding secrets are read from: the daemon's state, once it runs.
  stateFrom(read: () => NetworkState | null | undefined): void;
  // Units whose participant answers now.
  up(): Promise<string[]>;
  // A line in a host's log, in the format the host writes: Canton and Splice with a level and a
  // logger, Postgres with its own prefix. A line names the unit it is about, which is how the daemon
  // attributes it (packages/services/src/logs.ts).
  log(host: "canton" | "splice" | "postgres", level: LogLevel, text: string, logger?: string): void;
  // Brings every node's topology stores up to date with the Ledger API.
  syncTopology(): Promise<void>;
  // What a confirmation request cost: added to the unit's traffic, and given to the SV's sequencer
  // and mediator as the summary and verdict the Traffic screen reads.
  charged(unit: string, update: LedgerUpdate): void;
  // Forgets recorded calls, which the fakes keep for assertions and would otherwise grow forever.
  trimCalls(): void;
}

// ---------------------------------------------------------------------------------------------
// What Compose would resolve

// The layout's own record of the configuration last written, read from the files the
// write-config step wrote: overlay.yaml mounts config/<hash>/, next to which layout.json is.
// Synchronous, because the fake driver reads the merged configuration synchronously.
export function writtenRecord(dir: string): SharedRecord {
  const overlay = readFileSync(join(dir, "overlay.yaml"), "utf8");
  const hash = /\/config\/([0-9a-f]{8,})\//.exec(overlay)?.[1];
  if (hash === undefined) throw new Error(`${dir}/overlay.yaml names no configuration directory`);
  return JSON.parse(readFileSync(join(dir, "config", hash, "layout.json"), "utf8")) as SharedRecord;
}

// What `docker compose config` would resolve for the written configuration: the facts the layout's
// checks read, and each service's fingerprint, so a service is recreated exactly when it changes.
function mergedFor(project: ComposeProject): unknown {
  const record = writtenRecord(project.dir);
  const services: Record<string, unknown> = {};
  for (const name of SERVICES) {
    const ports = (record.services[name]?.ports ?? []).map((entry) => {
      const [hostIp, published, target] = entry.split(":");
      return { mode: "ingress", host_ip: hostIp, target: Number(target), published, protocol: "tcp" };
    });
    const definition: Record<string, unknown> = {
      container_name: `${record.project}-${name}`,
      restart: "no",
      ports,
      labels: {
        "sandtable.layout": "shared",
        "sandtable.dir": record.dir,
        ...(record.instanceId === undefined ? {} : { "sandtable.instance": record.instanceId }),
        "sandtable.fingerprint": record.services[name]?.fingerprint ?? "",
      },
    };
    if (name === "canton" || name === "splice") {
      definition.volumes = [{ type: "bind", source: join(record.dir, "config", record.configHash, name), target: INCLUDE_SLOT, read_only: true, bind: {} }];
      definition.environment = { SV_PROFILE: "on", APP_PROVIDER_PROFILE: "off", APP_USER_PROFILE: "off" };
    }
    // Upstream LocalNet's Postgres limit.
    if (name === "postgres") definition.command = ["postgres", "-c", "max_connections=1000"];
    services[name] = definition;
  }
  return {
    name: record.project,
    services,
    networks: { default: { name: record.project, driver: "bridge", ipam: {} } },
    volumes: { postgres: { name: `${record.project}_postgres` } },
  };
}

// Memory a host would use with the units it runs, roughly as measured on LocalNet (PLAN.md section 3).
function memoryOf(service: string, record: SharedRecord | null): number {
  const validators = record?.units.filter((unit) => unit.kind === "validator").length ?? 0;
  const databases = record?.units.reduce((sum, unit) => sum + unit.databases.length, 0) ?? 0;
  switch (service) {
    case "canton":
      return 1480 + 210 * (validators + 1);
    case "splice":
      return 1350 + 95 * (validators + 2);
    case "postgres":
      return 160 + 18 * (databases + 6);
    case "nginx":
      return 12;
    default:
      return 24;
  }
}

// ---------------------------------------------------------------------------------------------
// The world

// Every node answers until the caller says otherwise: put what the SV should hold on it first, then
// `nodes.setAllStatus("down")`, since nothing answers before the hosts run.
export function createWorld(options: WorldOptions): DemoWorld {
  const project = projectName(options.network);
  const canton = `${project}-canton`;
  const splice = `${project}-splice`;
  const postgresContainer = `${project}-postgres`;
  const driver = new FakeRuntimeDriver();
  driver.setMergedConfig(project, (composeProject: ComposeProject) => mergedFor(composeProject));
  driver.usePostgres(project);
  const nodes = new FakeNodeAccess({ sv: options.sv, synchronizer: options.sv, nonConsumingChoices: options.nonConsumingChoices ?? [] });
  const admin = new FakeAdmin();
  const hooks: WorldHooks = {};
  let readState: () => NetworkState | null | undefined = () => null;
  let lastRecord: SharedRecord | null = null;
  const onboarded = new Map<string, string>();
  const pending: Promise<void>[] = [];

  const stamp = (): string => new Date().toISOString();
  const containerOf = { canton, splice, postgres: postgresContainer } as const;
  const log = (host: "canton" | "splice" | "postgres", level: LogLevel, text: string, logger: string = LOGGERS[host]): void => {
    const line = host === "postgres" ? `${stamp()} [1] ${level === "WARN" ? "WARNING" : "LOG"}:  ${text}` : `${stamp()} ${level.padEnd(5)} ${logger} - ${text}`;
    driver.addLogs(containerOf[host], [line]);
  };

  // When the Splice host starts with a configuration, each validator app in it onboards with the
  // secret state holds for it. A unit added again after its removal is a new participant. Units the
  // configuration leaves out, such as a parked validator, do not answer.
  const onSpliceStarted = async (composeProject: ComposeProject): Promise<void> => {
    const record = writtenRecord(composeProject.dir);
    lastRecord = record;
    const state = readState();
    const validators = record.units.filter((unit) => unit.kind === "validator").map((unit) => unit.id);
    log("splice", "INFO", `sv app ${options.sv}: started, DSO automation running; scan ${options.sv}: started`, "o.l.splice.sv.SvApp");
    for (const id of validators) {
      const unit = state?.units[id];
      const secret = unit?.onboardingSecret?.value;
      if (unit === undefined || secret === undefined) {
        log("splice", "WARN", `validator app ${id}: no onboarding secret configured, waiting`, "o.l.splice.validator.ValidatorApp");
        continue;
      }
      if (onboarded.has(id) && onboarded.get(id) !== unit.instanceId) nodes.removeParticipant(id);
      const result = nodes.startValidator(id, secret);
      if (!result.onboarded) {
        log("splice", "WARN", `validator app ${id}: onboarding refused: ${result.reason ?? "unknown reason"}`, "o.l.splice.validator.ValidatorApp");
        continue;
      }
      if (onboarded.get(id) !== unit.instanceId) {
        onboarded.set(id, unit.instanceId);
        hooks.validatorOnboarded?.(id, secret);
        log("splice", "INFO", `validator app ${id}: onboarded, operator party ${nodes.operatorPartyOf(id) ?? "?"}`, "o.l.splice.validator.ValidatorApp");
      } else {
        log("splice", "INFO", `validator app ${id}: started, already onboarded`, "o.l.splice.validator.ValidatorApp");
      }
    }
    for (const id of nodes.units()) {
      if (id === nodes.svUnit || validators.includes(id)) continue;
      nodes.setParticipantStatus(id, "down");
      nodes.setValidatorAppStatus(id, "down");
      log("canton", "INFO", `participant ${id}: not in the running configuration, stopped (its data is kept)`);
    }
  };

  linkFakes(driver, nodes, {
    project,
    canton,
    splice,
    onSpliceStarted: (composeProject) => {
      pending.push(onSpliceStarted(composeProject));
    },
  });
  // Upstream's images have health checks; the fake containers report healthy once started.
  driver.onUp((_project, started) => {
    for (const container of started) if (driver.container(container)?.state === "running") driver.setHealth(container, "healthy");
    if (started.includes(postgresContainer)) log("postgres", "INFO", "database system is ready to accept connections");
    if (started.includes(canton)) {
      // The units of the configuration the hosts started with, which the Splice start just read.
      const running = lastRecord?.units.map((unit) => unit.id) ?? [nodes.svUnit];
      log(
        "canton",
        "INFO",
        `Canton started: ${running.length} participant${running.length === 1 ? "" : "s"}, and the sequencer and mediator of ${options.sv}`,
        "c.d.c.CantonCommunityApp",
      );
      for (const unit of running)
        if (unit !== nodes.svUnit) log("canton", "INFO", `participant ${unit}: connected to its synchronizer`, "c.d.c.participant.sync.CantonSyncService");
    }
  });
  driver.onEffect((effect) => {
    if (effect.project !== project) return;
    if (effect.kind === "stopped" || effect.kind === "recreated") {
      const host = effect.name === canton ? "canton" : effect.name === splice ? "splice" : effect.name === postgresContainer ? "postgres" : null;
      if (host !== null) log(host, "INFO", effect.kind === "stopped" ? "received SIGTERM, shutting down" : "container recreated with a new configuration");
    }
  });
  // `up` returns only once the onboarding a Splice start triggered is done. Stats report memory,
  // which the fake driver leaves at 0 for services it reads from the merged configuration.
  const inner: RuntimeDriver = driver;
  const daemonDriver: RuntimeDriver = {
    preflight: (input, callOptions) => inner.preflight(input, callOptions),
    mergedConfig: (name, callOptions) => inner.mergedConfig(name, callOptions),
    up: async (composeProject, upOptions) => {
      await inner.up(composeProject, upOptions);
      await Promise.all(pending.splice(0));
    },
    stop: (name, callOptions) => inner.stop(name, callOptions),
    down: (name, downOptions) => inner.down(name, downOptions),
    snapshot: (name, callOptions) => inner.snapshot(name, callOptions),
    stats: async (name, callOptions): Promise<ContainerStats[]> => {
      const stats = await inner.stats(name, callOptions);
      return stats.map((entry) => {
        const service = entry.name.startsWith(`${project}-`) ? entry.name.slice(project.length + 1) : entry.name;
        const limit = service === "canton" || service === "splice" ? lastRecord?.memory[service].limitMiB : undefined;
        return { ...entry, memoryMiB: memoryOf(service, lastRecord), limitMiB: limit ?? null };
      });
    },
    exec: (container, argv, callOptions) => inner.exec(container, argv, callOptions),
    logs: (container, logOptions) => inner.logs(container, logOptions),
    imageDigests: (images, callOptions) => inner.imageDigests(images, callOptions),
    listProjects: (prefix, callOptions) => inner.listProjects(prefix, callOptions),
  };

  // The SV app records every onboarding secret it issues on the SV's ledger.
  const svApp = (): SvAppApi => {
    const api = nodes.svApp();
    return {
      ready: () => api.ready(),
      issueOnboardingSecret: async () => {
        const secret = await api.issueOnboardingSecret();
        log("splice", "INFO", `sv app ${options.sv}: issued a validator onboarding secret, valid for 1 hour`, "o.l.splice.sv.admin.SvAdminHandler");
        hooks.secretIssued?.(secret);
        return secret;
      },
    };
  };
  const daemonNodes: NodeAccess = {
    ledger: (unit, actor) => nodes.ledger(unit, actor),
    validatorApp: (unit) => nodes.validatorApp(unit),
    svApp,
    scan: () => nodes.scan(),
    admin: (unit) => admin.api(unit),
  };

  const topology = new TopologySync(nodes, admin, options);

  const up = async (): Promise<string[]> => {
    const answering: string[] = [];
    for (const unit of nodes.units()) {
      try {
        if (await nodes.ledger(unit, { userId: ADMIN_USER }).ready()) answering.push(unit);
      } catch {
        // Down: not answering.
      }
    }
    return answering;
  };

  return {
    project,
    driver,
    nodes,
    admin,
    daemonDriver,
    daemonNodes,
    hooks,
    stateFrom: (read) => {
      readState = read;
    },
    up,
    log,
    syncTopology: async () => topology.sync(await up()),
    charged: (unit, update) => topology.charged(unit, update),
    trimCalls: () => {
      nodes.calls.splice(0);
      admin.calls.splice(0);
      driver.calls.splice(0);
      driver.effects.splice(0);
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Topology stores

interface NodeRef {
  unit: string;
  node: AdminNodeName;
}

interface Sequenced {
  transaction: TopologyTransaction;
  at: number;
}

const nodeKey = (ref: NodeRef): string => `${ref.unit}/${ref.node}`;
const mappingKey = (content: TopologyMappingContent, key: string): string => `${content.kind}|${key}`;
const memberPrefix: Record<AdminNodeName, string> = { participant: "PAR", sequencer: "SEQ", mediator: "MED" };

function key(seed: string, purpose: TopologyKey["purpose"], usage: string[]): TopologyKey {
  return { purpose, digest: fakeHex(`key:${seed}:${purpose}:${usage.join(",")}`, 64), usage };
}

// Keeps the FakeAdmin's stores in step with what the fake Ledger API knows: one canonical history of
// the synchronizer's store, which each node takes up once it answers (the SV's nodes at once, the
// validators a little later, so a change can be seen propagating), and each node's authorized store.
// A mapping whose content changed gets the next serial, which ends the row before it.
class TopologySync {
  readonly #nodes: FakeNodeAccess;
  readonly #admin: FakeAdmin;
  readonly #options: WorldOptions;
  readonly #store: TopologyStoreRef;
  // Node key to its uid, for nodes added to the fake Admin API.
  readonly #uids = new Map<string, string>();
  readonly #history: Sequenced[] = [];
  // Mapping key to the serial and content last sequenced.
  readonly #sequenced = new Map<string, { serial: number; json: string }>();
  // Node key to how many rows of the history it holds.
  readonly #applied = new Map<string, number>();
  // Node key to its authorized store's mapping keys, serials, and contents.
  readonly #authorized = new Map<string, Map<string, { serial: number; json: string }>>();
  readonly #traffic = new Map<string, number>();
  // Confirmation requests not yet given to the SV's sequencer and mediator.
  readonly #charges: { unit: string; update: LedgerUpdate }[] = [];
  // Each unit's free allowance: what was left, when, and how much it had spent by then.
  readonly #allowance = new Map<string, { base: number; at: number; spent: number }>();
  #vetting = new Map<string, string[]>();
  #syncing: Promise<void> | null = null;

  constructor(nodes: FakeNodeAccess, admin: FakeAdmin, options: WorldOptions) {
    this.#nodes = nodes;
    this.#admin = admin;
    this.#options = options;
    this.#store = { kind: "synchronizer", synchronizerId: nodes.synchronizerId, physical: false };
  }

  paid(unit: string, bytes: number): void {
    this.#traffic.set(unit, (this.#traffic.get(unit) ?? 0) + bytes);
  }

  charged(unit: string, update: LedgerUpdate): void {
    this.paid(unit, update.header.paidTrafficCost ?? 0);
    this.#charges.push({ unit, update });
  }

  // The fake ledger's charge, split as experiment E23 saw a real one (spike F32): one envelope per
  // view, sized by the synchronizer's formula for the participants that host its informees, a
  // 146-byte one, and the informee message for the rest. The numbers are made up; their sum is the
  // charge, and the view's cost is one a real size gives.
  #charge(unit: string, update: LedgerUpdate): void {
    const paid = update.header.paidTrafficCost;
    if (paid === null) return;
    const nodes = this.#nodes;
    const informees = [
      ...new Set(update.events.flatMap((event) => [...event.witnesses, ...(event.kind === "created" ? [...event.signatories, ...event.observers] : [])])),
    ];
    const hosts = new Set(nodes.units().filter((candidate) => nodes.partiesOn(candidate).some((party) => informees.includes(party))));
    const recipients = Math.max(1, hosts.size);
    const factor = 4;
    const size = Math.floor((paid * 0.55 * 10000) / (10000 + recipients * factor));
    const view = size + Math.floor((size * recipients * factor) / 10000);
    const hash = fakeHex(`view:${update.header.updateId}`, 64);
    const envelopes =
      paid - view - 146 > 0
        ? [
            { cost: paid - view - 146, viewHashes: [] },
            { cost: 146, viewHashes: [] },
            { cost: view, viewHashes: [hash] },
          ]
        : [{ cost: paid, viewHashes: [hash] }];
    const sv = nodes.svUnit;
    const at = update.header.recordTime;
    this.#admin.addTrafficSummary(sv, { sequencingTime: at, totalCost: paid, envelopes });
    const acting = update.events.flatMap((event) => (event.kind === "exercised" ? event.actingParties : event.kind === "created" ? event.signatories : []));
    this.#admin.addVerdict(sv, {
      updateId: update.header.updateId,
      recordTime: at,
      finalizationTime: at,
      result: "accepted",
      submittingParticipant: nodes.participantIdOf(unit),
      submittingParties: [...new Set(acting)].slice(0, 1),
      mediatorGroup: 0,
      views: [{ id: 0, hash, informees, confirmingParties: [], subViews: [] }],
      rootViews: [0],
    });
  }

  // One sync at a time; a call while one runs waits for it.
  sync(up: readonly string[]): Promise<void> {
    const run = async (): Promise<void> => {
      await this.#syncing;
      await this.#run(up);
    };
    const next = run().finally(() => {
      if (this.#syncing === next) this.#syncing = null;
    });
    this.#syncing = next;
    return next;
  }

  async #run(up: readonly string[]): Promise<void> {
    const nodes = this.#nodes;
    const sv = nodes.svUnit;
    const units = nodes.units();
    const refs: NodeRef[] = units.flatMap((unit) =>
      unit === sv
        ? [
            { unit, node: "participant" as const },
            { unit, node: "sequencer" as const },
            { unit, node: "mediator" as const },
          ]
        : [{ unit, node: "participant" as const }],
    );
    for (const ref of refs) this.#ensureNode(ref);

    // Vetting, as any participant reports it for every participant on the synchronizer.
    const reader = up.includes(sv) ? sv : up[0];
    if (reader !== undefined) {
      try {
        const entries = await nodes.ledger(reader, { userId: ADMIN_USER }).vetting();
        const vetting = new Map<string, string[]>();
        for (const entry of entries)
          if (entry.synchronizerId === nodes.synchronizerId) vetting.set(entry.participantId, entry.packages.map((ref) => ref.packageId).sort());
        this.#vetting = vetting;
      } catch {
        // Keep what was read last.
      }
    }

    const uid = (ref: NodeRef): string => this.#uids.get(nodeKey(ref)) ?? "";
    const member = (ref: NodeRef): string => `${memberPrefix[ref.node]}::${uid(ref)}`;
    const synchronizerId = nodes.synchronizerId;
    const sequencer: NodeRef = { unit: sv, node: "sequencer" };
    const mediator: NodeRef = { unit: sv, node: "mediator" };

    // What each node authorized itself, and what the synchronizer sequenced from all of them.
    const own = new Map<string, TopologyMappingContent[]>();
    const sequenced: TopologyMappingContent[] = [
      { kind: "sequencer-state", synchronizerId, threshold: 1, active: [member(sequencer)], observers: [] },
      { kind: "mediator-state", synchronizerId, group: 0, threshold: 1, active: [member(mediator)], observers: [] },
      // Splice's defaults, which a local network runs (spike F27, F32).
      {
        kind: "synchronizer-parameters",
        synchronizerId,
        traffic: {
          maxBaseTrafficAmount: 400_000,
          baseAccumulationSeconds: 1200,
          readVsWriteScalingFactor: 4,
          baseEventCost: 0,
          freeConfirmationResponses: true,
          enforceRateLimiting: true,
        },
      },
    ];
    for (const ref of refs) {
      const id = uid(ref);
      const namespace = id.split("::")[1] ?? id;
      const identity: TopologyMappingContent[] = [
        { kind: "namespace-delegation", namespace, target: key(id, "signing", ["namespace"]), restriction: { kind: "all" } },
        { kind: "owner-to-key", member: member(ref), keys: [key(id, "signing", ["protocol"]), key(id, "encryption", [])] },
      ];
      const contents = [...identity];
      if (ref.node === "participant") {
        contents.push({ kind: "synchronizer-trust-certificate", participant: member(ref), synchronizerId, featureFlags: [] });
        const packages = this.#vetting.get(id);
        if (packages !== undefined && packages.length > 0)
          contents.push({
            kind: "vetted-packages",
            participant: member(ref),
            packages: packages.map((packageId) => ({ packageId, validFrom: null, validUntil: null })),
          });
        for (const party of nodes.partiesOn(ref.unit))
          contents.push({
            kind: "party-to-participant",
            party,
            threshold: 1,
            participants: [{ participant: member(ref), permission: "submission", state: "active" }],
          });
      }
      own.set(nodeKey(ref), contents);
      sequenced.push(...contents);
    }

    for (const charge of this.#charges.splice(0)) this.#charge(charge.unit, charge.update);

    const now = Date.now();
    for (const content of sequenced) {
      const transaction = this.#next(this.#sequenced, content, this.#store);
      if (transaction !== null) this.#history.push({ transaction, at: now });
    }

    // Each node that answers takes up what it has not yet, once its lag has passed, and records what
    // it authorized itself.
    for (const ref of refs) {
      const answering = up.includes(ref.unit);
      this.#admin.setNodeStatus(ref.unit, ref.node, answering ? "up" : "down");
      if (!answering) continue;
      const lag = ref.unit === sv ? 0 : (this.#options.slowTopology?.[ref.unit] ?? this.#options.topologyLagMs ?? 3_000);
      let index = this.#applied.get(nodeKey(ref)) ?? 0;
      while (index < this.#history.length && this.#history[index]!.at + lag <= now) {
        this.#admin.record(ref.unit, ref.node, this.#history[index]!.transaction);
        index += 1;
      }
      this.#applied.set(nodeKey(ref), index);
      const authorized = this.#authorized.get(nodeKey(ref)) ?? new Map<string, { serial: number; json: string }>();
      this.#authorized.set(nodeKey(ref), authorized);
      for (const content of own.get(nodeKey(ref)) ?? []) {
        const transaction = this.#next(authorized, content, { kind: "authorized" });
        if (transaction !== null) this.#admin.record(ref.unit, ref.node, transaction);
      }
      // Every member's traffic as the SV's sequencer states it: the free allowance refilled at
      // Splice's default rate, 400,000 bytes per 20 minutes, less what the unit spent since, the SV's
      // members unlimited (spike F32).
      if (ref.node !== "sequencer") {
        const key = nodeKey(ref);
        const spent = ref.node === "participant" ? (this.#traffic.get(ref.unit) ?? 0) : 0;
        const was = this.#allowance.get(key) ?? { base: 400_000, at: now, spent: 0 };
        const refill = Math.floor((400_000 * (now - was.at)) / 1_200_000);
        const base = Math.max(0, Math.min(400_000, was.base + refill) - (spent - was.spent));
        this.#allowance.set(key, { base, at: now, spent });
        this.#admin.setMemberTraffic(sv, {
          member: member(ref),
          extraTrafficPurchased: ref.unit === sv ? Number.MAX_SAFE_INTEGER : 0,
          extraTrafficConsumed: 0,
          baseTrafficRemainder: base,
          lastConsumedCost: 0,
          at: adminTime(new Date(now)),
          serial: null,
        });
      }
      if (ref.node === "participant") {
        const consumed = this.#traffic.get(ref.unit) ?? 0;
        this.#admin.setTraffic(ref.unit, {
          synchronizerId,
          extraTrafficPurchased: ref.unit === sv ? 0 : 5_000_000,
          extraTrafficConsumed: consumed,
          baseTrafficRemainder: 200_000,
          lastConsumedCost: 0,
          at: new Date(now).toISOString(),
          serial: ref.unit === sv ? null : 1,
        });
      }
    }
  }

  // A node the fake Admin API does not have yet, or whose participant is new: added with the
  // participant's own id as its uid, registered on the synchronizer.
  #ensureNode(ref: NodeRef): void {
    const id = ref.node === "participant" ? this.#nodes.participantIdOf(ref.unit) : `${ref.node}-${ref.unit}::1220${fakeHex(`${ref.unit}/${ref.node}`, 64)}`;
    if (this.#uids.get(nodeKey(ref)) === id) return;
    this.#admin.addNode(ref.unit, ref.node, { uid: id });
    this.#uids.set(nodeKey(ref), id);
    this.#applied.set(nodeKey(ref), 0);
    this.#authorized.delete(nodeKey(ref));
    if (ref.node === "participant") this.#admin.register(ref.unit, { alias: this.#options.sv, synchronizerId: this.#nodes.synchronizerId });
  }

  // The transaction that brings a mapping to this content, or null when it already has it.
  #next(known: Map<string, { serial: number; json: string }>, content: TopologyMappingContent, store: TopologyStoreRef): TopologyTransaction | null {
    const draft = this.#admin.transaction({ store, content });
    const id = mappingKey(content, draft.key);
    const json = JSON.stringify(content);
    const before = known.get(id);
    if (before?.json === json) return null;
    const serial = (before?.serial ?? 0) + 1;
    known.set(id, { serial, json });
    return serial === 1 ? draft : this.#admin.transaction({ store, content, serial });
  }
}

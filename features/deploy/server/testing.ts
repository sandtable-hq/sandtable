// Small fakes of the ServerContext, NodeAccess, and LedgerApi for the handler tests. Only the tests
// import this. The real ones come from the daemon, packages/services, and packages/canton-client.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  NodeError,
  parseSpec,
  type Actor,
  type ChangeRequest,
  type LedgerApi,
  type LedgerRight,
  type LedgerUpdate,
  type Lock,
  type NetworkSnapshot,
  type NetworkSpec,
  type NetworkSpecInput,
  type NetworkState,
  type NodeAccess,
  type PackageRef,
  type Plan,
  type ServerContext,
  type Submission,
  type VettingEntry,
} from "@sandtable/model";
import { createMemoryDarStore, type DarStore } from "./dar-store.ts";
import { resolveDeps, type DeployDeps } from "./context.ts";

export const SYNC = "global::1220aaaa";

export interface FakeNode {
  participantId: string;
  packages: PackageRef[];
  parties: { party: string; local: boolean }[];
  users: Map<string, { primaryParty: string | null; rights: LedgerRight[] }>;
  vetting: VettingEntry[];
  // What an upload adds, by the DAR's bytes as text.
  darContents: Map<string, PackageRef[]>;
  // Makes the named method throw.
  failures: Partial<Record<keyof LedgerApi, NodeError | Error>>;
  // How submit answers.
  onSubmit: (submission: Submission, actor: Actor) => LedgerUpdate;
  calls: string[];
  submissions: { submission: Submission; actor: Actor }[];
}

export function fakeNode(unit: string): FakeNode {
  return {
    participantId: `PAR::${unit}::1220`,
    packages: [{ packageId: "stdlib", name: "daml-stdlib", version: "3.4.0" }],
    parties: [{ party: `st-${unit.replace(/-/g, "")}-1::1220${unit}`, local: true }],
    users: new Map([["ledger-api-user", { primaryParty: null, rights: [{ kind: "participantAdmin" }] }]]),
    vetting: [],
    darContents: new Map(),
    failures: {},
    onSubmit: (submission) => committed(submission),
    calls: [],
    submissions: [],
  };
}

export function committed(submission: Submission): LedgerUpdate {
  const [command] = submission.commands;
  return {
    header: {
      unit: "",
      offset: 42,
      updateId: "1220update",
      kind: "transaction",
      synchronizerId: SYNC,
      recordTime: "2026-11-30T12:00:00Z",
      commandId: submission.commandId,
      workflowId: null,
      templates: command ? [command.templateId] : [],
      witnesses: submission.actAs,
      paidTrafficCost: 1000,
    },
    events:
      command?.kind === "create"
        ? [
            {
              kind: "created",
              eventId: "e1",
              contractId: "00cid",
              templateId: command.templateId,
              witnesses: submission.actAs,
              signatories: submission.actAs,
              observers: [],
              payload: command.arguments,
            },
          ]
        : [],
  };
}

function check(node: FakeNode, method: keyof LedgerApi): void {
  node.calls.push(method);
  const failure = node.failures[method];
  if (failure) throw failure;
}

export function fakeLedger(node: FakeNode, actor: Actor): LedgerApi {
  const unsupported = (name: string) => async (): Promise<never> => {
    throw new Error(`the fake does not support ${name}`);
  };
  return {
    async ready() {
      return true;
    },
    async participantId() {
      check(node, "participantId");
      return node.participantId;
    },
    connectedSynchronizers: unsupported("connectedSynchronizers"),
    ledgerEnd: unsupported("ledgerEnd"),
    latestPrunedOffset: unsupported("latestPrunedOffset"),
    deleteUser: unsupported("deleteUser"),
    setPrimaryParty: unsupported("setPrimaryParty"),
    async parties() {
      check(node, "parties");
      return node.parties.map((party) => ({ ...party }));
    },
    async allocateParty(input) {
      check(node, "allocateParty");
      const party = `${input.hint}::1220${node.participantId.length}`;
      node.parties.push({ party, local: true });
      if (input.grantActAsTo !== undefined) node.users.get(input.grantActAsTo)?.rights.push({ kind: "actAs", party });
      return party;
    },
    async users() {
      check(node, "users");
      return [...node.users.entries()].map(([id, user]) => ({ id, primaryParty: user.primaryParty }));
    },
    async createUser(input) {
      check(node, "createUser");
      if (node.users.has(input.id)) return { created: false };
      node.users.set(input.id, { primaryParty: input.primaryParty ?? null, rights: [...input.rights] });
      return { created: true };
    },
    async rights(userId) {
      check(node, "rights");
      const user = node.users.get(userId);
      if (!user) throw new NodeError("not-found", `no user ${userId}`, "USER_NOT_FOUND");
      return [...user.rights];
    },
    async grantRights(userId, rights) {
      check(node, "grantRights");
      node.users.get(userId)?.rights.push(...rights);
    },
    revokeRights: unsupported("revokeRights"),
    async uploadDar(dar, options) {
      check(node, "uploadDar");
      const contents = node.darContents.get(new TextDecoder().decode(dar)) ?? [];
      for (const ref of contents) if (!node.packages.some((has) => has.packageId === ref.packageId)) node.packages.push(ref);
      if (options.vetAllPackages) {
        let entry = node.vetting.find((candidate) => candidate.participantId === node.participantId);
        if (!entry) {
          entry = { participantId: node.participantId, unit: null, synchronizerId: SYNC, packages: [] };
          node.vetting.push(entry);
        }
        for (const ref of contents) if (!entry.packages.some((has) => has.packageId === ref.packageId)) entry.packages.push(ref);
      }
    },
    async packages() {
      check(node, "packages");
      return node.packages.map((ref) => ({ ...ref }));
    },
    async vetting() {
      check(node, "vetting");
      return structuredClone(node.vetting);
    },
    updatesPage: unsupported("updatesPage"),
    updateById: unsupported("updateById"),
    updateByOffset: unsupported("updateByOffset"),
    recordTimeToOffset: unsupported("recordTimeToOffset"),
    activeContracts: unsupported("activeContracts"),
    async submit(submission) {
      check(node, "submit");
      node.submissions.push({ submission, actor });
      return node.onSubmit(submission, actor);
    },
  };
}

export function specOf(input: Partial<NetworkSpecInput> = {}): NetworkSpec {
  const parsed = parseSpec({
    apiVersion: "sandtable/v1",
    name: "demo",
    stack: "splice-0.10.3",
    units: [
      { id: "global", kind: "sv" },
      { id: "bank-a", kind: "validator" },
      { id: "bank-b", kind: "validator" },
    ],
    ...input,
  });
  if (!parsed.ok) throw new Error(`test spec is invalid: ${JSON.stringify(parsed.problems)}`);
  return parsed.value;
}

export function stateOf(units: Record<string, { parties?: Record<string, string>; operatorParty?: string }> = {}): NetworkState {
  const at = "2026-11-30T12:00:00.000Z";
  return {
    stateVersion: 1,
    instanceId: "inst-1",
    createdAt: at,
    appliedSpecRevision: "rev-1",
    units: Object.fromEntries(
      Object.entries(units).map(([id, unit], index) => [
        id,
        {
          instanceId: `u-${id}`,
          kind: id === "global" ? "sv" : "validator",
          intent: "running",
          block: index,
          parties: unit.parties ?? {},
          seed: {},
          ...(unit.operatorParty === undefined ? {} : { identity: { participantId: `PAR::${id}`, operatorParty: unit.operatorParty } }),
        },
      ]),
    ),
    departed: [],
    ready: null,
  };
}

export interface Harness {
  ctx: ServerContext;
  nodes: Record<string, FakeNode>;
  events: { topic: string; data: unknown }[];
  changes: ChangeRequest[];
  logs: string[];
  spec: NetworkSpec;
  state: NetworkState;
  // Units the fake NodeAccess was asked for, with the actor.
  asked: { unit: string; userId: string }[];
  // What the network service answers for the lock, or the error it throws.
  lock: Lock | null;
  lockError: Error | null;
}

export function harness(options: { spec?: NetworkSpec; state?: NetworkState; units?: string[] } = {}): Harness {
  const spec = options.spec ?? specOf();
  const state = options.state ?? stateOf();
  const units = options.units ?? spec.units.map((unit) => unit.id);
  const nodes = Object.fromEntries(units.map((unit) => [unit, fakeNode(unit)]));
  const events: Harness["events"] = [];
  const changes: ChangeRequest[] = [];
  const logs: string[] = [];
  const asked: Harness["asked"] = [];
  const access: NodeAccess = {
    ledger(unit, actor) {
      asked.push({ unit, userId: actor.userId });
      const node = nodes[unit];
      if (!node) throw new NodeError("unreachable", `no node for ${unit}`);
      return fakeLedger(node, actor);
    },
    validatorApp() {
      throw new Error("not used");
    },
    svApp() {
      throw new Error("not used");
    },
    scan() {
      throw new Error("not used");
    },
  };
  const h: Harness = {
    nodes,
    events,
    changes,
    logs,
    spec,
    state,
    asked,
    lock: null,
    lockError: null,
    ctx: {
      paths: { specDir: "/work", stateDir: "/work/.sandtable/demo" },
      network: {
        snapshot: async () => ({ specRevision: "rev-on-disk" }) as NetworkSnapshot,
        subscribe: () => () => undefined,
        lock: async () => {
          if (h.lockError !== null) throw h.lockError;
          return h.lock;
        },
        spec: async () => h.spec,
        state: async () => h.state,
        env: async () => {
          throw new Error("not used");
        },
        token: () => Promise.reject(new Error("not used")),
        async change(request) {
          changes.push(request);
          const plan: Plan = {
            id: "plan-1",
            title: "Add to the spec",
            specRevision: "rev-2",
            createdAt: "2026-11-30T12:00:00Z",
            state: "running",
            steps: [],
            restart: null,
            memory: null,
            adds: [],
            removes: [],
          };
          return plan;
        },
      },
      nodes: access,
      collectors: {
        status: () => [],
        headers: () => [],
      },
      events: { publish: (topic, data) => events.push({ topic, data }) },
      log: (message) => logs.push(message),
    },
  };
  return h;
}

export function memoryDeps(specDir = "/project", store: DarStore = createMemoryDarStore("/project/.sandtable/demo/dars")): DeployDeps {
  let ids = 0;
  return resolveDeps({
    paths: async () => ({ specDir, stateDir: join(specDir, ".sandtable", "demo") }),
    store: () => store,
    now: () => new Date("2026-11-30T12:00:00.000Z"),
    newCommandId: () => `cmd-${++ids}`,
  });
}

export async function temporaryDir(): Promise<{ dir: string; remove: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "st-deploy-"));
  return { dir, remove: () => rm(dir, { recursive: true, force: true }) };
}

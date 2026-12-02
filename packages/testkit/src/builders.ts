// Fixture builders: valid model objects with sensible defaults, so tests state only what matters
// to them. Every builder whose type has a schema in packages/model validates its result with that
// schema and throws if it is invalid, so a fixture can never be something the daemon would reject.
// Platform-neutral: no Node imports, so a browser test can use them too.

import {
  DEFAULT_PORT_BASE,
  ENDPOINT_NAMES,
  ENV_VERSION,
  EnvSchema,
  JournalEntrySchema,
  LockSchema,
  NetworkSnapshotSchema,
  NetworkStateSchema,
  PlanSchema,
  PORT_BLOCK_SIZE,
  SPEC_API_VERSION,
  StackManifestSchema,
  linksOf,
  networkFileOf,
  parseSpec,
  partyHint,
  type Capability,
  type ComposeProject,
  type ContainerRun,
  type Contribution,
  type DepartedSnapshot,
  type DepartedUnit,
  type Endpoint,
  type Env,
  type HostSnapshot,
  type JournalEntry,
  type LedgerEvent,
  type LedgerUpdate,
  type LinkSnapshot,
  type Lock,
  type LogLine,
  type NetworkChange,
  type NetworkSnapshot,
  type NetworkSpec,
  type NetworkSpecInput,
  type NetworkState,
  type Plan,
  type PlanStep,
  type RenderedLayout,
  type RunIntent,
  type SeedDar,
  type SeedParty,
  type SeedUser,
  type StackManifest,
  type UnitKindName,
  type UnitSnapshot,
  type UnitState,
  type UpdateHeader,
  type ValidatorUnitSpec,
  type NetworkFileInput,
  type AppDef,
} from "@sandtable/model";
import { FIXTURE_TIME, fakeFingerprint, fakeHex, type Clock } from "./clock.ts";
import { parseQualificationFile, type QualificationFile } from "./qualification.ts";

// ---------------------------------------------------------------------------------------------
// Constants shared by the builders, the fakes, and the fixture daemon

// A stack id for tests. Real stack ids and their version strings live only in stacks/ (AGENTS.md).
export const TEST_STACK_ID = "test-stack";
export const TEST_NETWORK = "demo";
export const TEST_SV = "global";
export const TEST_VALIDATORS: readonly string[] = ["bank-a", "bank-b"];

// The hosts of the shared layout (PLAN.md section 6.2).
export const SHARED_HOSTS: readonly string[] = ["canton", "splice", "postgres"];
// Docker Desktop's VM on the reference machine: 7.65 GiB (PLAN.md section 3).
export const REFERENCE_DOCKER_MIB = Math.round(7.65 * 1024);

// Port offsets inside a unit's block of 100 (PLAN.md section 6.5).
export const PORT_OFFSETS = {
  health: 0,
  ledgerApi: 1,
  adminApi: 2,
  validatorApi: 3,
  mediatorAdmin: 7,
  sequencerPublic: 8,
  sequencerAdmin: 9,
  scanApi: 12,
  svApi: 14,
  healthGrpc: 61,
  jsonApi: 75,
} as const;

// The pre-flight memory model of the shared layout: 4.2 GB for the SV and the shared overhead,
// plus 0.3 GB per running validator (PLAN.md section 3).
export function memoryEstimateMiB(runningValidators: number): number {
  return Math.round((4.2 + 0.3 * runningValidators) * 1024);
}

// ---------------------------------------------------------------------------------------------
// Spec

export interface SpecOptions {
  name?: string;
  stack?: string;
  sv?: string;
  // Validator ids, or validator unit specs when `connects` matters. Defaults to TEST_VALIDATORS.
  validators?: readonly (string | ValidatorUnitSpec)[];
  portBase?: number;
  parties?: SeedParty[];
  users?: SeedUser[];
  dars?: SeedDar[];
}

export function buildSpecInput(options: SpecOptions = {}): NetworkSpecInput {
  const validators = (options.validators ?? TEST_VALIDATORS).map((entry): ValidatorUnitSpec =>
    typeof entry === "string" ? { id: entry, kind: "validator" } : entry,
  );
  return {
    apiVersion: SPEC_API_VERSION,
    name: options.name ?? TEST_NETWORK,
    stack: options.stack ?? TEST_STACK_ID,
    runtime: { layout: "shared", portBase: options.portBase ?? DEFAULT_PORT_BASE },
    units: [{ id: options.sv ?? TEST_SV, kind: "sv" }, ...validators],
    seed: { parties: options.parties ?? [], users: options.users ?? [], dars: options.dars ?? [] },
  };
}

// The same network as a sandtable.json at sandtable/v2, as a suite writes it to disk.
export function buildNetworkFile(options: SpecOptions = {}): NetworkFileInput {
  return networkFileOf(buildSpecInput(options));
}

// A parsed, valid spec. Throws with every problem when the options make an invalid one.
export function buildSpec(options: SpecOptions = {}): NetworkSpec {
  return validSpec(buildSpecInput(options));
}

export function validSpec(input: unknown): NetworkSpec {
  const parsed = parseSpec(input);
  if (!parsed.ok) throw new Error(`invalid spec fixture:\n${parsed.problems.map((problem) => `  ${problem.path}: ${problem.message}`).join("\n")}`);
  return parsed.value;
}

// ---------------------------------------------------------------------------------------------
// Identities, the same everywhere a fixture or fake derives them

export function participantIdOf(unit: string, instance = 1): string {
  return `${unit}::${fakeFingerprint(`participant:${unit}:${instance}`)}`;
}

export function operatorPartyOf(unit: string, instance = 1): string {
  return `${partyHint(unit)}::${fakeFingerprint(`participant:${unit}:${instance}`)}`;
}

export function instanceIdOf(unit: string, instance = 1): string {
  return `${unit}-${fakeHex(`instance:${unit}:${instance}`, 8)}`;
}

// ---------------------------------------------------------------------------------------------
// State and journal

export interface StateOptions {
  instanceId?: string;
  createdAt?: string;
  appliedSpecRevision?: string | null;
  // Units that exist in state, in spec order. Defaults to every unit of the spec.
  include?: readonly string[];
  intents?: Readonly<Record<string, RunIntent>>;
  departed?: DepartedUnit[];
  // Whether a configuration has become ready. Defaults to true.
  ready?: boolean;
  // Field overrides per unit.
  units?: Readonly<Record<string, Partial<UnitState>>>;
}

export function buildUnitState(unit: string, kind: "sv" | "validator", block: number, fields: Partial<UnitState> = {}, at = FIXTURE_TIME): UnitState {
  const base: UnitState = {
    instanceId: instanceIdOf(unit),
    kind,
    intent: "running",
    block,
    identity: kind === "validator" ? { participantId: participantIdOf(unit), operatorParty: operatorPartyOf(unit) } : { participantId: participantIdOf(unit) },
    parties: {},
    seed: {},
  };
  if (kind === "validator") base.onboardingSecret = { value: `secret-${fakeHex(`secret:${unit}`, 40)}`, issuedAt: at };
  return { ...base, ...fields };
}

export function buildState(spec: NetworkSpec, options: StateOptions = {}): NetworkState {
  const at = options.createdAt ?? FIXTURE_TIME;
  const include = new Set(options.include ?? spec.units.map((unit) => unit.id));
  const units: Record<string, UnitState> = {};
  spec.units.forEach((unit, block) => {
    if (!include.has(unit.id)) return;
    const intent = options.intents?.[unit.id] ?? "running";
    units[unit.id] = buildUnitState(unit.id, unit.kind, block, { intent, ...options.units?.[unit.id] }, at);
  });
  const ready = options.ready ?? true;
  return NetworkStateSchema.parse({
    stateVersion: 1,
    instanceId: options.instanceId ?? `nw-${fakeHex(`network:${spec.name}`, 8)}`,
    createdAt: at,
    appliedSpecRevision: options.appliedSpecRevision === undefined ? null : options.appliedSpecRevision,
    units,
    departed: options.departed ?? [],
    ready: ready
      ? {
          configHash: fakeHex(`config:${Object.keys(units).join(",")}`, 12),
          units: Object.entries(units)
            .filter(([, unit]) => unit.intent === "running")
            .map(([id]) => id),
          at,
        }
      : null,
  });
}

export interface JournalOptions {
  operationId?: string;
  clock?: Clock;
  // How the operation ends. "failed" fails at `failAt`, or at the restart step.
  outcome?: "done" | "failed" | "cancelled";
  failAt?: string;
  error?: string;
}

// The journal of one operation running a plan: started, approved when a step needs it, each step
// started and finished, and finished. A failed restart is followed by a rollback entry.
export function buildJournal(plan: Plan, options: JournalOptions = {}): JournalEntry[] {
  let tick = 0;
  const at = (): string => (options.clock ? options.clock.now().toISOString() : new Date(new Date(FIXTURE_TIME).getTime() + 1000 * tick++).toISOString());
  const operationId = options.operationId ?? `op-${plan.id}`;
  const outcome = options.outcome ?? "done";
  const failAt = outcome === "failed" ? (options.failAt ?? plan.restart?.stepId ?? plan.steps[plan.steps.length - 1]?.id) : undefined;
  const entries: unknown[] = [{ at: at(), operationId, event: "operation-started", planId: plan.id, specRevision: plan.specRevision }];
  const needApproval = plan.steps.filter((step) => step.class !== "safe").map((step) => step.id);
  if (needApproval.length > 0)
    entries.push({ at: at(), operationId, event: "approved", planId: plan.id, steps: needApproval, specRevision: plan.specRevision });
  for (const step of plan.steps) {
    if (outcome === "cancelled") break;
    entries.push({ at: at(), operationId, event: "step-started", stepId: step.id });
    if (step.id === failAt) {
      entries.push({ at: at(), operationId, event: "step-failed", stepId: step.id, error: options.error ?? "the hosts were not ready by the deadline" });
      if (step.id === plan.restart?.stepId)
        entries.push({
          at: at(),
          operationId,
          event: "rolled-back",
          toConfigHash: fakeHex("config:last-ready", 12),
          reason: "the hosts were not ready by the deadline",
        });
      break;
    }
    entries.push({ at: at(), operationId, event: "step-finished", stepId: step.id });
  }
  entries.push({ at: at(), operationId, event: "operation-finished", state: outcome });
  return entries.map((entry) => JournalEntrySchema.parse(entry));
}

// ---------------------------------------------------------------------------------------------
// What /api/network reports

export function endpointsFor(kind: UnitKindName, portBase: number): Endpoint[] {
  const http = (offset: number): string => `http://127.0.0.1:${portBase + offset}`;
  const grpc = (offset: number): string => `127.0.0.1:${portBase + offset}`;
  const participant: Endpoint[] = [
    { name: ENDPOINT_NAMES.jsonApi, address: http(PORT_OFFSETS.jsonApi), protocol: "http", auth: "token" },
    { name: ENDPOINT_NAMES.ledgerApi, address: grpc(PORT_OFFSETS.ledgerApi), protocol: "grpc", auth: "token" },
    { name: ENDPOINT_NAMES.adminApi, address: grpc(PORT_OFFSETS.adminApi), protocol: "grpc", auth: "none" },
    { name: ENDPOINT_NAMES.validatorApi, address: http(PORT_OFFSETS.validatorApi), protocol: "http", auth: "token" },
  ];
  if (kind !== "sv") return participant;
  return [
    ...participant,
    { name: ENDPOINT_NAMES.svApi, address: http(PORT_OFFSETS.svApi), protocol: "http", auth: "token" },
    { name: ENDPOINT_NAMES.scanApi, address: http(PORT_OFFSETS.scanApi), protocol: "http", auth: "none" },
  ];
}

export function buildUnitSnapshot(fields: Partial<UnitSnapshot> & { id: string }): UnitSnapshot {
  const kind = fields.kind ?? "validator";
  const portBase = fields.portBase === undefined ? DEFAULT_PORT_BASE + PORT_BLOCK_SIZE : fields.portBase;
  return {
    instanceId: instanceIdOf(fields.id),
    kind,
    status: "running",
    statusDetail: null,
    activity: null,
    intent: "running",
    inSpec: true,
    hosts: [...SHARED_HOSTS],
    portBase,
    participantId: participantIdOf(fields.id),
    operatorParty: kind === "validator" ? operatorPartyOf(fields.id) : null,
    endpoints: portBase === null ? [] : endpointsFor(kind, portBase),
    ...fields,
  };
}

export function buildHostSnapshot(fields: Partial<HostSnapshot> & { name: string }): HostSnapshot {
  return { status: "running", units: [], memoryMiB: null, limitMiB: null, ...fields };
}

export interface SnapshotOptions {
  spec?: NetworkSpec;
  // Defaults to every spec unit created and running.
  state?: NetworkState;
  specRevision?: string;
  appliedSpecRevision?: string | null;
  observedAt?: string;
  dockerMiB?: number;
  // The apps the network is composed of. None by default.
  apps?: AppDef[];
}

// A network snapshot consistent with a spec and a state: what the daemon would report for them when
// every unit is as its intent says.
export function buildNetworkSnapshot(options: SnapshotOptions = {}): NetworkSnapshot {
  const spec = options.spec ?? buildSpec();
  const state = options.state ?? buildState(spec);
  const specRevision = options.specRevision ?? fakeHex(`revision:${spec.name}`, 64);
  const units: UnitSnapshot[] = spec.units.map((unit) => {
    const unitState = state.units[unit.id];
    if (!unitState) {
      return buildUnitSnapshot({
        id: unit.id,
        kind: unit.kind,
        instanceId: null,
        status: "absent",
        hosts: [],
        portBase: null,
        participantId: null,
        operatorParty: null,
      });
    }
    const running = unitState.intent === "running";
    return buildUnitSnapshot({
      id: unit.id,
      kind: unit.kind,
      instanceId: unitState.instanceId,
      status: running ? "running" : "stopped",
      statusDetail: running ? null : "Parked: left out of the running configuration. Its databases are kept.",
      intent: unitState.intent,
      hosts: running ? [...SHARED_HOSTS] : [],
      portBase: spec.runtime.portBase + PORT_BLOCK_SIZE * unitState.block,
      participantId: unitState.identity?.participantId ?? null,
      operatorParty: unitState.identity?.operatorParty ?? null,
    });
  });
  for (const [id, unitState] of Object.entries(state.units)) {
    if (spec.units.some((unit) => unit.id === id)) continue;
    units.push(
      buildUnitSnapshot({
        id,
        kind: unitState.kind,
        instanceId: unitState.instanceId,
        status: "orphaned",
        statusDetail: "No longer in the spec. Kept running until its removal is approved.",
        intent: unitState.intent,
        inSpec: false,
        portBase: spec.runtime.portBase + PORT_BLOCK_SIZE * unitState.block,
        participantId: unitState.identity?.participantId ?? null,
        operatorParty: unitState.identity?.operatorParty ?? null,
      }),
    );
  }
  const runningIds = units.filter((unit) => unit.hosts.includes("canton")).map((unit) => unit.id);
  const createdIds = units.filter((unit) => unit.instanceId !== null).map((unit) => unit.id);
  const links: LinkSnapshot[] = spec.units.flatMap((unit) =>
    unit.kind === "validator"
      ? linksOf(spec, unit).map((to): LinkSnapshot => ({ from: unit.id, to, state: runningIds.includes(unit.id) ? "connected" : "disconnected" }))
      : [],
  );
  const departed: DepartedSnapshot[] = state.departed.map((unit) => ({
    id: unit.id,
    instanceId: unit.instanceId,
    participantId: unit.participantId ?? null,
    removedAt: unit.removedAt,
  }));
  const runningValidators = units.filter((unit) => unit.kind === "validator" && unit.status === "running").length;
  return NetworkSnapshotSchema.parse({
    name: spec.name,
    instanceId: state.instanceId,
    layout: spec.runtime.layout,
    specRevision,
    appliedSpecRevision: options.appliedSpecRevision === undefined ? specRevision : options.appliedSpecRevision,
    observedAt: options.observedAt ?? FIXTURE_TIME,
    hosts: [
      buildHostSnapshot({ name: "canton", units: runningIds }),
      buildHostSnapshot({ name: "splice", units: runningIds }),
      buildHostSnapshot({ name: "postgres", units: createdIds }),
    ],
    units,
    links,
    departed,
    memory: { usedMiB: memoryEstimateMiB(runningValidators), dockerMiB: options.dockerMiB ?? REFERENCE_DOCKER_MIB },
    apps: options.apps ?? [],
  });
}

export interface EnvOptions {
  audience?: string;
  // Alias to party id, per unit.
  parties?: Readonly<Record<string, Record<string, string>>>;
  // Ledger user ids the spec seeds, per unit.
  users?: Readonly<Record<string, readonly string[]>>;
}

// The connection contract for a snapshot: every unit that has been created.
export function buildEnv(snapshot: NetworkSnapshot, options: EnvOptions = {}): Env {
  return EnvSchema.parse({
    version: ENV_VERSION,
    network: snapshot.name,
    audience: options.audience ?? "test-audience",
    units: snapshot.units
      .filter((unit) => unit.instanceId !== null)
      .map((unit) => ({
        id: unit.id,
        kind: unit.kind,
        endpoints: unit.endpoints,
        parties: options.parties?.[unit.id] ?? {},
        users: [...(options.users?.[unit.id] ?? [])],
        adminToken: `test-admin-token-${unit.id}`,
      })),
  });
}

export function buildLogLines(host: string, unit: string | null, texts: readonly string[], start = FIXTURE_TIME): LogLine[] {
  const base = new Date(start).getTime();
  return texts.map((text, index) => ({ at: new Date(base + 1000 * index).toISOString(), host, unit, level: "INFO", text }));
}

// ---------------------------------------------------------------------------------------------
// Plans

export function buildPlanStep(fields: Partial<PlanStep> & { id: string }): PlanStep {
  return { class: "safe", title: `Step ${fields.id}`, unit: null, interrupts: null, loses: null, state: "pending", detail: null, ...fields };
}

export function buildPlan(fields: Partial<Plan> = {}): Plan {
  return PlanSchema.parse({
    id: "plan-0001",
    title: "A plan",
    specRevision: fakeHex("revision:demo", 64),
    createdAt: FIXTURE_TIME,
    state: "running",
    steps: [buildPlanStep({ id: "s1" })],
    restart: null,
    memory: null,
    adds: [],
    removes: [],
    ...fields,
  });
}

export interface PlanOptions {
  id?: string;
  specRevision?: string;
  createdAt?: string;
  // Units running before the plan, which a restart interrupts. Validators among them count for the
  // memory estimate.
  running?: readonly string[];
  // The sv unit's id, so it is not counted as a validator.
  sv?: string;
  dockerMiB?: number;
  // Validators offline before the plan: running again brings them online, with no restart.
  offline?: readonly string[];
}

function listOf(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

// The plan the shared layout makes for a set of changes, with the steps of PLAN.md section 6.2:
// one restart for every change to the set of nodes, however many there are. Disruptive and
// destructive steps wait for approval. Taking a running validator offline, and bringing an offline
// one online, restart nothing: their steps are safe and come after any restart (section 6.7). The
// fixture daemon plans changes with this too.
export function planForChanges(changes: readonly NetworkChange[], options: PlanOptions = {}): Plan {
  const sv = options.sv ?? TEST_SV;
  const offlineBefore = options.offline ?? [];
  const adds = changes.flatMap((change) => (change.op === "add-validator" ? [change.id] : []));
  const removes = changes.flatMap((change) => (change.op === "remove-unit" ? [change.id] : []));
  const parks = changes.flatMap((change) => (change.op === "set-intent" && change.intent === "stopped" ? [change.id] : []));
  const intentRunning = changes.flatMap((change) => (change.op === "set-intent" && change.intent === "running" ? [change.id] : []));
  const resumes = intentRunning.filter((id) => !offlineBefore.includes(id));
  const online = intentRunning.filter((id) => offlineBefore.includes(id));
  const offline = changes.flatMap((change) => (change.op === "set-intent" && change.intent === "offline" ? [change.id] : []));
  const running = options.running ?? [];
  const steps: PlanStep[] = [];
  const step = (fields: Omit<Partial<PlanStep>, "id">): PlanStep => {
    const made = buildPlanStep({ ...fields, id: `s${steps.length + 1}` });
    steps.push(made);
    return made;
  };

  for (const id of adds) step({ title: `Issue an onboarding secret for ${id}`, unit: id });
  let restart: Plan["restart"] = null;
  if (adds.length + removes.length + parks.length + resumes.length > 0) {
    step({ title: "Render the new configuration and validate it" });
    for (const id of adds) step({ title: `Create the databases participant-${id} and validator-${id}`, unit: id });
    const interrupted = running.filter((id) => !removes.includes(id));
    const restartStep = step({
      class: "disruptive",
      title: "Restart the shared processes with the new configuration",
      interrupts: interrupted.length > 0 ? `${listOf(interrupted)} until they are ready again, about 90 seconds` : null,
      state: "awaiting-approval",
    });
    step({ title: "Wait until every node is ready, or roll back to the last configuration that became ready" });
    for (const id of adds) step({ title: `Record the participant id and operator party of ${id}`, unit: id });
    for (const id of removes)
      step({
        class: "destructive",
        title: `Drop the databases of ${id}`,
        unit: id,
        loses: `The ledger data of ${id}: databases participant-${id} and validator-${id}. Its license and parties stay on the synchronizer.`,
        state: "awaiting-approval",
      });
    restart = { hosts: ["canton", "splice"], expectedSeconds: 90, stepId: restartStep.id };
  }
  for (const id of online) {
    step({ title: `Connect ${id}'s participant to its synchronizers again`, unit: id });
    step({ title: `Record that ${id} is online again`, unit: id });
  }
  for (const id of offline) {
    if (!offlineBefore.includes(id)) step({ title: `Record that ${id} is to be offline`, unit: id });
    step({
      title: `Disconnect ${id}'s participant from its synchronizers`,
      unit: id,
      interrupts: `${id} stops seeing and confirming transactions, and its apps get errors, until it is brought online. Nothing is lost`,
    });
  }
  for (const change of changes) {
    if (change.op === "adopt-party") step({ title: `Add party ${change.party.alias} on ${change.party.on} to the spec`, unit: change.party.on });
    if (change.op === "adopt-user") step({ title: `Add user ${change.user.id} on ${change.user.on} to the spec`, unit: change.user.on });
    if (change.op === "adopt-dar") step({ title: `Add ${change.dar.path} to the spec` });
  }

  const validatorsBefore = running.filter((id) => id !== sv).length;
  const validatorsAfter = validatorsBefore + adds.length + resumes.length - removes.filter((id) => running.includes(id)).length - parks.length;
  const titles = [
    adds.length > 0 ? `Add ${adds.length === 1 ? "validator" : "validators"} ${listOf(adds)}` : "",
    parks.length > 0 ? `Park ${listOf(parks)}` : "",
    resumes.length > 0 ? `Bring back ${listOf(resumes)}` : "",
    offline.length > 0 ? `Take ${listOf(offline)} offline` : "",
    online.length > 0 ? `Bring ${listOf(online)} online` : "",
    removes.length > 0 ? `Remove ${listOf(removes)}` : "",
    changes.some((change) => change.op.startsWith("adopt-")) ? "Add objects to the spec" : "",
  ].filter(Boolean);
  return PlanSchema.parse({
    id: options.id ?? "plan-0001",
    title: titles.join("; ") || "No changes",
    specRevision: options.specRevision ?? fakeHex("revision:demo", 64),
    createdAt: options.createdAt ?? FIXTURE_TIME,
    state: steps.some((item) => item.state === "awaiting-approval") ? "awaiting-approval" : steps.length === 0 ? "done" : "running",
    steps,
    restart,
    memory: restart
      ? {
          beforeMiB: memoryEstimateMiB(validatorsBefore),
          afterMiB: memoryEstimateMiB(Math.max(0, validatorsAfter)),
          limitMiB: options.dockerMiB ?? REFERENCE_DOCKER_MIB,
        }
      : null,
    adds,
    removes,
  });
}

export function addValidatorsPlan(ids: readonly string[], options: PlanOptions = {}): Plan {
  return planForChanges(
    ids.map((id) => ({ op: "add-validator", id })),
    options,
  );
}

export function removeUnitPlan(id: string, options: PlanOptions = {}): Plan {
  return planForChanges([{ op: "remove-unit", id }], options);
}

export function setIntentPlan(id: string, intent: RunIntent, options: PlanOptions = {}): Plan {
  return planForChanges([{ op: "set-intent", id, intent }], options);
}

// ---------------------------------------------------------------------------------------------
// Lock, stack manifest, qualification

export function buildLock(spec: NetworkSpec, fields: Partial<Lock> = {}): Lock {
  return LockSchema.parse({
    lockVersion: 1,
    sandtable: "0.0.0",
    stack: { id: spec.stack, manifest: fakeHex(`manifest:${spec.stack}`, 64) },
    images: {},
    portBlocks: Object.fromEntries(spec.units.map((unit, block) => [unit.id, block])),
    dars: {},
    ...fields,
  });
}

// A manifest with placeholder versions. Real versions are written only in stacks/ (AGENTS.md).
export function buildStackManifest(fields: Partial<StackManifest> = {}): StackManifest {
  return StackManifestSchema.parse({
    id: TEST_STACK_ID,
    splice: "0.0.0-test",
    canton: "0.0.0-test",
    damlSdk: "0.0.0-test",
    minCompose: "2.26.0",
    upstream: { repository: "example/upstream", tag: "test", path: "cluster/compose" },
    upstreamFiles: { "localnet/compose.yaml": { sha256: fakeHex("upstream:localnet/compose.yaml", 64) } },
    ...fields,
  });
}

// Results for the capabilities given. See qualification.ts for why this is not the model's
// Qualification type.
export function buildQualification(
  stack: string,
  results: Partial<Record<Capability, { passed: boolean; at?: string; tools?: Record<string, string>; report?: string }>>,
): QualificationFile {
  return parseQualificationFile({
    stack,
    results: Object.fromEntries(
      Object.entries(results).map(([capability, result]) => [
        capability,
        {
          passed: result.passed,
          at: result.at ?? FIXTURE_TIME,
          tools: result.tools ?? { node: "22.18.0" },
          ...(result.report ? { report: result.report } : {}),
        },
      ]),
    ),
  });
}

// ---------------------------------------------------------------------------------------------
// Ledger

export function buildUpdateHeader(fields: Partial<UpdateHeader> = {}): UpdateHeader {
  return {
    unit: "bank-a",
    offset: 1,
    updateId: fakeFingerprint(`update:${fields.offset ?? 1}`),
    kind: "transaction",
    synchronizerId: `global::${fakeFingerprint("synchronizer:global")}`,
    recordTime: FIXTURE_TIME,
    commandId: null,
    workflowId: null,
    templates: [],
    witnesses: [],
    paidTrafficCost: null,
    ...fields,
  };
}

export function buildCreatedEvent(fields: Partial<Extract<LedgerEvent, { kind: "created" }>> = {}): LedgerEvent {
  return {
    kind: "created",
    eventId: "#0:0",
    contractId: `00${fakeHex(`contract:${fields.eventId ?? "0"}`, 64)}`,
    templateId: "pkg:Main:Asset",
    witnesses: [],
    signatories: [],
    observers: [],
    payload: {},
    ...fields,
  };
}

export function buildLedgerUpdate(fields: { header?: Partial<UpdateHeader>; events?: LedgerEvent[] } = {}): LedgerUpdate {
  const events = fields.events ?? [buildCreatedEvent()];
  const header = buildUpdateHeader({
    templates: [...new Set(events.map((event) => event.templateId))],
    witnesses: [...new Set(events.flatMap((event) => event.witnesses))],
    ...fields.header,
  });
  return { header, events };
}

// ---------------------------------------------------------------------------------------------
// Runtime, units, layouts

export function buildComposeProject(fields: Partial<ComposeProject> = {}): ComposeProject {
  const project = fields.project ?? `st-${TEST_NETWORK}`;
  return {
    project,
    projectDirectory: "/upstream/localnet",
    dir: `/sandtable/${TEST_NETWORK}`,
    files: ["/upstream/localnet/compose.yaml", `/sandtable/${TEST_NETWORK}/overlay.yaml`],
    envFiles: [],
    profiles: [],
    allProfiles: [],
    env: {},
    ...fields,
  };
}

export function buildContainerRun(fields: Partial<ContainerRun> & { name: string }): ContainerRun {
  return {
    service: fields.name.split("-").pop() ?? fields.name,
    id: fakeHex(`container:${fields.name}`, 64),
    state: "running",
    exitCode: 0,
    startedAt: FIXTURE_TIME,
    health: null,
    ...fields,
  };
}

export function buildContribution(fields: Partial<Contribution> = {}): Contribution {
  return {
    canton: null,
    splice: null,
    databases: [],
    ports: [],
    env: {},
    additionalConfig: { canton: [], splice: [] },
    memoryMiB: 300,
    databaseConnections: 0,
    ...fields,
  };
}

export function buildRenderedLayout(fields: Partial<RenderedLayout> = {}): RenderedLayout {
  return {
    configHash: fakeHex("config:rendered", 12),
    projects: [buildComposeProject()],
    files: [],
    ports: [],
    databases: [],
    problems: [],
    ...fields,
  };
}

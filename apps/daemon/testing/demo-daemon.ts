// A demo daemon: the real daemon, layout, unit kinds, and feature modules on the testkit's fakes,
// with a network brought up through the daemon's own API and ledger activity on it, so every screen
// of the web app shows something without Docker. `demo.ts` runs it; `demo.test.ts` checks it.
//
// 1. A temporary project folder (project.ts): an sv unit and three validators, parties, users, and
//    a DAR from the stack's fixtures.
// 2. The daemon as main.ts wires it, but with the fake world (world.ts) in place of Docker and the
//    nodes.
// 3. The network is planned and approved through the control API, as the CLI does, so plans, steps,
//    and the journal are real. Then a few more things the way a developer adds them (a party and a
//    DAR through the deploy feature, users straight on the nodes), and the ledger story
//    (activity.ts).
// 4. With the "busy" scenario, one validator is parked and a plan that adds another waits for
//    approval.

import { rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { LOCALNET_AUDIENCE, signToken } from "@sandtable/canton-client";
import { sharedLayout } from "@sandtable/layout-shared";
import { ADMIN_USER, NodeError, type NetworkSnapshot, type NodeAccess, type PackageRef, type Plan } from "@sandtable/model";
import { svKind } from "@sandtable/unit-sv";
import { validatorKind } from "@sandtable/unit-validator";
import { createDaemon, discoverServerModules, sessionUrl, type Daemon } from "../src/index.ts";
import { Activity, NON_CONSUMING_CHOICES, tradeDar } from "./activity.ts";
import { makeProject, NETWORK, PARTIES, REPO_ROOT, SV, templateIdIn, VALIDATORS, type DemoProject } from "./project.ts";
import { createWorld, type DemoWorld } from "./world.ts";

export const SCENARIOS = ["default", "busy"] as const;
export type Scenario = (typeof SCENARIOS)[number];

// The validator the busy scenario parks, and the one its waiting plan adds.
export const PARKED = "issuer";
export const WAITING = "bank-c";

export interface DemoOptions {
  scenario?: Scenario;
  // 0 picks a free port.
  port?: number;
  // The web dev server's origin, which the daemon then accepts.
  devOrigin?: string | null;
  token?: string;
  // How often a little more ledger activity happens. Null: none after the start.
  trickleMs?: number | null;
  // The built web app to serve. Defaults to apps/web/dist when it exists.
  webDist?: string | null;
  // A folder of UI files to serve as an app of the spec, through the apps feature's gateway.
  appUi?: string | null;
  // A Markdown file to copy into the project as the spec's guide.
  guide?: string | null;
  // A Daml project's folder, such as examples/hello/daml, to copy into the project as daml/, with its
  // DAR in the seed, for watch mode. Uploads of DARs built from it reach the fake nodes with their
  // real packages.
  daml?: string | null;
  log?: (message: string) => void;
}

export interface DemoHandle {
  url: string;
  token: string;
  // The URL with the token in its fragment, as the daemon prints it.
  sessionUrl: string;
  dir: string;
  network: string;
  scenario: Scenario;
  webDist: string | null;
  daemon: Daemon;
  world: DemoWorld;
  project: DemoProject;
  // Transactions the demo submitted.
  transactions(): number;
  // Stops the daemon and the timers, and removes the project folder.
  stop(): Promise<void>;
}

// What the demo reads of GET /api/ledger/collectors. A feature's types are its own; the demo needs
// only these fields.
interface CollectorRow {
  unit: string;
  state: string;
  departed: boolean;
  lastOffset: number | null;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

// Node access whose uploads first tell the fake nodes what a DAR holds, so a DAR built while the demo
// runs, as watch mode builds one, is listed with its real packages. A DAR that cannot be read is
// uploaded as the fake nodes take any bytes. Like a participant, as the smart contract upgrade guide
// on docs.canton.network describes it, an upload whose main package has the name and version of a
// package the node has, with other contents, is refused with KNOWN_DAR_VERSION, so the Watch tab's
// refusal and its version bump can be tried. The real participant's answer is checked live.
function withDarsRead(
  access: NodeAccess,
  packagesOf: (bytes: Uint8Array) => PackageRef[],
  register: (bytes: Uint8Array, packages: PackageRef[]) => void,
): NodeAccess {
  return {
    ...access,
    ledger: (unit, actor) => {
      const ledger = access.ledger(unit, actor);
      return {
        ...ledger,
        uploadDar: async (dar, upload, options) => {
          let packages: PackageRef[] = [];
          try {
            packages = packagesOf(dar);
          } catch {
            // Not readable: the fake lists it as one package named by its checksum.
          }
          const [main] = packages;
          if (main !== undefined && main.name !== null) {
            const clash = (await ledger.packages()).find((ref) => ref.name === main.name && ref.version === main.version && ref.packageId !== main.packageId);
            if (clash !== undefined)
              throw new NodeError(
                "rejected",
                `KNOWN_DAR_VERSION: ${unit} already has ${main.name} ${main.version} as package ${clash.packageId.slice(0, 12)}…, and the uploaded DAR's main package ${main.packageId.slice(0, 12)}… has the same name and version (the demo's fake node, as a participant does)`,
                "KNOWN_DAR_VERSION",
              );
          }
          if (packages.length > 0) register(dar, packages);
          return ledger.uploadDar(dar, upload, options);
        },
      };
    },
  };
}

// The control API as a client sees it.
function client(url: string, token: string) {
  const call = async <T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> => {
    const response = await fetch(`${url}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const answer = (await response.json()) as T;
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(answer)}`);
    return answer;
  };
  const settled = async (id: string): Promise<Plan> => {
    for (let i = 0; i < 3000; i++) {
      const plan = await call<Plan>("GET", `/api/plans/${id}`);
      const next = plan.steps.find((step) => step.state !== "done");
      const blocked = plan.state === "awaiting-approval" && next !== undefined && (next.state === "awaiting-approval" || next.state === "uncertain");
      if (blocked || plan.state === "done" || plan.state === "failed" || plan.state === "cancelled") return plan;
      await sleep(20);
    }
    throw new Error(`plan ${id} did not settle within a minute`);
  };
  // Approves every step that waits, as `sandtable approve` does, and waits for the plan to end.
  const approveAll = async (plan: Plan): Promise<Plan> => {
    const waiting = (await settled(plan.id)).steps.filter((step) => step.state === "awaiting-approval" || step.state === "uncertain").map((step) => step.id);
    if (waiting.length > 0) await call("POST", `/api/plans/${plan.id}/approve`, { specRevision: plan.specRevision, steps: waiting });
    const done = await settled(plan.id);
    if (done.state !== "done")
      throw new Error(
        `plan "${done.title}" ended ${done.state}: ${JSON.stringify(done.steps.filter((step) => step.state !== "done").map((step) => [step.id, step.state, step.detail]))}`,
      );
    return done;
  };
  return { call, settled, approveAll };
}

export async function startDemo(options: DemoOptions = {}): Promise<DemoHandle> {
  const scenario = options.scenario ?? "default";
  const log = options.log ?? ((message: string) => console.error(message));
  const project = await makeProject({ appUi: options.appUi ?? null, guide: options.guide ?? null, daml: options.daml ?? null });
  const timers: ReturnType<typeof setInterval>[] = [];
  let daemon: Daemon | null = null;
  const stop = async (): Promise<void> => {
    for (const timer of timers.splice(0)) clearInterval(timer);
    try {
      await daemon?.stop();
    } finally {
      await rm(project.dir, { recursive: true, force: true });
    }
  };

  try {
    const world = createWorld({ network: NETWORK, sv: SV, nonConsumingChoices: NON_CONSUMING_CHOICES, topologyLagMs: 2_000, slowTopology: { issuer: 15_000 } });
    const { nodes } = world;
    const admin = { userId: ADMIN_USER };
    const trade = tradeDar();
    for (const dar of project.dars) nodes.registerDar(dar.bytes, dar.packages);
    nodes.registerDar(trade.bytes, trade.packages);
    if (project.damlDar !== null) nodes.registerDar(project.damlDar.bytes, project.damlDar.packages);
    // The SV holds Splice's own DARs before anything starts.
    for (const dar of project.dars) await nodes.ledger(SV, admin).uploadDar(dar.bytes, { vetAllPackages: true });
    nodes.setAllStatus("down");

    const activity = new Activity({ nodes, world, onboardingTemplate: templateIdIn(project.seedDar, "ValidatorOnboarding") });
    world.hooks.secretIssued = (secret) => activity.secretIssued(secret);
    world.hooks.validatorOnboarded = (unit, secret) => activity.validatorOnboarded(unit, secret);

    const defaultDist = join(REPO_ROOT, "apps", "web", "dist");
    const webDist = options.webDist !== undefined ? options.webDist : (await isDirectory(defaultDist)) ? defaultDist : null;
    const running = createDaemon({
      root: project.dir,
      layout: sharedLayout,
      kinds: { sv: svKind, validator: validatorKind },
      driver: world.daemonDriver,
      nodes:
        project.damlDar === null
          ? world.daemonNodes
          : withDarsRead(world.daemonNodes, project.packagesOf, (bytes, packages) => nodes.registerDar(bytes, packages)),
      tokens: { audience: LOCALNET_AUDIENCE, token: (user) => signToken(user) },
      stack: async () => project.stack,
      upstreamDir: () => join(project.dir, ".sandtable", "cache", "upstream", project.stack.manifest.id),
      modules: await discoverServerModules(join(REPO_ROOT, "features")),
      webDist,
      devOrigin: options.devOrigin ?? null,
      port: options.port ?? 0,
      ...(options.token !== undefined ? { token: options.token } : {}),
      log,
    });
    daemon = running;
    world.stateFrom(() => running.network?.engine.state);
    const info = await running.start();
    const api = client(info.url, info.token);

    // The topology stores follow the Ledger API from the start, so their rows carry the times things
    // happened at. Recorded calls are forgotten now and then.
    const syncTopology = (): void => {
      world.syncTopology().catch((error: unknown) => log(`demo: topology: ${error instanceof Error ? error.message : String(error)}`));
    };
    timers.push(setInterval(syncTopology, 1_000));
    timers.push(setInterval(() => world.trimCalls(), 60_000));

    // Up, as `sandtable up` brings it: plan from the spec, approve, follow.
    log("demo: bringing the network up through the control API");
    await api.approveAll(await api.call<Plan>("POST", "/api/plans/from-spec"));

    // What a developer adds by hand: a party and a DAR through the deploy feature, the validator
    // apps' wallet users, a user with read access everywhere, and a right lost on the node.
    for (const unit of VALIDATORS) {
      const operator = nodes.operatorPartyOf(unit);
      if (operator !== null) nodes.createUser(unit, unit, [{ kind: "actAs", party: operator }], operator);
      await nodes.ledger(unit, admin).uploadDar(trade.bytes, { vetAllPackages: true });
    }
    nodes.createUser("bank-a", "ops-dashboard", [{ kind: "readAsAnyParty" }]);
    const state = running.network?.engine.state;
    const partyOf = (alias: keyof typeof PARTIES): string => {
      const party = state?.units[PARTIES[alias]]?.parties[alias];
      if (party === undefined) throw new Error(`the seed did not record ${alias}`);
      return party;
    };
    const parties = { alice: partyOf("alice"), bob: partyOf("bob"), carol: partyOf("carol") };
    await nodes.ledger("bank-b", admin).revokeRights("bob-app", [{ kind: "readAs", party: parties.bob }]);
    await api.call("POST", "/api/deploy/parties", { alias: "dave", on: "bank-b" });
    if (project.extraDar !== null) await api.call("POST", "/api/deploy/dars", { on: "bank-a,bank-b", path: project.extraDar.path });

    activity.useParties(parties, { ...PARTIES });
    activity.expiredOffer();
    activity.openOffer();
    activity.story();
    world.log("splice", "INFO", "validator app bank-a: wallet automation: no transfer offers to accept", "o.l.splice.wallet.automation.WalletAutomation");

    // The ledger collectors read every unit's history before anything is parked: a parked unit's
    // node cannot be read, and the index keeps what was read before. After a change, they settle
    // before the demo says it is ready.
    const caughtUp = async (): Promise<void> => {
      for (let i = 0; i < 300; i++) {
        const up = await world.up();
        const collectors = await api.call<CollectorRow[]>("GET", "/api/ledger/collectors");
        const behind = up.filter((unit) => {
          const row = collectors.find((candidate) => candidate.unit === unit && !candidate.departed);
          return row === undefined || row.state !== "live" || (row.lastOffset ?? 0) < nodes.ledgerEndOf(unit);
        });
        // A unit that stopped answering is no longer followed live.
        const stale = collectors.filter((row) => !row.departed && row.state === "live" && !up.includes(row.unit));
        if (behind.length === 0 && stale.length === 0) return;
        await sleep(50);
      }
      log("demo: the ledger collectors did not catch up within 15 seconds");
    };
    await caughtUp();

    if (scenario === "busy") {
      log(`demo: parking ${PARKED}, then planning to add ${WAITING} and leaving that plan to wait`);
      await api.approveAll(await api.call<Plan>("POST", `/api/network/units/${PARKED}/park`));
      const waiting = await api.settled((await api.call<Plan>("POST", "/api/network/validators", { ids: WAITING })).id);
      if (waiting.state !== "awaiting-approval") throw new Error(`the plan that adds ${WAITING} is ${waiting.state}, not waiting for approval`);
      await caughtUp();
      // The parked unit's collector pauses once a network snapshot shows the park. Until then it
      // finds the node gone and says offline, which a busy machine shows for a moment longer.
      for (let i = 0; i < 300; i++) {
        const row = (await api.call<CollectorRow[]>("GET", "/api/ledger/collectors")).find((candidate) => candidate.unit === PARKED && !candidate.departed);
        if (row?.state === "paused") break;
        await sleep(50);
      }
    }
    await world.syncTopology();

    // A little more activity now and then, between the parties whose validators answer.
    const trickleMs = options.trickleMs === undefined ? 20_000 : options.trickleMs;
    if (trickleMs !== null) {
      timers.push(
        setInterval(() => {
          void world.up().then((up) => {
            try {
              activity.trickle(up);
            } catch (error) {
              log(`demo: activity: ${error instanceof Error ? error.message : String(error)}`);
            }
          });
        }, trickleMs),
      );
      timers.push(
        setInterval(() => {
          world.log("splice", "DEBUG", `scan ${SV}: aggregated round totals, open mining round advanced`, "o.l.splice.scan.automation.ScanAggregationTrigger");
          world.log("postgres", "INFO", "checkpoint complete: wrote 412 buffers (2.5%); 0 WAL file(s) added, 0 removed, 1 recycled");
        }, trickleMs * 3),
      );
    }

    const network = await api.call<NetworkSnapshot>("GET", "/api/network");
    return {
      url: info.url,
      token: info.token,
      sessionUrl: sessionUrl(info.port, info.token),
      dir: project.dir,
      network: network.name,
      scenario,
      webDist,
      daemon: running,
      world,
      project,
      transactions: () => activity.transactions,
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

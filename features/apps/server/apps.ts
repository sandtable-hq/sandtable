// The apps service: the review and the approval of the example, and one gateway per app that follows
// the network. A gateway listens once the lock gives its app a port and every unit the app reaches
// exists, and closes when that stops being true or the app leaves the spec. It refuses everything
// until the example is approved as it is now.

import { join } from "node:path";
import { appsOf, canonicalJson, ENDPOINT_NAMES, type AppSpec, type Lock, type NetworkSnapshot, type NetworkSpec, type ServerContext } from "@sandtable/model";
import { appUrl } from "../shared/gateway.ts";
import { APPS_TOPICS } from "../shared/routes.ts";
import type { AppInfo, AppList, ApprovalInfo, ApprovalState, ApproveAnswer, Review } from "../shared/types.ts";
import { appJsonOf } from "./app-json.ts";
import { CallLog } from "./calls.ts";
import { HashCache } from "./files.ts";
import { createGateway, type Gateway, type GatewaySource } from "./gateway.ts";
import { changedEntries, readExample, uiKey, type Example } from "./review.ts";
import { TrustStore } from "./trust.ts";

export interface AppsOptions {
  now?: () => Date;
  // How long a read of the example's files is reused before the gateway reads them again.
  recheckMs?: number;
  // How often gateways are looked at besides each new network snapshot, so one that could not
  // listen tries again.
  reconcileMs?: number;
  // The gateway for an app's port. Tests give their own.
  gateway?: (port: number, source: GatewaySource) => Gateway;
}

// Why a request to an approve route is refused.
export class ApproveError extends Error {
  readonly kind: "problems" | "changed" | "unreadable";
  readonly details: unknown;
  constructor(kind: "problems" | "changed" | "unreadable", message: string, details?: unknown) {
    super(message);
    this.name = "ApproveError";
    this.kind = kind;
    this.details = details;
  }
}

interface Read {
  spec: NetworkSpec;
  example: Example;
}

interface Served {
  port: number;
  gateway: Gateway | null;
  // Why it cannot listen, while it cannot.
  failure: string | null;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class AppsService {
  readonly #ctx: ServerContext;
  readonly #options: AppsOptions;
  readonly #cache = new HashCache();
  readonly #trust: TrustStore;
  #read: { at: number; value: Promise<Read> } | null = null;
  #spec: NetworkSpec | null = null;
  #lock: Lock | null = null;
  #snapshot: NetworkSnapshot | null = null;
  readonly #served = new Map<string, Served>();
  readonly #tokens = new Map<string, string>();
  readonly calls: CallLog;
  #reconciling: Promise<void> = Promise.resolve();
  #published: string | null = null;
  #closed = false;

  constructor(ctx: ServerContext, options: AppsOptions = {}) {
    this.#ctx = ctx;
    this.#options = options;
    this.#trust = new TrustStore(ctx.paths.stateDir);
    this.calls = new CallLog(ctx.events);
  }

  async load(): Promise<void> {
    await this.#trust.load();
    if (this.#trust.problem !== null) this.#ctx.log(`no app is served: ${this.#trust.problem}`);
  }

  // ---------------------------------------------------------------------------------------------
  // The example and its approval

  // The spec and what its files hold, read again when the last read is older than `maxAgeMs`.
  async current(maxAgeMs = 0): Promise<Read> {
    const now = Date.now();
    if (this.#read !== null && maxAgeMs > 0 && now - this.#read.at <= maxAgeMs) return this.#read.value;
    const value = (async (): Promise<Read> => {
      const spec = await this.#ctx.network.spec();
      this.#spec = spec;
      return { spec, example: await readExample(spec, this.#ctx.paths.specDir, this.#cache) };
    })();
    this.#read = { at: now, value };
    value.catch(() => {
      if (this.#read?.value === value) this.#read = null;
    });
    return value;
  }

  approvalOf(example: Example): ApprovalInfo {
    const problem = this.#trust.problem;
    const trust = this.#trust.trust;
    const base = { fingerprint: example.fingerprint, approvedAt: trust?.approvedAt ?? null, approvedFingerprint: trust?.fingerprint ?? null };
    if (problem !== null) return { ...base, state: "unknown", changed: [], problem };
    if (trust === null) return { ...base, state: "not-approved", changed: [], problem: null };
    if (example.fingerprint !== null && example.fingerprint === trust.fingerprint) return { ...base, state: "approved", changed: [], problem: null };
    return { ...base, state: "changed", changed: changedEntries(trust.entries, example.entries), problem: null };
  }

  async review(): Promise<Review> {
    const { example } = await this.current();
    return { ...example.review, approval: this.approvalOf(example) };
  }

  // Records the approval of exactly this fingerprint, which must be what the example holds now.
  async approve(fingerprint: string): Promise<ApproveAnswer> {
    const { example } = await this.current();
    if (this.#trust.problem !== null) throw new ApproveError("unreadable", `${this.#trust.problem}. Until then nothing is approved`);
    if (example.fingerprint === null)
      throw new ApproveError("problems", "The example cannot be approved while files it names cannot be read", example.review.problems);
    if (example.fingerprint !== fingerprint)
      throw new ApproveError(
        "changed",
        `The example changed after this review: its fingerprint is now ${example.fingerprint}, not ${fingerprint}. Review it again`,
      );
    await this.#trust.approve(fingerprint, example.entries, (this.#options.now ?? (() => new Date()))());
    this.#ctx.log(`the example was approved, fingerprint ${fingerprint}`);
    await this.reconcile();
    return { approval: this.approvalOf(example) };
  }

  // ---------------------------------------------------------------------------------------------
  // Apps and their gateways

  async list(): Promise<AppList> {
    const { spec, example } = await this.current();
    const approval = this.approvalOf(example);
    return {
      network: spec.name,
      apps: appsOf(spec).map((app) => this.#info(app, approval.state === "approved")),
      approval,
      guide: spec.guide ?? null,
    };
  }

  // What the guide needs: each app's address by id, and whether the example is approved. The files
  // are read again when the last read is older than a few seconds.
  async facts(): Promise<{ apps: Record<string, string | null>; approval: ApprovalState }> {
    const { spec, example } = await this.current(this.#options.recheckMs ?? 2_000);
    const apps: Record<string, string | null> = {};
    for (const app of appsOf(spec)) {
      const port = this.#lock?.apps?.[app.id]?.port;
      apps[app.id] = port === undefined ? null : appUrl(port);
    }
    return { apps, approval: this.approvalOf(example).state };
  }

  #info(app: AppSpec, approved: boolean): AppInfo {
    const port = this.#lock?.apps?.[app.id]?.port ?? null;
    const served = this.#served.get(app.id);
    const base = {
      id: app.id,
      title: app.title ?? app.id,
      url: port === null ? null : appUrl(port),
      port,
      uiDir: app.ui.dir,
      units: [...app.on],
      users: [...app.users],
    };
    if (port === null)
      return { ...base, status: "no-port", detail: "The lock gives it no port yet. A plan gives it one: bring the network up, or make a plan from the spec." };
    const missing = this.#missingUnits(app);
    if (missing.length > 0) return { ...base, status: "waiting", detail: `Waiting for ${missing.join(", ")} to be created. Bring the network up to serve it.` };
    if (served === undefined || served.gateway === null)
      return {
        ...base,
        status: "failed",
        detail: `Port ${port} cannot be used${served?.failure ? `: ${served.failure}` : ""}. Sandtable tries again every few seconds.`,
      };
    if (!approved) return { ...base, status: "not-approved", detail: "Its gateway answers, and refuses everything until you approve the example." };
    const down = app.on
      .map((id) => this.#snapshot?.units.find((unit) => unit.id === id))
      .filter((unit) => unit !== undefined && unit.status !== "running" && unit.status !== "degraded")
      .map((unit) => `${unit?.id} is ${unit?.status}`);
    return {
      ...base,
      status: "serving",
      detail:
        down.length > 0
          ? `${down.join(", ")}: its ledger calls there fail until it runs.`
          : `Serving ${app.ui.dir} and passing its ledger calls to ${app.on.join(", ")}.`,
    };
  }

  #missingUnits(app: AppSpec): string[] {
    return app.on.filter((id) => {
      const unit = this.#snapshot?.units.find((candidate) => candidate.id === id);
      return unit === undefined || unit.instanceId === null;
    });
  }

  // Follows the network: every new snapshot, and every `reconcileMs`, looks at the gateways again.
  // Returns once following has started; `stopped` settles once every gateway has closed.
  async start(signal: AbortSignal): Promise<{ stopped: Promise<void> }> {
    const unsubscribe = this.#ctx.network.subscribe((snapshot) => {
      this.#snapshot = snapshot;
      void this.reconcile();
    });
    const timer = setInterval(() => void this.reconcile(), this.#options.reconcileMs ?? 15_000);
    const stopped = new Promise<void>((resolve) => {
      const stop = (): void => {
        this.#closed = true;
        unsubscribe();
        clearInterval(timer);
        void this.#reconciling.then(async () => {
          await Promise.all([...this.#served.values()].map((served) => served.gateway?.close()));
          this.#served.clear();
          resolve();
        });
      };
      if (signal.aborted) stop();
      else signal.addEventListener("abort", stop, { once: true });
    });
    try {
      this.#snapshot = await this.#ctx.network.snapshot();
    } catch (error) {
      this.#ctx.log(`the network's status is not known yet: ${messageOf(error)}`);
    }
    await this.reconcile();
    return { stopped };
  }

  // Opens and closes gateways to match the spec, the lock, and the network. One at a time.
  reconcile(): Promise<void> {
    const next = this.#reconciling.then(() => this.#reconcileNow());
    this.#reconciling = next.catch((error: unknown) => this.#ctx.log(`apps: ${messageOf(error)}`));
    return this.#reconciling;
  }

  async #reconcileNow(): Promise<void> {
    if (this.#closed) return;
    let spec: NetworkSpec;
    try {
      spec = await this.#ctx.network.spec();
      this.#spec = spec;
    } catch (error) {
      // A spec that cannot be read says nothing about the apps: the gateways stay as they are.
      this.#ctx.log(`apps: the spec cannot be read, so the gateways stay as they are: ${messageOf(error)}`);
      return;
    }
    try {
      this.#lock = await this.#ctx.network.lock();
    } catch (error) {
      this.#ctx.log(`apps: the lock cannot be read, so the gateways stay as they are: ${messageOf(error)}`);
      return;
    }
    const apps = appsOf(spec);
    for (const [id, served] of [...this.#served]) {
      const app = apps.find((candidate) => candidate.id === id);
      if (app !== undefined && this.#lock?.apps?.[id]?.port === served.port && this.#missingUnits(app).length === 0) continue;
      this.#served.delete(id);
      if (served.gateway !== null) {
        await served.gateway.close();
        this.#ctx.log(`app ${id}: its gateway on port ${served.port} closed`);
      }
    }
    for (const app of apps) {
      const port = this.#lock?.apps?.[app.id]?.port;
      if (port === undefined || this.#missingUnits(app).length > 0) continue;
      const served = this.#served.get(app.id);
      if (served?.gateway != null) continue;
      if (this.#closed) return;
      const gateway = (this.#options.gateway ?? createGateway)(port, this.#sourceFor(app.id));
      try {
        await gateway.listen();
        this.#served.set(app.id, { port, gateway, failure: null });
        this.#ctx.log(`app ${app.id}: its gateway listens on ${appUrl(port)}`);
      } catch (error) {
        const failure = (error as NodeJS.ErrnoException).code === "EADDRINUSE" ? "another program listens on it" : messageOf(error);
        if (served?.failure !== failure) this.#ctx.log(`app ${app.id}: its gateway cannot listen on port ${port}: ${failure}`);
        this.#served.set(app.id, { port, gateway: null, failure });
      }
    }
    await this.#publish();
  }

  async #publish(): Promise<void> {
    let list: AppList;
    try {
      list = await this.list();
    } catch (error) {
      this.#ctx.log(`apps: the list is not published: ${messageOf(error)}`);
      return;
    }
    const text = canonicalJson(list);
    if (text === this.#published) return;
    this.#published = text;
    this.#ctx.events.publish(APPS_TOPICS.apps, list);
  }

  // What one app's gateway reads, always from the spec, the network, and the approval as they are.
  #sourceFor(id: string): GatewaySource {
    const appNow = (): AppSpec | null => appsOf(this.#spec ?? { apps: [] }).find((app) => app.id === id) ?? null;
    return {
      app: appNow,
      uiRoot: () => {
        const app = appNow();
        return app === null ? null : join(this.#ctx.paths.specDir, app.ui.dir);
      },
      approved: async () => {
        try {
          const { example } = await this.current(this.#options.recheckMs ?? 1_000);
          return this.approvalOf(example).state === "approved";
        } catch (error) {
          this.#ctx.log(`app ${id}: whether the example is approved is not known, so nothing is served: ${messageOf(error)}`);
          return false;
        }
      },
      approvedFile: (path) => {
        const app = appNow();
        return app === null ? undefined : this.#trust.trust?.entries[uiKey(app.ui.dir, path)];
      },
      ledger: (unit) => {
        const known = this.#snapshot?.units.find((candidate) => candidate.id === unit);
        if (known === undefined || known.instanceId === null) return { problem: `${unit} has not been created yet. Bring the network up` };
        if (known.intent === "stopped") return { problem: `${unit} is parked. Bring it back from Sandtable's Network screen` };
        const json = known.endpoints.find((endpoint) => endpoint.name === ENDPOINT_NAMES.jsonApi);
        if (json === undefined) return { problem: `${unit} publishes no JSON Ledger API` };
        return { base: json.address };
      },
      token: async (unit, user) => {
        const key = `${unit}\n${user}`;
        const known = this.#tokens.get(key);
        if (known !== undefined) return known;
        const minted = (await this.#ctx.network.token({ unit, user })).token;
        this.#tokens.set(key, minted);
        return minted;
      },
      appJson: async () => {
        const app = appNow();
        if (app === null || this.#spec === null) throw new Error("the spec no longer has this app");
        return appJsonOf(this.#spec, app, await this.#ctx.network.env());
      },
      recordCall: (call) => void this.calls.record(id, call),
      log: (message) => this.#ctx.log(`app ${id}: ${message}`),
    };
  }
}

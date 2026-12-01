import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { RouteError, routeAccess, type NetworkService, type RegisteredRoute, type ServerContext } from "@sandtable/model";
import { readRecent, recordRecent } from "@sandtable/home";
import { appRoutes } from "../shared/routes.ts";
import type { ExampleList, PreparedExample } from "../shared/types.ts";
import { createAppsModule } from "./module.ts";

const run = promisify(execFile);
const REPO = join(import.meta.dirname, "..", "..", "..");
const HELLO = join(REPO, "examples", "hello");
const cleanups: (() => Promise<void>)[] = [];
after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function git(cwd: string, ...args: string[]): Promise<void> {
  await run("git", ["-c", "user.name=Sandtable test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  });
}

// examples/hello as a git repository of its own, in a temporary folder.
async function helloRepo(): Promise<string> {
  const dir = join(await tempDir("st-hello-repo-"), "hello");
  await cp(HELLO, dir, { recursive: true, filter: (source) => !source.includes(`${join("hello", ".sandtable")}`) });
  await git(dir, "init", "-q", "-b", "main");
  await git(dir, "add", "-A");
  await git(dir, "commit", "-q", "-m", "The hello example");
  return dir;
}

interface World {
  module: ReturnType<typeof createAppsModule>;
  ctx: ServerContext;
  home: string;
  current: string;
  changes: number;
}

// The apps module for a daemon that serves `current`, with a home of its own. The network service
// records whether anything tried to change the network: preparing never does.
async function world(): Promise<World> {
  const home = await tempDir("st-home-");
  const current = await tempDir("st-current-");
  await cp(HELLO, current, { recursive: true });
  const w: World = { module: createAppsModule({ home }), ctx: undefined as unknown as ServerContext, home, current, changes: 0 };
  const refuse = (): never => {
    throw new Error("not used");
  };
  const network: NetworkService = {
    snapshot: refuse,
    subscribe: () => () => undefined,
    spec: refuse,
    state: refuse,
    lock: async () => null,
    env: refuse,
    token: refuse,
    change: async () => {
      w.changes++;
      return refuse();
    },
  };
  w.ctx = {
    paths: { specDir: current, stateDir: join(current, ".sandtable", "hello") },
    network,
    nodes: undefined as never,
    collectors: undefined as never,
    events: { publish: () => undefined },
    log: () => undefined,
  };
  await w.module.init?.(w.ctx);
  return w;
}

function routeOf(module: { routes: RegisteredRoute[] }, method: string, path: string): RegisteredRoute {
  const found = module.routes.find((item) => item.method === method && item.path === path);
  assert.ok(found, `${method} ${path}`);
  return found;
}

async function prepare(w: World, body: unknown): Promise<PreparedExample> {
  const route = routeOf(w.module, "POST", "/api/apps/examples/prepare");
  const parsed = route.body?.parse(body) ?? body;
  return (await route.handle({ params: {}, body: parsed, query: {}, signal: new AbortController().signal }, w.ctx)) as PreparedExample;
}

async function list(w: World): Promise<ExampleList> {
  return (await routeOf(w.module, "GET", "/api/apps/examples").handle(
    { params: {}, body: undefined, query: {}, signal: new AbortController().signal },
    w.ctx,
  )) as ExampleList;
}

test("the examples routes are the person's own: no agent lists their examples or clones into their home", () => {
  assert.equal(routeAccess(appRoutes.examples), "session");
  assert.equal(routeAccess(appRoutes.prepare), "session");
  const module = createAppsModule();
  assert.equal(routeAccess(routeOf(module, "GET", "/api/apps/examples")), "session");
  assert.equal(routeAccess(routeOf(module, "POST", "/api/apps/examples/prepare")), "session");
});

test("preparing a git URL clones it into the home and answers its review, without starting anything", async () => {
  const w = await world();
  const repo = await helloRepo();
  const url = pathToFileURL(repo).href;
  const prepared = await prepare(w, { source: url });
  const folder = join(w.home, "examples", "hello");
  assert.equal(prepared.folder, folder);
  assert.equal(prepared.how, "cloned");
  assert.equal(prepared.command, `sandtable open ${folder}`);
  assert.equal(prepared.current, false);
  assert.match(prepared.steps[0] ?? "", /^Cloning file:\/\/.* into .* with your git: git clone --depth 1 --no-recurse-submodules -- /);
  assert.deepEqual(prepared.problems, []);
  assert.equal(prepared.review?.network, "hello");
  assert.equal(prepared.review?.dars[0]?.path, "./daml/sandtable-hello-0.1.0.dar");
  assert.equal(prepared.review?.apps[0]?.title, "Hello, Canton");
  assert.equal(prepared.review?.approval.state, "not-approved");
  assert.match(prepared.review?.approval.fingerprint ?? "", /^[0-9a-f]{64}$/);
  assert.equal(w.changes, 0, "nothing was asked of the network");
  assert.equal((await readRecent(w.home))[0]?.event, "prepared");

  // The same URL again: the clone is used as it is.
  assert.equal((await prepare(w, { source: url })).how, "reused");
  // The list marks the current example and gives each one's command.
  await recordRecent(w.home, { folder: w.current, source: w.current, network: "hello", event: "opened" });
  const listed = await list(w);
  assert.equal(listed.home, w.home);
  assert.deepEqual(
    listed.examples.map((example) => [example.folder, example.current, example.exists, example.event]),
    [
      [w.current, true, true, "opened"],
      [folder, false, true, "prepared"],
    ],
  );
  assert.equal(listed.examples[1]?.source, url);
  assert.equal(listed.examples[1]?.command, `sandtable open ${folder}`);
});

test("a folder is reviewed where it is; a source that is neither folder nor URL Sandtable takes is refused", async () => {
  const w = await world();
  const inPlace = await prepare(w, { source: w.current, update: true });
  assert.equal(inPlace.how, "in-place");
  assert.equal(inPlace.current, true);
  assert.equal(inPlace.review?.network, "hello");
  await assert.rejects(
    prepare(w, { source: "http://example.com/acme/hello" }),
    (error: unknown) => error instanceof RouteError && error.code === "invalid-request",
  );
  assert.throws(() => routeOf(w.module, "POST", "/api/apps/examples/prepare").body?.parse({ source: " " }), /give a folder, a git URL, or a spec URL/);
  const missing = await prepare(w, { source: join(w.home, "nowhere") });
  assert.equal(missing.folder, null);
  assert.match(missing.problems[0]?.message ?? "", /does not exist/);
});

test("hello, the example that ships with Sandtable, is copied into the home and reviewed there, and found again as it is", async () => {
  const w = await world();
  const prepared = await prepare(w, { source: "hello" });
  const copy = join(w.home, "examples", "hello");
  assert.equal(prepared.how, "copied");
  assert.equal(prepared.folder, copy);
  assert.equal(prepared.current, false);
  assert.equal(prepared.review?.network, "hello");
  assert.deepEqual(prepared.problems, []);
  assert.equal(await readFile(join(copy, "sandtable.json"), "utf8"), await readFile(join(HELLO, "sandtable.json"), "utf8"));
  assert.equal((await prepare(w, { source: "hello", update: true })).how, "reused");
  assert.equal(w.changes, 0);
});

test("a spec URL is downloaded with the files it names; one that does not match its sha256 is a problem, said with both checksums", async () => {
  const w = await world();
  const dar = await readFile(join(HELLO, "daml", "sandtable-hello-0.1.0.dar"));
  const sha = createHash("sha256").update(dar).digest("hex");
  const spec = JSON.parse(await readFile(join(HELLO, "sandtable.json"), "utf8")) as Record<string, unknown> & { seed: { dars: unknown[] }; apps: unknown[] };
  let served = dar;
  const server = createServer((request, response) => {
    if (request.url === "/hello/sandtable.json") response.end(JSON.stringify(specOf()));
    else if (request.url === "/app.dar") response.end(served);
    else response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise((resolve) => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const specOf = () => ({
    ...spec,
    seed: { ...spec.seed, dars: [{ url: `${base}/app.dar`, sha256: sha, on: ["bank-a", "bank-b"] }] },
    apps: [],
    guide: undefined,
  });

  const prepared = await prepare(w, { source: `${base}/hello/sandtable.json` });
  assert.equal(prepared.how, "downloaded");
  assert.deepEqual(prepared.problems, []);
  assert.equal(prepared.review?.dars[0]?.url, `${base}/app.dar`);
  assert.equal(prepared.review?.dars[0]?.sha256, sha);
  assert.ok(prepared.steps.includes(`Downloading ${base}/app.dar`));
  assert.ok(prepared.steps.includes(`Checked the DAR against its sha256 ${sha}`));

  // Another folder with the same spec, a server that now serves other bytes, and an empty cache.
  served = Buffer.from("other bytes");
  await rm(join(w.home, "cache"), { recursive: true, force: true });
  const into = await tempDir("st-into-");
  await mkdir(join(into, "copy"));
  await writeFile(join(into, "copy", "sandtable.json"), JSON.stringify(specOf()));
  const wrong = await prepare(w, { source: join(into, "copy") });
  const actual = createHash("sha256").update(served).digest("hex");
  assert.deepEqual(
    wrong.problems.map((problem) => `${problem.path}: ${problem.message}`),
    [`seed.dars.0.sha256: ${base}/app.dar has sha256 ${actual}, but the spec says ${sha}. Nothing of it was kept`],
  );
  assert.ok(wrong.review !== null && wrong.review.problems.length > 0, "the review says it is not there");
});

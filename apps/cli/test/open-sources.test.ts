// `sandtable open` from a git URL or a spec URL, the recent list, and `sandtable check` of files named
// by URL: against git repositories made in temporary folders and an HTTP server on 127.0.0.1, with the
// in-process daemon on the services' fakes. No Docker, and no network is brought up for real.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { readRecent } from "@sandtable/home";
import { EXIT, runCli } from "../src/index.ts";
import { harness, type Harness } from "../../../packages/services/test/fakes.ts";
import { open } from "./opening.ts";

const run = promisify(execFile);
const HELLO = join(import.meta.dirname, "..", "..", "..", "examples", "hello");
const DAR = "daml/sandtable-hello-0.1.0.dar";
const cleanups: (() => Promise<void>)[] = [];
after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function fakes(): Promise<Harness> {
  const h = await harness();
  cleanups.push(() => h.cleanup());
  return h;
}

async function git(cwd: string, ...args: string[]): Promise<void> {
  await run("git", ["-c", "user.name=Sandtable test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  });
}

// examples/hello as a git repository of its own.
async function helloRepo(): Promise<string> {
  const dir = join(await tempDir("st-hello-repo-"), "hello");
  await cp(HELLO, dir, { recursive: true });
  await git(dir, "init", "-q", "-b", "main");
  await git(dir, "add", "-A");
  await git(dir, "commit", "-q", "-m", "The hello example");
  return dir;
}

interface Server {
  base: string;
  hits: string[];
}

async function serve(files: () => Record<string, Uint8Array | string>): Promise<Server> {
  const hits: string[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? "/";
    hits.push(path);
    const found = files()[path];
    if (found === undefined) response.writeHead(404).end();
    else response.end(typeof found === "string" ? found : Buffer.from(found));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, hits };
}

const sha = (bytes: Uint8Array | string): string => createHash("sha256").update(bytes).digest("hex");

test("end to end: examples/hello as a local git repository, opened by its file URL --into a folder, as far as the review", { timeout: 120_000 }, async () => {
  const h = await fakes();
  const repo = await helloRepo();
  const url = pathToFileURL(repo).href;
  const home = await tempDir("st-home-");
  const into = join(await tempDir("st-into-"), "hello");
  const opened = await open(h, ["open", url, "--into", into], { home, ask: "n" });
  assert.equal(opened.code, EXIT.waiting, `${opened.out}\n${opened.err}`);
  // What it does with git is said before git runs.
  assert.match(opened.out, new RegExp(`^Cloning ${url} into ${into} with your git: git clone --depth 1 --no-recurse-submodules -- ${url} ${into}$`, "m"));
  assert.ok(opened.out.indexOf("Cloning") < opened.out.indexOf("Starting Sandtable for network hello"));
  assert.equal(await readFile(join(into, "sandtable.json"), "utf8"), await readFile(join(HELLO, "sandtable.json"), "utf8"));
  // The review, from the clone.
  assert.match(opened.out, /Example: network hello/);
  assert.match(
    opened.out,
    new RegExp(`DARs\\n {2}\\./${DAR} {2}sandtable-hello 0\\.1\\.0, [\\d.]+ KiB, to bank-a, bank-b\\n {4}sha256 ${sha(await readFile(join(HELLO, DAR)))}`),
  );
  assert.match(opened.out, /Apps\n {2}hello \(Hello, Canton\) {2}UI ui: 6 files/);
  assert.match(opened.out, /Guide: GUIDE\.md/);
  assert.deepEqual(opened.asked, ["Approve this example? [y/N] "]);
  assert.match(opened.out, /Nothing was approved\./);
  assert.equal(opened.started, 1);
  assert.equal(opened.stopped, 1, "nothing of the example keeps running");
  assert.equal(h.world.restarts, 0, "no plan ran");
  // It is in the recent list, with where it came from.
  const recent = await readRecent(home);
  assert.deepEqual(
    recent.map((example) => [example.folder, example.source, example.network, example.event]),
    [[into, url, "hello", "opened"]],
  );

  // sandtable examples lists it, and open without an argument offers it.
  const listed: string[] = [];
  const io = {
    cwd: "/",
    out: (text: string) => listed.push(text),
    err: (text: string) => listed.push(text),
    fetch,
    features: [],
    sleep: async () => undefined,
    home,
  };
  assert.equal(await runCli(["examples"], io), EXIT.ok);
  assert.match(
    listed.join("\n"),
    new RegExp(`Your recent examples, newest first:\\n {3}1\\. hello {2}opened just now\\n {6}sandtable open ${into}\\n {6}from ${url}`),
  );
  listed.length = 0;
  assert.equal(await runCli(["examples", "--json"], io), EXIT.ok);
  assert.equal((JSON.parse(listed.join("\n")) as { examples: { folder: string; exists: boolean }[] }).examples[0]?.exists, true);

  const picked = await open(h, ["open"], { home, ask: ["7", "1", "n"] });
  assert.equal(picked.code, EXIT.waiting, picked.err);
  assert.match(picked.out, /7 is not a number from 1 to 1\./);
  assert.match(picked.out, /Starting Sandtable for network hello in /);
  const unasked = await open(h, ["open"], { home });
  assert.equal(unasked.code, EXIT.usage);
  assert.match(unasked.err, /"open" needs a folder, a git URL, or a spec URL: .* Run one of the commands above/);
  assert.equal((await open(h, ["open"], { home, ask: "" })).code, EXIT.ok);

  // The same URL into the same folder: the clone is used as it is.
  const again = await open(h, ["open", url, "--into", into], { home, ask: "n" });
  assert.match(again.out, /Using the clone of .* as it is\. Give --update to pull what is new\./);
});

test(
  "open: a spec URL with its DAR named by URL is downloaded and checked; a DAR that does not match stops before anything starts",
  { timeout: 120_000 },
  async () => {
    const h = await fakes();
    const home = await tempDir("st-home-");
    const darBytes = await readFile(join(HELLO, DAR));
    const spec = JSON.parse(await readFile(join(HELLO, "sandtable.json"), "utf8")) as Record<string, unknown> & { seed: Record<string, unknown> };
    let dar: Uint8Array = darBytes;
    const server = await serve(() => ({
      "/hello/sandtable.json": JSON.stringify({
        ...spec,
        seed: { ...spec.seed, dars: [{ url: `${server.base}/hello.dar`, sha256: sha(darBytes), on: ["bank-a"] }] },
        apps: [],
        guide: undefined,
      }),
      "/hello.dar": dar,
    }));
    const specUrl = `${server.base}/hello/sandtable.json`;
    const opened = await open(h, ["open", specUrl], { home, ask: "n" });
    assert.equal(opened.code, EXIT.waiting, `${opened.out}\n${opened.err}`);
    const folder = join(home, "examples", "hello");
    assert.match(
      opened.out,
      new RegExp(`Downloading the spec ${specUrl} into ${folder}\\nDownloading ${server.base}/hello.dar\\nChecked the DAR against its sha256 ${sha(darBytes)}`),
    );
    assert.match(
      opened.out,
      new RegExp(`DARs\\n {2}${server.base}/hello\\.dar {2}sandtable-hello 0\\.1\\.0, [\\d.]+ KiB, to bank-a\\n {4}sha256 ${sha(darBytes)}, as the spec says`),
    );

    // Downloaded again into a new folder from a server that serves other bytes now, past the cache.
    dar = new TextEncoder().encode("not the DAR");
    await rm(join(home, "cache"), { recursive: true, force: true });
    const wrong = await open(h, ["open", specUrl, "--into", join(await tempDir("st-into-"), "copy")], { home, ask: "n" });
    assert.equal(wrong.code, 1);
    assert.equal(wrong.started, 0);
    assert.match(
      wrong.err,
      new RegExp(
        `sandtable.json seed.dars.0.sha256: ${server.base}/hello.dar has sha256 ${sha(dar)}, but the spec says ${sha(darBytes)}\\. Nothing of it was kept\\nNothing was started\\.`,
      ),
    );
  },
);

test("open: without a Sandtable home, a URL is refused and a folder still opens; a bad source is a usage error", { timeout: 120_000 }, async () => {
  const h = await fakes();
  const refused = await open(h, ["open", "https://github.com/acme/hello"]);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /this CLI has no Sandtable home to fetch an example into/);
  const usage = await open(h, ["open", "http://example.com/acme/hello"], { home: await tempDir("st-home-") });
  assert.equal(usage.code, EXIT.usage);
  assert.match(usage.err, /uses http on another machine/);
  const flags = await open(h, ["open", h.dir, "--update"], { home: await tempDir("st-home-") });
  assert.equal(flags.code, EXIT.usage);
  assert.match(flags.err, /--into and --update are for a git URL or a spec URL/);
});

test("check: files named by URL are downloaded and checked against their sha256, and a DAR by path is checked against the sha256 it gives", async () => {
  const home = await tempDir("st-home-");
  const folder = await tempDir("st-example-");
  await cp(HELLO, folder, { recursive: true });
  const darBytes = await readFile(join(folder, DAR));
  const guide = "# Hello\n";
  const server = await serve(() => ({ "/hello.dar": darBytes, "/GUIDE.md": guide }));
  const spec = JSON.parse(await readFile(join(folder, "sandtable.json"), "utf8")) as Record<string, unknown> & { seed: Record<string, unknown> };
  const write = (overrides: Record<string, unknown>): Promise<void> => writeFile(join(folder, "sandtable.json"), JSON.stringify({ ...spec, ...overrides }));
  const check = async (): Promise<{ code: number; out: string; err: string }> => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCli(["check", folder], {
      cwd: "/",
      out: (text) => out.push(text),
      err: (text) => err.push(text),
      fetch,
      features: [],
      sleep: async () => undefined,
      home,
    });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  await write({
    seed: { ...spec.seed, dars: [{ url: `${server.base}/hello.dar`, sha256: sha(darBytes), on: ["bank-a"] }] },
    guide: { url: `${server.base}/GUIDE.md`, sha256: sha(guide) },
  });
  const passed = await check();
  assert.equal(passed.code, EXIT.ok, passed.err);
  assert.match(passed.out, /Downloading .*\/hello\.dar/);
  assert.match(passed.out, new RegExp(`is ready to open: 3 units, 1 DAR, 1 app, guide ${server.base}/GUIDE.md\\. Every file it names is there\\.`));
  assert.ok(server.hits.includes("/GUIDE.md"));

  await write({ seed: { ...spec.seed, dars: [{ path: `./${DAR}`, sha256: "f".repeat(64), on: ["bank-a"] }] } });
  const mismatch = await check();
  assert.equal(mismatch.code, 1);
  assert.match(mismatch.err, new RegExp(`sandtable.json seed.dars.0.sha256: ./${DAR} has sha256 ${sha(darBytes)}, but the spec says f{64}`));

  // Bytes the cache holds already are taken from it, whatever the URL.
  await write({ seed: { ...spec.seed, dars: [{ url: `${server.base}/missing.dar`, sha256: sha(darBytes), on: ["bank-a"] }] } });
  assert.equal((await check()).code, EXIT.ok);
  await write({ seed: { ...spec.seed, dars: [{ url: `${server.base}/missing.dar`, sha256: "e".repeat(64), on: ["bank-a"] }] } });
  const unreachable = await check();
  assert.equal(unreachable.code, 1);
  assert.match(unreachable.err, /sandtable.json seed.dars.0.url: http:\/\/127\.0\.0\.1:\d+\/missing\.dar answered HTTP 404/);
});

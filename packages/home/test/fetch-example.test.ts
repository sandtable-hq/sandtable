import assert from "node:assert/strict";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { HomeError, fetchExample, readMarker, systemGit, type FetchExampleOptions } from "../src/index.ts";
import { Temp, git, makeRepo, serve, writeFiles } from "./helpers.ts";

const temp = new Temp();
after(() => temp.cleanup());

const SPEC = JSON.stringify({ apiVersion: "sandtable/v1", name: "hello", stack: "splice-0.10.3", units: [{ id: "global", kind: "sv" }] });

async function options(overrides: Partial<FetchExampleOptions> = {}): Promise<FetchExampleOptions & { said: string[] }> {
  const said: string[] = [];
  return { cwd: await temp.dir(), home: await temp.dir("st-home-"), say: (line) => said.push(line), said, ...overrides };
}

test("a git URL is cloned into the home with depth 1, said first, and found again by its source", async () => {
  const repo = await makeRepo(temp, { "sandtable.json": SPEC, "GUIDE.md": "# Hello\n" });
  await repo.commit({ "GUIDE.md": "# Hello, again\n" }, "Second");
  const opts = await options();
  const cloned = await fetchExample(repo.url, opts);
  const folder = join(opts.home, "examples", "example");
  assert.equal(cloned.how, "cloned");
  assert.equal(cloned.folder, folder);
  assert.equal(cloned.spec, join(folder, "sandtable.json"));
  assert.match(
    opts.said[0] ?? "",
    new RegExp(`^Cloning ${repo.url} into ${folder} with your git: git clone --depth 1 --no-recurse-submodules -- ${repo.url} ${folder}$`),
  );
  assert.equal(await readFile(join(folder, "GUIDE.md"), "utf8"), "# Hello, again\n");
  assert.equal(await git(folder, "rev-list", "--count", "HEAD"), "1", "a shallow clone");
  // The marker sits in the git-ignored .sandtable folder: the clone's status stays clean.
  assert.equal((await readMarker(folder))?.url, repo.url);
  assert.equal(await git(folder, "status", "--porcelain"), "");

  const again = await fetchExample(repo.url, opts);
  assert.equal(again.how, "reused");
  assert.equal(again.folder, folder);
  assert.match(opts.said.at(-1) ?? "", /Using the clone of .* as it is. Give --update to pull what is new/);
});

test("--update pulls new commits fast-forward only, and a changed example is the review's to notice", async () => {
  const repo = await makeRepo(temp, { "sandtable.json": SPEC, "ui/index.html": "one" });
  const opts = await options();
  const { folder } = await fetchExample(repo.url, opts);
  const head = await repo.commit({ "ui/index.html": "two" }, "Change the UI");
  const unchanged = await fetchExample(repo.url, opts);
  assert.equal(unchanged.how, "reused");
  assert.equal(await readFile(join(folder, "ui", "index.html"), "utf8"), "one");

  const updated = await fetchExample(repo.url, { ...opts, update: true });
  assert.equal(updated.how, "updated");
  assert.equal(await readFile(join(folder, "ui", "index.html"), "utf8"), "two");
  assert.equal(await git(folder, "rev-parse", "HEAD"), head);
  assert.match(opts.said.join("\n"), /Updating the clone of .* fast-forward only: git pull --ff-only\nUpdated from [0-9a-f]{12} to [0-9a-f]{12}\./);

  const nothing = await fetchExample(repo.url, { ...opts, update: true });
  assert.equal(nothing.how, "reused");
  assert.match(opts.said.at(-1) ?? "", /Nothing to update: branch main has nothing new/);

  // History rewritten upstream: the pull refuses, and the clone stays as it was.
  await git(repo.dir, "reset", "-q", "--hard", "HEAD~1");
  await repo.commit({ "ui/index.html": "rewritten" }, "Rewritten");
  await assert.rejects(fetchExample(repo.url, { ...opts, update: true }), /git could not update .* without rewriting it/);
  assert.equal(await readFile(join(folder, "ui", "index.html"), "utf8"), "two");
});

test("#ref picks a branch or a tag, each in a folder of its own; a tag does not update", async () => {
  const repo = await makeRepo(temp, { "sandtable.json": SPEC, VERSION: "1" });
  await git(repo.dir, "tag", "v1");
  await git(repo.dir, "checkout", "-q", "-b", "next");
  await repo.commit({ VERSION: "2" }, "Next");
  await git(repo.dir, "checkout", "-q", "main");
  const opts = await options();
  const tagged = await fetchExample(`${repo.url}#v1`, opts);
  assert.equal(tagged.folder, join(opts.home, "examples", "example-v1"));
  assert.equal(await readFile(join(tagged.folder, "VERSION"), "utf8"), "1");
  assert.match(opts.said[0] ?? "", /--branch v1 --/);
  const next = await fetchExample(`${repo.url}#next`, opts);
  assert.equal(next.folder, join(opts.home, "examples", "example-next"));
  assert.equal(await readFile(join(next.folder, "VERSION"), "utf8"), "2");
  const tagUpdate = await fetchExample(`${repo.url}#v1`, { ...opts, update: true });
  assert.equal(tagUpdate.how, "reused");
  assert.match(opts.said.at(-1) ?? "", /Nothing to update: it is at a tag, which does not move/);
  await assert.rejects(fetchExample(`${repo.url}#no-such-branch`, opts), /git could not clone .* at no-such-branch/);
});

test("a folder in the home that holds something else is left alone; --into takes a folder, and refuses one that holds something else", async () => {
  const repo = await makeRepo(temp, { "sandtable.json": SPEC });
  const opts = await options();
  await mkdir(join(opts.home, "examples", "example"), { recursive: true });
  await writeFile(join(opts.home, "examples", "example", "mine.txt"), "the person's own");
  const cloned = await fetchExample(repo.url, opts);
  assert.equal(cloned.folder, join(opts.home, "examples", "example-2"));
  assert.equal(await readFile(join(opts.home, "examples", "example", "mine.txt"), "utf8"), "the person's own");
  assert.equal((await fetchExample(repo.url, opts)).folder, cloned.folder, "found again past the taken name");

  const into = join(opts.cwd, "here");
  const placed = await fetchExample(repo.url, { ...opts, into: "here" });
  assert.equal(placed.folder, into);
  assert.equal((await fetchExample(repo.url, { ...opts, into })).how, "reused");
  await assert.rejects(fetchExample(repo.url, { ...opts, into: join(opts.home, "examples", "example") }), /already holds something that did not come from/);
  // An empty folder is taken.
  await mkdir(join(opts.cwd, "empty"));
  assert.equal((await fetchExample(repo.url, { ...opts, into: "empty" })).how, "cloned");
});

test("a repository without a spec at its root, and git that is not there, say what to do", async () => {
  const repo = await makeRepo(temp, { "README.md": "no spec" });
  const opts = await options();
  await assert.rejects(fetchExample(repo.url, opts), /The repository has no sandtable.json at its root/);
  const missingGit = async (): Promise<never> => {
    throw new HomeError("git is not installed, or not on your PATH");
  };
  await assert.rejects(fetchExample(`${repo.url}#main`, { ...opts, git: missingGit }), /git is not installed/);
  // The person's real git is what runs by default.
  assert.equal(typeof systemGit, "function");
});

test("a spec URL is downloaded into a folder of the home, found again, and downloaded again with --update", async () => {
  let spec = SPEC;
  const server = await serve({
    "/hello/sandtable.json": (_request, response) => response.writeHead(200).end(spec),
    "/broken/sandtable.json": "not json",
  });
  const opts = await options();
  try {
    const url = `${server.base}/hello/sandtable.json`;
    const downloaded = await fetchExample(url, opts);
    assert.equal(downloaded.how, "downloaded");
    assert.equal(downloaded.folder, join(opts.home, "examples", "hello"));
    assert.equal(await readFile(downloaded.spec, "utf8"), SPEC);
    assert.equal((await fetchExample(url, opts)).how, "reused");
    assert.equal((await fetchExample(url, { ...opts, update: true })).how, "reused");
    assert.match(opts.said.at(-1) ?? "", /The spec has not changed/);
    spec = SPEC.replace("hello", "hello-two");
    assert.equal((await fetchExample(url, { ...opts, update: true })).how, "updated");
    assert.equal(await readFile(downloaded.spec, "utf8"), spec);
    await assert.rejects(fetchExample(`${server.base}/broken/sandtable.json`, opts), /is not a spec: it is not a JSON object. Nothing was kept/);
    await assert.rejects(lstat(join(opts.home, "examples", "broken", "sandtable.json")));
  } finally {
    await server.close();
  }
  // A file URL of a spec, too.
  const dir = await temp.dir();
  await writeFiles(dir, { "vaults.json": SPEC });
  const local = await fetchExample(pathToFileURL(join(dir, "vaults.json")).href, opts);
  assert.equal(local.folder, join(opts.home, "examples", "vaults"));
});

test("a folder is used in place, and takes neither --into nor --update", async () => {
  const opts = await options();
  await writeFiles(opts.cwd, { "hello/sandtable.json": SPEC });
  const found = await fetchExample("hello", opts);
  assert.deepEqual([found.how, found.folder, found.spec], ["in-place", join(opts.cwd, "hello"), join(opts.cwd, "hello", "sandtable.json")]);
  const file = await fetchExample("hello/sandtable.json", opts);
  assert.equal(file.folder, join(opts.cwd, "hello"));
  await assert.rejects(fetchExample("hello", { ...opts, update: true }), (error: unknown) => error instanceof HomeError && error.kind === "usage");
  await assert.rejects(fetchExample("nowhere", opts), /does not exist/);
});

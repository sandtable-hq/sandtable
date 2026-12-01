import assert from "node:assert/strict";
import { test } from "node:test";
import { testdata } from "./fake-runner.ts";
import {
  compareVersions,
  jsonLines,
  mergeLogStreams,
  OutputError,
  parseContainerInspect,
  parseImageDigest,
  parseInfo,
  parseLabelList,
  parsePs,
  parseResourceList,
  parseStats,
  parseVersion,
  repositoryOf,
  splitLogLine,
  toMiB,
  parseDfAvailableMiB,
} from "./parse.ts";

test("memory sizes in binary and decimal units", () => {
  assert.equal(toMiB("0B"), 0);
  assert.equal(toMiB("512MiB"), 512);
  assert.equal(toMiB("1.5GiB"), 1536);
  assert.equal(toMiB("2GiB"), 2048);
  assert.equal(toMiB("1024KiB"), 1);
  assert.equal(toMiB("1TiB"), 1024 * 1024);
  assert.equal(toMiB("1048576B"), 1);
  assert.equal(toMiB("1MB"), 1_000_000 / 1024 ** 2);
  assert.equal(toMiB("980kB"), 980_000 / 1024 ** 2);
  assert.equal(toMiB("1GB"), 1e9 / 1024 ** 2);
  assert.equal(toMiB(" 3.191GiB "), 3.191 * 1024);
  for (const bad of ["", "--", "abc", "12", "1.5 parsecs", "-1MiB"]) assert.throws(() => toMiB(bad), OutputError, bad);
});

test("versions compare by number, not by text", () => {
  assert.deepEqual(parseVersion("5.3.1"), [5, 3, 1]);
  assert.deepEqual(parseVersion("v2.29.1-desktop.1"), [2, 29, 1]);
  assert.deepEqual(parseVersion("Docker Compose version v2.26.0"), [2, 26, 0]);
  assert.equal(parseVersion("unknown"), null);
  const compare = (a: string, b: string): number => compareVersions(parseVersion(a) ?? [], parseVersion(b) ?? []);
  assert.equal(compare("5.3.1", "2.26.0"), 1);
  assert.equal(compare("2.9.0", "2.26.0"), -1);
  assert.equal(compare("2.26", "2.26.0"), 0);
  assert.equal(compare("2.26.1", "2.26.0"), 1);
  assert.equal(compare("v2.29.1-desktop.1", "2.26.0"), 1);
});

test("the recorded Compose version parses", () => {
  assert.deepEqual(parseVersion(testdata("recorded/docker-compose-version-short.out")), [5, 3, 1]);
});

test("docker info with the daemon down exits 0 and reports ServerErrors", () => {
  const info = parseInfo(testdata("recorded/docker-info.daemon-down.out"));
  assert.equal(info.reachable, false);
  assert.equal(info.memTotalBytes, 0);
  assert.match(info.errors[0] ?? "", /500 Internal Server Error/);
});

test("docker info with the daemon running", () => {
  const info = parseInfo(testdata("docker-info.out"));
  assert.deepEqual(info, { reachable: true, serverVersion: "29.7.2", memTotalBytes: 8217796608, errors: [] });
});

test("docker ps lines", () => {
  const rows = parsePs(testdata("docker-ps.out"));
  assert.equal(rows.length, 5);
  assert.deepEqual(rows[1], { id: "4d58dfd5f84f", names: "4d58dfd5f84f_st-e12-canton", state: "exited" });
});

test("docker inspect lines: names lose Docker's slash, the service comes from its label", () => {
  const rows = parseContainerInspect(testdata("docker-inspect.out"));
  assert.equal(rows.length, 5);
  const [canton, old, splice] = rows;
  assert.deepEqual(canton?.run, {
    name: "st-e12-canton",
    service: "canton",
    id: "0d59351952674641a60675344030b74466fbdb7ec473371a9d9e709efeb2fe55",
    state: "running",
    exitCode: 0,
    startedAt: "2026-11-30T17:28:43.517482093Z",
    health: "healthy",
  });
  assert.equal(canton?.project, "st-e12");
  assert.equal(canton?.labels["sandtable.config"], "2da0a66d8775");
  // A container left under a temporary name by a Compose client killed mid-recreate (spike, F15).
  assert.equal(old?.run.name, "4d58dfd5f84f_st-e12-canton");
  assert.equal(old?.run.service, "canton");
  assert.equal(old?.run.exitCode, 143);
  assert.equal(old?.run.health, null);
  assert.equal(splice?.run.health, "starting");
});

test("docker inspect: a container without labels or with an unknown health status", () => {
  const line = JSON.stringify({
    id: "abc",
    name: "/x",
    state: "created",
    exitCode: 0,
    startedAt: "0001-01-01T00:00:00Z",
    stateDetail: { Status: "created", Health: { Status: "none" } },
    labels: null,
  });
  const [row] = parseContainerInspect(line);
  assert.equal(row?.run.service, "");
  assert.equal(row?.run.health, null);
  assert.equal(row?.project, null);
  assert.deepEqual(row?.labels, {});
  // A container without a healthcheck has no Health key at all.
  const [plain] = parseContainerInspect(
    JSON.stringify({ id: "abc", name: "/y", state: "exited", exitCode: 137, startedAt: "", stateDetail: { Status: "exited" }, labels: {} }),
  );
  assert.equal(plain?.run.health, null);
});

test("malformed output is an error, never an empty result", () => {
  assert.throws(() => jsonLines('{"ID":"a"}\nnot json\n', "docker ps"), OutputError);
  assert.throws(() => parsePs('{"ID":1,"Names":"x","State":"running"}'), OutputError);
  assert.throws(
    () => parseContainerInspect('{"id":"a","name":"/x","state":"running","exitCode":"0","startedAt":"","stateDetail":{},"labels":{}}'),
    OutputError,
  );
  assert.throws(
    () => parseContainerInspect('{"id":"a","name":"/x","state":"running","exitCode":0,"startedAt":"","stateDetail":{"Health":{"Status":1}},"labels":{}}'),
    OutputError,
  );
  assert.throws(() => parseInfo(""), OutputError);
  assert.deepEqual(parsePs("\n\n"), []);
});

test("docker stats lines", () => {
  const rows = parseStats(testdata("docker-stats.out"));
  assert.deepEqual(
    rows.map((row) => [row.name, Math.round(row.memoryMiB ?? -1), Math.round(row.limitMiB ?? -1)]),
    [
      ["st-e12-canton", 3268, 3826],
      ["st-e12-splice", 1522, 2592],
      ["st-e12-postgres", 1529, 2048],
    ],
  );
  const all = parseStats(testdata("docker-stats-all.out"));
  assert.deepEqual(all.at(-1), { id: all.at(-1)?.id, name: "--", memoryMiB: null, limitMiB: null });
});

test("image digests: the repo digest of the same repository, else the first, else the id", () => {
  const canton = "ghcr.io/digital-asset/decentralized-canton-sync/docker/canton:pinned";
  assert.equal(parseImageDigest(canton, testdata("docker-image-inspect.out")), `sha256:${"9ab1".repeat(16)}`);
  const id = `sha256:${"1".repeat(64)}`;
  const two = JSON.stringify({ id, repoDigests: [`mirror.example/canton@sha256:${"2".repeat(64)}`, `example/canton@sha256:${"3".repeat(64)}`] });
  assert.equal(parseImageDigest("example/canton:1", two), `sha256:${"3".repeat(64)}`);
  assert.equal(parseImageDigest("other/name:1", two), `sha256:${"2".repeat(64)}`);
  assert.equal(parseImageDigest("built-here:latest", JSON.stringify({ id, repoDigests: [] })), id);
  assert.equal(parseImageDigest("built-here:latest", JSON.stringify({ id, repoDigests: null })), id);
  assert.throws(() => parseImageDigest("x", JSON.stringify({ id: "not-a-digest", repoDigests: [] })), OutputError);
});

test("the repository part of an image reference", () => {
  assert.equal(repositoryOf("busybox:1.36"), "busybox");
  assert.equal(repositoryOf("busybox"), "busybox");
  assert.equal(repositoryOf("localhost:5000/img:tag"), "localhost:5000/img");
  assert.equal(repositoryOf("localhost:5000/img"), "localhost:5000/img");
  assert.equal(repositoryOf(`ghcr.io/a/b@sha256:${"0".repeat(64)}`), "ghcr.io/a/b");
  assert.equal(repositoryOf(`ghcr.io/a/b:tag@sha256:${"0".repeat(64)}`), "ghcr.io/a/b");
});

test("label lists from network and volume listings", () => {
  assert.deepEqual(parseLabelList(""), {});
  assert.deepEqual(parseLabelList("a=1,b=2"), { a: "1", b: "2" });
  assert.deepEqual(parseLabelList("note=kept for a,b,com.docker.compose.project=st-old"), { note: "kept for a,b", "com.docker.compose.project": "st-old" });
  assert.deepEqual(parseLabelList("flag,a=x=y"), { flag: "", a: "x=y" });
  const volumes = parseResourceList(testdata("docker-volume-ls.out"), "docker volume ls");
  assert.deepEqual(
    volumes.map((volume) => [volume.name, volume.labels["com.docker.compose.project"]]),
    [
      ["st-e12_postgres", "st-e12"],
      ["st-old_postgres", "st-old"],
    ],
  );
  assert.equal(volumes[1]?.labels["note"], "kept for a,b");
});

test("log streams are merged back into one by timestamp, stdout first on a tie", () => {
  const out = testdata("docker-logs.out").trimEnd().split("\n");
  const err = testdata("docker-logs.err").trimEnd().split("\n");
  assert.deepEqual(mergeLogStreams(testdata("docker-logs.out"), testdata("docker-logs.err")), [out[0], err[0], out[1], out[2], err[1], out[3]]);
  assert.deepEqual(mergeLogStreams("", ""), []);
  assert.deepEqual(mergeLogStreams("", "2026-11-30T17:28:44.000000000Z only\n"), ["2026-11-30T17:28:44.000000000Z only"]);
});

test("a log line splits into Docker's timestamp and the text", () => {
  assert.deepEqual(splitLogLine("2026-11-30T17:28:44.000120511Z Starting  up"), { at: "2026-11-30T17:28:44.000120511Z", text: "Starting  up" });
  assert.deepEqual(splitLogLine("2026-11-30T17:28:44Z"), { at: "2026-11-30T17:28:44Z", text: "" });
  assert.deepEqual(splitLogLine("no timestamp here"), { at: null, text: "no timestamp here" });
});

test("df -Pk: the available space in MiB, read from the end so a filesystem name may hold spaces", () => {
  const out = "Filesystem     1024-blocks     Used Available Capacity Mounted on\noverlay           61255492 58123456   3132036      95% /\n";
  assert.equal(parseDfAvailableMiB(out), 3058);
  assert.equal(parseDfAvailableMiB("Filesystem 1024-blocks Used Available Capacity Mounted on\nmy disk 100 50 2048 3% /\n"), 2);
  assert.equal(parseDfAvailableMiB(""), null);
  assert.equal(parseDfAvailableMiB("df: /: No such file or directory\n"), null);
  assert.equal(parseDfAvailableMiB("Filesystem 1024-blocks Used Available Capacity Mounted on\noverlay x y z 1% /\n"), null);
});

// The parsers against real docker output in testdata/recorded/, written by
// scripts/record-testdata.ts. A recording that is not there yet is skipped.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { testdata } from "./fake-runner.ts";
import {
  mergeLogStreams,
  parseContainerInspect,
  parseImageDigest,
  parseInfo,
  parsePs,
  parseResourceList,
  parseStats,
  parseVersion,
  splitLogLine,
} from "./parse.ts";

function recorded(name: string): string | null {
  return existsSync(new URL(`./testdata/recorded/${name}`, import.meta.url)) ? testdata(`recorded/${name}`) : null;
}

function withRecording(name: string, check: (text: string) => void): void {
  test(`recorded ${name}`, (t) => {
    const text = recorded(name);
    if (text === null) {
      t.skip("not recorded yet");
      return;
    }
    check(text);
  });
}

withRecording("docker-info.out", (text) => {
  const info = parseInfo(text);
  if (info.reachable) assert.ok(info.memTotalBytes > 0);
  else assert.ok(info.errors.length > 0);
});

withRecording("docker-compose-version-short.out", (text) => {
  assert.notEqual(parseVersion(text), null);
});

withRecording("docker-ps.out", (text) => {
  for (const row of parsePs(text)) assert.match(row.id, /^[0-9a-f]{12,64}$/);
});

withRecording("docker-inspect.out", (text) => {
  const rows = parseContainerInspect(text);
  assert.ok(rows.length > 0);
  for (const row of rows) {
    assert.match(row.run.id, /^[0-9a-f]{64}$/);
    assert.ok(!row.run.name.startsWith("/"));
    assert.notEqual(row.project, null);
    assert.notEqual(row.run.service, "");
    assert.match(row.run.startedAt, /^\d{4}-\d{2}-\d{2}T/);
  }
});

for (const name of ["docker-stats.out", "docker-stats-all.out"]) {
  withRecording(name, (text) => {
    for (const row of parseStats(text)) {
      if (row.memoryMiB !== null) assert.ok(row.memoryMiB >= 0 && (row.limitMiB ?? 0) > 0, row.name);
    }
  });
}

for (const name of ["docker-network-ls.out", "docker-volume-ls.out"]) {
  withRecording(name, (text) => {
    for (const row of parseResourceList(text, name)) assert.ok(row.labels["com.docker.compose.project"] !== undefined, row.name);
  });
}

withRecording("docker-image-inspect-1.out", (text) => {
  assert.match(parseImageDigest("recorded", text), /^sha256:[0-9a-f]{64}$/);
});

withRecording("docker-image-inspect-missing.err", (text) => {
  // What imageDigests reads as "not pulled".
  assert.match(text, /no such image/i);
});

withRecording("docker-logs.out", (text) => {
  for (const line of mergeLogStreams(text, recorded("docker-logs.err") ?? "")) assert.notEqual(splitLogLine(line).at, null, line);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { cell, columns, duration, markdownTable, minutes, parseSize, size } from "./format.ts";
import { knownSizeMB, parseEnvFile, profileImages, registryOf, substitute } from "./images.ts";

// Laid out as upstream LocalNet's compose.yaml is. Names and tags are made up.
const COMPOSE = `
x-common: &common
  image: "not-a-service"

services:
  postgres:
    image: "postgres:\${POSTGRES_VERSION}"
    command:
      - postgres
    profiles:
      - app-user
      - sv
  canton:
    image: "\${IMAGE_REPO}canton:\${IMAGE_TAG}"
    profiles:
      - sv
  console:
    image: "\${IMAGE_REPO}console:\${IMAGE_TAG}"
    profiles:
      - console
  helper:
    image: busybox:9.9
  web-ui:
    image: "\${IMAGE_REPO}web-ui:\${IMAGE_TAG}"
    profiles: [sv]

volumes:
  postgres:
`;

const ENV = `## comment
IMAGE_REPO=\${IMAGE_REPO:-registry.example/team/} # Publicly released images

POSTGRES_VERSION=\${POSTGRES_VERSION:-99.1@sha256:abc}
DOCKER_NETWORK=\${DOCKER_NETWORK:-localnet}
`;

test("the images of a profile, with the env file's defaults and the stack's tag", () => {
  const vars = parseEnvFile(ENV, { IMAGE_TAG: "1.2.3" });
  assert.equal(vars["IMAGE_REPO"], "registry.example/team/");
  assert.equal(vars["IMAGE_TAG"], "1.2.3");
  assert.deepEqual(profileImages(COMPOSE, "sv", vars), [
    "postgres:99.1@sha256:abc",
    "registry.example/team/canton:1.2.3",
    "registry.example/team/web-ui:1.2.3",
  ]);
  assert.deepEqual(profileImages(COMPOSE, "console", vars), ["registry.example/team/console:1.2.3"]);
  assert.equal(substitute("${A:-x}/${B}", { B: "b" }), "x/b");
  assert.deepEqual(parseEnvFile("IMAGE_REPO=${IMAGE_REPO:-x}", { IMAGE_REPO: "given/" })["IMAGE_REPO"], "given/");
});

test("sizes and registries of images", () => {
  assert.equal(knownSizeMB("registry.example/team/canton:1.2.3"), 1060);
  assert.equal(knownSizeMB("postgres:99.1@sha256:abc"), 500);
  assert.equal(knownSizeMB("nothing-known:1"), null);
  assert.equal(registryOf("ghcr.io/team/canton:1"), "ghcr.io");
  assert.equal(registryOf("nginx/nginx-unprivileged:1"), "Docker Hub");
  assert.equal(registryOf("postgres:1"), "Docker Hub");
});

test("durations, sizes, columns, and Markdown cells", () => {
  assert.equal(minutes(45), "45 min");
  assert.equal(minutes(60), "1 h");
  assert.equal(minutes(250), "4 h 10 min");
  assert.equal(duration(40_000), "40 s");
  assert.equal(duration(125_000), "2 min");
  assert.equal(size(10.4 * 1024 ** 3), "10.4 GiB");
  assert.equal(size(312 * 1024 ** 2), "312 MiB");
  assert.equal(parseSize("13.84GB"), 13_840_000_000);
  assert.equal(parseSize("520.8MiB"), Math.round(520.8 * 1024 ** 2));
  assert.equal(parseSize("0B"), 0);
  assert.equal(parseSize("1.2kB"), 1200);
  assert.equal(parseSize("--"), null);
  assert.deepEqual(
    columns([
      ["a", "bb", "c"],
      ["ccc", "d", "e"],
    ]),
    ["  a    bb  c", "  ccc  d   e"],
  );
  assert.equal(cell("a | b\nc"), "a \\| b c");
  assert.deepEqual(markdownTable(["x"], [["1"]]), ["| x |", "| --- |", "| 1 |"]);
});

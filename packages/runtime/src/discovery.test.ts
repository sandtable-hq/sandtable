import assert from "node:assert/strict";
import { test } from "node:test";
import { createComposeDriver } from "./compose.ts";
import { failed, fakeRunner, ok, testdata } from "./fake-runner.ts";
import { PS_FORMAT } from "./parse.ts";
import { DockerError } from "./run.ts";

// Containers of three projects: st-e12 from the fixture, an old sandtable network, and upstream's
// own SV bundle, which is not Sandtable's.
const others = [
  { id: "c".repeat(64), name: "/st-old-postgres", project: "st-old", service: "postgres" },
  { id: "d".repeat(64), name: "/sv-app", project: "splice-sv", service: "sv-app" },
].map(({ id, name, project, service }) =>
  JSON.stringify({
    id,
    name,
    state: "exited",
    exitCode: 0,
    startedAt: "2026-11-29T10:02:12.000000000Z",
    stateDetail: { Status: "exited", ExitCode: 0 },
    labels: { "com.docker.compose.project": project, "com.docker.compose.service": service, "sandtable.network": project === "st-old" ? "old" : undefined },
  }),
);

function discovery() {
  return fakeRunner([
    {
      startsWith: ["ps"],
      answer: ok(
        `${testdata("docker-ps.out")}{"ID":"cccccccccccc","Names":"st-old-postgres","State":"exited"}\n{"ID":"dddddddddddd","Names":"sv-app","State":"exited"}\n`,
      ),
    },
    { startsWith: ["inspect"], answer: ok(`${testdata("docker-inspect.out")}${others.join("\n")}\n`) },
    { startsWith: ["network", "ls"], answer: ok(testdata("docker-network-ls.out")) },
    { startsWith: ["volume", "ls"], answer: ok(testdata("docker-volume-ls.out")) },
  ]);
}

test("listProjects finds Sandtable's projects by label, with containers, networks, and volumes", async () => {
  const fake = discovery();
  const driver = createComposeDriver({ run: fake.run, baseEnv: {} });
  const projects = await driver.listProjects();

  assert.deepEqual(
    fake.calls.map((call) => call.argv.slice(1, 6)),
    [
      ["ps", "-a", "--filter", "label=com.docker.compose.project", "--format"],
      ["inspect", "--type", "container", "--format", fake.calls[1]?.argv[5] ?? ""],
      ["network", "ls", "--filter", "label=com.docker.compose.project", "--format"],
      ["volume", "ls", "--filter", "label=com.docker.compose.project", "--format"],
    ],
  );
  assert.equal(fake.calls[0]?.argv.at(-1), PS_FORMAT);
  assert.deepEqual(fake.calls[2]?.argv.at(-1), "{{json .}}");

  assert.deepEqual(
    projects.map((project) => [project.project, project.containers.map((container) => container.name), project.networks, project.volumes]),
    [
      ["st-e12", ["4d58dfd5f84f_st-e12-canton", "st-e12-canton", "st-e12-nginx", "st-e12-postgres", "st-e12-splice"], ["st-e12"], ["st-e12_postgres"]],
      ["st-old", ["st-old-postgres"], ["st-old_default"], ["st-old_postgres"]],
    ],
  );
  const canton = projects[0]?.containers[1];
  assert.equal(canton?.labels["sandtable.network"], "e12");
  assert.equal(
    canton?.labels["com.docker.compose.project.config_files"],
    "/Users/dev/.sandtable/cache/upstream/stack/localnet/compose.yaml,/Users/dev/project/.sandtable/e12/overlay.yaml",
  );
});

test("listProjects with another prefix, and with none", async () => {
  const driver = createComposeDriver({ run: discovery().run, baseEnv: {} });
  assert.deepEqual(
    (await driver.listProjects("st-old")).map((project) => project.project),
    ["st-old"],
  );
  assert.deepEqual(
    (await createComposeDriver({ run: discovery().run, baseEnv: {} }).listProjects("")).map((project) => project.project),
    ["splice-sv", "st-e12", "st-old"],
  );
});

test("a project that has only a volume left is still listed", async () => {
  const fake = fakeRunner([
    { startsWith: ["ps"], answer: ok("") },
    { startsWith: ["network", "ls"], answer: ok("") },
    { startsWith: ["volume", "ls"], answer: ok(testdata("docker-volume-ls.out")) },
  ]);
  const projects = await createComposeDriver({ run: fake.run, baseEnv: {} }).listProjects();
  assert.deepEqual(projects, [
    { project: "st-e12", containers: [], networks: [], volumes: ["st-e12_postgres"] },
    { project: "st-old", containers: [], networks: [], volumes: ["st-old_postgres"] },
  ]);
});

test("listProjects fails, and does not report nothing found, when a listing fails", async () => {
  const fake = fakeRunner([
    { startsWith: ["ps"], answer: ok("") },
    { startsWith: ["network", "ls"], answer: failed(1, testdata("recorded/docker-ps.daemon-down.err")) },
    { startsWith: ["volume", "ls"], answer: ok("") },
  ]);
  await assert.rejects(createComposeDriver({ run: fake.run, baseEnv: {} }).listProjects(), DockerError);
});

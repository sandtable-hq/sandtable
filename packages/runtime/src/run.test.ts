import assert from "node:assert/strict";
import { test } from "node:test";
import { createProcessRunner, DockerError, formatCommand, minimalEnv } from "./run.ts";

const node = process.execPath;
const run = createProcessRunner({ killGraceMs: 200 });

function script(source: string): string[] {
  return [node, "-e", source];
}

test("the child gets exactly the environment it is given", async () => {
  const result = await run(script("process.stdout.write(JSON.stringify(process.env))"), { env: { ONLY: "1" }, timeoutMs: 10_000 });
  const env = JSON.parse(result.stdout) as Record<string, string>;
  // macOS's CoreFoundation adds its text encoding variable to every process it starts in.
  const keys = Object.keys(env).filter((key) => !key.startsWith("__CF"));
  assert.deepEqual(keys, ["ONLY"]);
});

test("minimalEnv keeps only the variables Docker needs", () => {
  const env = minimalEnv({
    PATH: "/usr/bin",
    HOME: "/home/dev",
    DOCKER_CONTEXT: "desktop-linux",
    COMPOSE_PROJECT_NAME: "leaked",
    COMPOSE_FILE: "leaked.yaml",
    IMAGE_TAG: "leaked",
    SHELL: "/bin/zsh",
  });
  assert.deepEqual(env, { PATH: "/usr/bin", HOME: "/home/dev", DOCKER_CONTEXT: "desktop-linux" });
});

test("a non-zero exit resolves with the code and both streams", async () => {
  const result = await run(script("process.stdout.write('out'); process.stderr.write('err'); process.exit(3)"), { env: {}, timeoutMs: 10_000 });
  assert.deepEqual(result, { code: 3, stdout: "out", stderr: "err" });
});

test("input is written to standard input", async () => {
  const result = await run(script("let s=''; process.stdin.on('data', d => s += d).on('end', () => process.stdout.write(s.toUpperCase()))"), {
    env: {},
    timeoutMs: 10_000,
    input: "select 1;\n",
  });
  assert.equal(result.stdout, "SELECT 1;\n");
});

test("without input, standard input is empty", async () => {
  const result = await run(script("let s=''; process.stdin.on('data', d => s += d).on('end', () => process.stdout.write(JSON.stringify(s)))"), {
    env: {},
    timeoutMs: 10_000,
  });
  assert.equal(result.stdout, '""');
});

test("a command past its timeout is stopped and reported", async () => {
  const started = Date.now();
  await assert.rejects(run(script("setTimeout(() => {}, 30000)"), { env: {}, timeoutMs: 200 }), (error: unknown) => {
    assert.ok(error instanceof DockerError);
    assert.equal(error.reason, "timeout");
    assert.match(error.message, /did not finish in time/);
    return true;
  });
  assert.ok(Date.now() - started < 10_000);
});

test("a command that ignores SIGTERM is killed after the grace period", async () => {
  const argv = script("process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); process.stdout.write('ready')");
  await assert.rejects(run(argv, { env: {}, timeoutMs: 300 }), (error: unknown) => error instanceof DockerError && error.reason === "timeout");
});

test("stopping a command also stops the processes it started", async () => {
  // The grandchild ignores SIGTERM and holds the output pipes open, like a Compose plugin would.
  const grandchild = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)";
  const parent = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], { stdio: 'inherit' }); setInterval(() => {}, 1000)`;
  const started = Date.now();
  await assert.rejects(run(script(parent), { env: {}, timeoutMs: 300 }), (error: unknown) => error instanceof DockerError && error.reason === "timeout");
  assert.ok(Date.now() - started < 5000);
});

test("an aborted signal stops the command", async () => {
  const controller = new AbortController();
  const pending = run(script("setTimeout(() => {}, 30000)"), { env: {}, timeoutMs: 30_000, signal: controller.signal });
  setTimeout(() => controller.abort(new Error("cancelled by the user")), 100);
  await assert.rejects(pending, (error: unknown) => {
    assert.ok(error instanceof DockerError);
    assert.equal(error.reason, "aborted");
    assert.equal((error.cause as Error).message, "cancelled by the user");
    return true;
  });
});

test("an already aborted signal starts nothing", async () => {
  await assert.rejects(
    run(["/nonexistent/should-not-run"], { env: {}, timeoutMs: 1000, signal: AbortSignal.abort() }),
    (error: unknown) => error instanceof DockerError && error.reason === "aborted",
  );
});

test("a command that cannot be started is reported as such", async () => {
  await assert.rejects(run(["/nonexistent/docker", "ps"], { env: {}, timeoutMs: 1000 }), (error: unknown) => {
    assert.ok(error instanceof DockerError);
    assert.equal(error.reason, "spawn");
    assert.equal(error.exitCode, null);
    assert.match(error.message, /\/nonexistent\/docker ps could not be started/);
    return true;
  });
});

test("output beyond the limit stops the command", async () => {
  const small = createProcessRunner({ maxOutputBytes: 1024, killGraceMs: 200 });
  await assert.rejects(
    small(script("const line = 'x'.repeat(1000) + '\\n'; setInterval(() => process.stdout.write(line), 1)"), { env: {}, timeoutMs: 10_000 }),
    (error: unknown) => error instanceof DockerError && error.reason === "output",
  );
});

test("errors carry the command, the exit code, and stderr", () => {
  const error = new DockerError({ argv: ["docker", "compose", "-p", "st-e12", "up", "-d"], reason: "exit", exitCode: 1, stderr: "service canton failed\n" });
  assert.equal(error.command, "docker compose -p st-e12 up -d");
  assert.equal(error.exitCode, 1);
  assert.equal(error.stderr, "service canton failed\n");
  assert.equal(error.message, "docker compose -p st-e12 up -d exited with code 1\nservice canton failed");
});

test("formatCommand quotes what a shell would split", () => {
  assert.equal(formatCommand(["docker", "inspect", "--format", '{"id":{{json .Id}}}', "a b"]), `docker inspect --format '{"id":{{json .Id}}}' 'a b'`);
  assert.equal(formatCommand(["echo", "it's"]), `echo 'it'\\''s'`);
});

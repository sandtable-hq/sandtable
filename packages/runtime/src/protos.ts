// The proto cache: a verified, read-only copy of the Admin API's .proto files a stack manifest pins
// (`protos`), at `<cacheRoot>/<stack id>/<path>`. The files ship inside one of the stack's images
// (spike, F19), so they are copied out of the local copy of that image:
//
//   docker image inspect   the image must be here already; it is never pulled for this
//   docker create          a stopped temporary container from that image, never started
//   docker cp              the folder out of it, into a staging folder next to the cache
//   docker rm              that temporary container, and nothing else
//
// Every file is checked against its sha256 before anything is written to the cache, and written
// atomically and read-only, so the cache never holds a file that does not match the manifest. Each
// call is probe, act, probe: a cache that already matches costs no Docker call, and a call
// interrupted part way is repeated from the start.

import { randomUUID } from "node:crypto";
import { chmod, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { StackManifest } from "@sandtable/model";
import { checkOperand, createDockerCli, DEFAULT_TIMEOUTS, type DockerCli } from "./cli.ts";
import { mapLimit } from "./map-limit.ts";
import { createProcessRunner, DockerError, minimalEnv, type Runner } from "./run.ts";
import { checkFilePath, readCached, sha256, stackCacheDir, writeAtomically, type StackFileCheck } from "./stack-cache.ts";

export interface ProtoFilesOptions {
  // Runs docker. Defaults to a real process runner.
  run?: Runner;
  docker?: string;
  // The environment docker runs with. Defaults to the minimal one the driver uses.
  baseEnv?: Record<string, string>;
  signal?: AbortSignal | undefined;
  // Per docker command. Defaults to the driver's read timeout for inspect, create, and rm, and its
  // config timeout for the copy.
  timeoutMs?: number;
}

export interface ProtoFilesResult {
  // Where the files are: `<cacheRoot>/<stack id>`. Each top-level folder in it is an import root.
  dir: string;
  // Missing or wrong in the cache, now copied from the image and verified.
  extracted: string[];
  // Present and verified. Their mode was set to read-only if it was not.
  verified: string[];
  // The temporary container, when the files were copied but removing it failed. It is stopped and
  // holds nothing; `docker rm <id>` removes it.
  leftoverContainer: string | null;
}

// A label on the temporary container, so one left behind by a crash between create and rm can be
// recognized. It is never started, holds no data, and has no volumes of its own.
export const PROTO_CONTAINER_LABEL = "sandtable.purpose=protos";

const READ_ONLY = 0o444;

function pinned(manifest: StackManifest): NonNullable<StackManifest["protos"]> {
  if (manifest.protos === undefined) throw new Error(`stack ${manifest.id} pins no Admin API protos`);
  return manifest.protos;
}

export function protoCacheDir(manifest: StackManifest, cacheRoot: string): string {
  return stackCacheDir(manifest, cacheRoot);
}

// Checks a folder of protos against the manifest without changing anything. Works on the cache and
// on any other copy, such as the committed test fixtures.
export async function checkProtoFiles(manifest: StackManifest, dir: string, options: { concurrency?: number } = {}): Promise<StackFileCheck[]> {
  const { files } = pinned(manifest);
  const names = Object.keys(files).sort();
  names.forEach(checkFilePath);
  return mapLimit(names, options.concurrency ?? 16, async (file): Promise<StackFileCheck> => {
    const entry = files[file];
    const cached = await readCached(join(dir, file));
    if (entry === undefined || cached === null) return { file, status: "missing" };
    if (sha256(cached.data) !== entry.sha256) return { file, status: "mismatch" };
    return { file, status: cached.mode === READ_ONLY ? "ok" : "writable" };
  });
}

export async function ensureProtoFiles(manifest: StackManifest, cacheRoot: string, options: ProtoFilesOptions = {}): Promise<ProtoFilesResult> {
  const protos = pinned(manifest);
  const dir = protoCacheDir(manifest, cacheRoot);

  // Probe.
  const before = await checkProtoFiles(manifest, dir);
  const needed = before.filter((check) => check.status === "missing" || check.status === "mismatch").map((check) => check.file);
  for (const check of before) if (check.status === "writable") await chmod(join(dir, check.file), READ_ONLY);
  const verified = before.filter((check) => check.status === "ok" || check.status === "writable").map((check) => check.file);
  if (needed.length === 0) return { dir, extracted: [], verified, leftoverContainer: null };

  // Act: copy the folder out of the image into a staging folder on the same file system, verify
  // what is needed there, and only then write it into the cache.
  options.signal?.throwIfAborted();
  await mkdir(cacheRoot, { recursive: true });
  const staging = join(cacheRoot, `.${manifest.id}.protos.${randomUUID()}.tmp`);
  await mkdir(staging, { mode: 0o700 });
  let leftoverContainer: string | null;
  try {
    leftoverContainer = (await copyOutOfImage(protos.image, protos.path, staging, options)).leftover;
    const verifiedData = new Map<string, Uint8Array>();
    for (const file of needed) {
      const entry = protos.files[file];
      const copied = await readCached(join(staging, file));
      if (entry === undefined || copied === null)
        throw new Error(`${protos.image} has no file ${protos.path}/${file}, which the stack manifest pins. Nothing was written.`);
      const actual = sha256(copied.data);
      if (actual !== entry.sha256)
        throw new Error(
          `${protos.path}/${file} in ${protos.image} has sha256 ${actual}, but the stack manifest pins ${entry.sha256}. The local image is not the one the stack pins. Nothing was written.`,
        );
      verifiedData.set(file, copied.data);
    }
    for (const [file, data] of verifiedData) await writeAtomically(join(dir, file), data, READ_ONLY);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }

  // Probe again: every pinned file is now in place and read-only.
  const after = await checkProtoFiles(manifest, dir);
  const wrong = after.filter((check) => check.status !== "ok");
  if (wrong.length > 0)
    throw new Error(`the proto cache ${dir} still does not match the manifest: ${wrong.map((check) => `${check.file} ${check.status}`).join(", ")}`);
  return { dir, extracted: [...needed].sort(), verified: verified.sort(), leftoverContainer };
}

async function copyOutOfImage(image: string, path: string, into: string, options: ProtoFilesOptions): Promise<{ leftover: string | null }> {
  checkOperand(image, "image reference");
  if (!path.startsWith("/") || /\s/.test(path) || path.split("/").includes(".."))
    throw new Error(`${JSON.stringify(path)} is not an absolute folder in the image`);
  const cli: DockerCli = createDockerCli({
    run: options.run ?? createProcessRunner(),
    docker: options.docker ?? "docker",
    baseEnv: options.baseEnv ?? minimalEnv(),
    timeouts: DEFAULT_TIMEOUTS,
  });
  const call = (kind: "read" | "config") => ({ kind, signal: options.signal, timeoutMs: options.timeoutMs });

  // The image must already be here. Its id pins the container to exactly this image.
  const inspectArgs = ["image", "inspect", "--format", "{{.Id}}", image];
  const inspected = await cli.run(inspectArgs, call("read"));
  if (inspected.code !== 0) {
    if (/no such image/i.test(inspected.stderr))
      throw new Error(
        `${image} is not on this machine. The Admin API protos are copied from it once a network has pulled it; Sandtable does not pull it for this.`,
      );
    throw new DockerError({ argv: [cli.docker, ...inspectArgs], reason: "exit", exitCode: inspected.code, stderr: inspected.stderr });
  }
  const imageId = inspected.stdout.trim();
  checkOperand(imageId, "image id");

  // A stopped container: created, never started, with no network, and never pulled for. It is
  // named by us, so it is removed by that name whatever create printed.
  const container = `st-protos-${randomUUID().slice(0, 12)}`;
  await cli.ok(["create", "--pull", "never", "--network", "none", "--label", PROTO_CONTAINER_LABEL, "--name", container, imageId], call("read"));
  let copyFailure: unknown = null;
  try {
    // "<path>/." copies the folder's content into `into`, not the folder itself.
    await cli.ok(["cp", `${container}:${path.replace(/\/+$/, "")}/.`, into], call("config"));
  } catch (error) {
    copyFailure = error;
  }
  // Only the container created above, even when the copy failed or was cancelled, so without the
  // signal. No -f: it never ran. No -v: the image declares no volumes, and nothing else is ours.
  let leftover: string | null = null;
  try {
    await cli.ok(["rm", container], { kind: "read", timeoutMs: options.timeoutMs });
  } catch {
    // The files are still usable: the result names the container instead of failing.
    if (copyFailure !== null) throw copyFailure;
    leftover = container;
  }
  if (copyFailure !== null) throw copyFailure;
  return { leftover };
}

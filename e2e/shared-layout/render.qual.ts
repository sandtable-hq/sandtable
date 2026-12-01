// Qualification suite for the shared layout's rendering (PLAN.md sections 6.3 and 16). It renders
// each preset against the pinned upstream files, writes the files with the layout's own step, and has
// Compose resolve the merged configuration with `docker compose config`, which starts nothing, pulls
// nothing, and needs no running Docker daemon. The merged configuration must then pass the layout's
// own checks.
//
//   node --test e2e/shared-layout/render.qual.ts
//
// It needs the Docker client with Compose on PATH, and the upstream files of the pinned stack. By
// default those are read from .sandtable/cache/upstream/<stack id> in the main checkout. Set
// SANDTABLE_UPSTREAM_DIR to read them from elsewhere. The files are checked against the manifest's checksums
// first. Not part of `npm test`, because its name does not end in .test.ts.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import { checkMerged, recordOf, renderShared, sharedLayout, type SharedRecord } from "@sandtable/layout-shared";
import {
  NodeError,
  StackManifestSchema,
  parseSpec,
  type ComposeProject,
  type Contribution,
  type LedgerApi,
  type NetworkSpec,
  type NodeAccess,
  type RenderedLayout,
  type RuntimeDriver,
  type StackManifest,
  type StepContext,
  type UnitSpec,
} from "@sandtable/model";
import { contributeSv } from "@sandtable/unit-sv";
import { contributeValidator } from "@sandtable/unit-validator";

const run = promisify(execFile);
const repoRoot = join(import.meta.dirname, "..", "..");

// The stack the harness qualifies (SANDTABLE_QUAL_STACK), or the only manifest in stacks/ when the
// suite runs alone.
async function loadStack(): Promise<StackManifest> {
  const chosen = process.env["SANDTABLE_QUAL_STACK"];
  if (chosen !== undefined && chosen !== "") {
    return StackManifestSchema.parse(JSON.parse(await readFile(join(repoRoot, "stacks", `${chosen}.json`), "utf8")));
  }
  const names = (await readdir(join(repoRoot, "stacks"))).filter((name) => name.endsWith(".json") && !name.endsWith(".qualification.json"));
  assert.equal(names.length, 1, "with more than one stack manifest, set SANDTABLE_QUAL_STACK to the one to check");
  return StackManifestSchema.parse(JSON.parse(await readFile(join(repoRoot, "stacks", names[0] ?? ""), "utf8")));
}

// The main checkout's cache, also from inside an agent worktree under .claude/worktrees/.
function defaultUpstreamDir(stack: StackManifest): string {
  const checkout = repoRoot.includes("/.claude/worktrees/") ? repoRoot.slice(0, repoRoot.indexOf("/.claude/worktrees/")) : repoRoot;
  return join(checkout, ".sandtable", "cache", "upstream", stack.id);
}

// Runs `docker compose config` for one project, with only the variables the layout sets plus what the
// Docker client needs to find itself and its plugins. Nothing else is implemented: this suite never
// starts, stops, or inspects containers.
function configOnlyDriver(): RuntimeDriver {
  const unused = (): Promise<never> => Promise.reject(new Error("this suite only resolves the merged configuration"));
  return {
    preflight: unused,
    up: unused,
    stop: unused,
    down: unused,
    snapshot: unused,
    stats: unused,
    exec: unused,
    logs: unused,
    imageDigests: unused,
    listProjects: unused,
    async mergedConfig(project: ComposeProject): Promise<unknown> {
      const args = [
        "compose",
        "-p",
        project.project,
        "--project-directory",
        project.projectDirectory,
        ...project.envFiles.flatMap((file) => ["--env-file", file]),
        ...project.files.flatMap((file) => ["-f", file]),
        ...project.profiles.flatMap((profile) => ["--profile", profile]),
        "config",
        "--format",
        "json",
      ];
      const env: Record<string, string> = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...project.env };
      if (process.env.DOCKER_HOST !== undefined) env.DOCKER_HOST = process.env.DOCKER_HOST;
      const { stdout } = await run("docker", args, { env, maxBuffer: 64 * 1024 * 1024 });
      return JSON.parse(stdout) as unknown;
    },
  };
}

const nodes: NodeAccess = {
  ledger(): LedgerApi {
    throw new NodeError("unreachable", "this suite starts no nodes");
  },
  validatorApp() {
    throw new NodeError("unreachable", "this suite starts no nodes");
  },
  svApp() {
    throw new NodeError("unreachable", "this suite starts no nodes");
  },
  scan() {
    throw new NodeError("unreachable", "this suite starts no nodes");
  },
};

let stack: StackManifest;
let upstreamDir: string;
const directories: string[] = [];

before(async () => {
  stack = await loadStack();
  upstreamDir = process.env.SANDTABLE_UPSTREAM_DIR ?? defaultUpstreamDir(stack);
  await access(upstreamDir).catch(() => {
    throw new Error(`the upstream files of ${stack.id} are not at ${upstreamDir}. Set SANDTABLE_UPSTREAM_DIR`);
  });
});

after(async () => {
  for (const directory of directories) await rm(directory, { recursive: true, force: true });
});

test("the upstream files match the stack manifest's checksums", async () => {
  for (const [path, pinned] of Object.entries(stack.upstreamFiles)) {
    const digest = createHash("sha256")
      .update(await readFile(join(upstreamDir, path)))
      .digest("hex");
    assert.equal(digest, pinned.sha256, path);
  }
});

async function presetSpec(name: string): Promise<NetworkSpec> {
  const parsed = parseSpec(JSON.parse(await readFile(join(repoRoot, "presets", `${name}.json`), "utf8")));
  assert.ok(parsed.ok, parsed.ok ? "" : JSON.stringify(parsed.problems));
  return parsed.value;
}

function renderPreset(spec: NetworkSpec, networkDir: string, withSecrets: boolean): RenderedLayout {
  const units = spec.units.flatMap((unit, block): { unit: UnitSpec; contribution: Contribution }[] => {
    const portBase = spec.runtime.portBase + 100 * block;
    if (unit.kind === "sv") return [{ unit, contribution: contributeSv({ unit, spec, stack, portBase, onboardingSecret: null }) }];
    if (!withSecrets) return [];
    return [{ unit, contribution: contributeValidator({ unit, spec, stack, portBase, onboardingSecret: `qualification-secret-$-${unit.id}` }) }];
  });
  return renderShared({ spec, stack, units, networkDir, upstreamDir });
}

function contextFor(spec: NetworkSpec, rendered: RenderedLayout, driver: RuntimeDriver): StepContext {
  return {
    spec,
    specDir: "/nonexistent/project",
    stack,
    state: {
      stateVersion: 1,
      instanceId: "qualification",
      createdAt: new Date().toISOString(),
      appliedSpecRevision: null,
      units: {},
      departed: [],
      ready: null,
    },
    rendered,
    driver,
    nodes,
    journal: { append: async () => {} },
    operationId: "qualification",
    signal: AbortSignal.timeout(120_000),
    log: () => {},
  };
}

type Services = Record<string, { environment?: Record<string, string | null>; ports?: unknown[] }>;

for (const preset of ["minimal", "ten-validators"]) {
  for (const phase of ["the SV alone", "every validator"]) {
    test(`${preset}, ${phase}: Compose resolves the rendering, and the merged configuration keeps every rule`, async () => {
      const spec = await presetSpec(preset);
      const networkDir = await mkdtemp(join(tmpdir(), `st-qual-${preset}-`));
      directories.push(networkDir);
      const rendered = renderPreset(spec, networkDir, phase === "every validator");
      assert.deepEqual(rendered.problems, []);
      const record = recordOf(rendered) as SharedRecord;
      const driver = configOnlyDriver();
      const ctx = contextFor(spec, rendered, driver);

      // The layout's own steps: write the files, then check the merged configuration.
      const [write, check] = sharedLayout.apply();
      assert.ok(write && check);
      await write.act(ctx);
      assert.equal(await write.probe(ctx), "done");
      await check.act(ctx);
      assert.equal(await check.probe(ctx), "done");

      const merged = (await driver.mergedConfig(rendered.projects[0] as ComposeProject)) as { services: Services };
      assert.deepEqual(checkMerged(record, merged, null), []);

      // The onboarding secrets reach the Splice process only, with the dollar sign intact.
      const validators = spec.units.filter((unit) => unit.kind === "validator");
      const splice = merged.services.splice?.environment ?? {};
      const canton = merged.services.canton?.environment ?? {};
      for (const unit of validators) {
        const variable = `SANDTABLE_ONBOARDING_SECRET_${unit.id.toUpperCase().replace(/-/g, "_")}`;
        if (phase === "every validator") assert.equal(splice[variable], `qualification-secret-$-${unit.id}`, variable);
        else assert.equal(splice[variable], undefined, variable);
        assert.equal(canton[variable], undefined, `${variable} reaches the Canton process`);
      }
      // Every pool setting reaches the Canton process as extra configuration.
      const extra = Object.entries(canton).filter(([variable]) => variable.startsWith("ADDITIONAL_CONFIG_SANDTABLE_"));
      assert.equal(extra.length, 1 + (phase === "every validator" ? validators.length : 0));
      // Postgres publishes nothing.
      assert.deepEqual(merged.services.postgres?.ports ?? [], []);
    });
  }
}

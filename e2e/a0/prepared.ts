// What the prepare step leaves for the later steps, in <run folder>/prepare/prepare.json, and the
// inputs it builds from: the privacy suite's daml.yaml (its header in e2e/privacy/privacy.qual.ts says
// what it holds) and the hello sample's DAR, which the permissions and deploy steps submit with.

import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { readSpec } from "@sandtable/store";
import { writeAtomically } from "../harness/record.ts";
import { A0_TEMPLATES } from "../experiments/network.ts";

export const PRIVACY_PACKAGE = "st-privacy-qual";
export const PRIVACY_VERSION = "1.0.0";
export const PRIVACY_DAR = `${PRIVACY_PACKAGE}-${PRIVACY_VERSION}.dar`;

export interface Prepared {
  // Where a verified copy of the stack's upstream files is: the cache root, relative to the repository.
  upstream: string | null;
  privacyDar: { path: string; sdk: string; sha256: string } | null;
  // Why there is no privacy DAR, when there is none.
  privacyProblem: string | null;
}

export function preparedPath(runDir: string): string {
  return join(runDir, "prepare", "prepare.json");
}

export async function readPrepared(runDir: string): Promise<Prepared | null> {
  try {
    return JSON.parse(await readFile(preparedPath(runDir), "utf8")) as Prepared;
  } catch {
    return null;
  }
}

export async function writePrepared(runDir: string, update: Partial<Prepared>): Promise<Prepared> {
  const current = (await readPrepared(runDir)) ?? { upstream: null, privacyDar: null, privacyProblem: null };
  const next = { ...current, ...update };
  await writeAtomically(preparedPath(runDir), `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

export function privacyDamlYaml(sdk: string): string {
  return [
    "# Written by npm run a0 for e2e/privacy/privacy.qual.ts, as its header describes.",
    `sdk-version: ${sdk}`,
    `name: ${PRIVACY_PACKAGE}`,
    `version: ${PRIVACY_VERSION}`,
    "source: .",
    "dependencies:",
    "  - daml-prim",
    "  - daml-stdlib",
    "",
  ].join("\n");
}

// The hello sample's seed DAR as the merged network names it, relative to the sample: what watch
// mode lists. Its network spec and app spec name the same file, which the network seeds once.
export async function helloDarEntry(root: string): Promise<string> {
  const read = await readSpec(join(root, "samples", "hello", "sandtable.json"));
  if (!read.ok) throw new Error(`samples/hello cannot be read: ${read.problems.map((problem) => problem.message).join("; ")}`);
  const dar = read.spec.seed.dars[0];
  if (dar === undefined || !("path" in dar)) throw new Error("samples/hello seeds no DAR by path");
  return dar.path;
}

// The hello sample's seed DAR, as an absolute path: committed, so no build is needed.
export async function helloDar(root: string): Promise<string> {
  return resolve(join(root, "samples", "hello"), await helloDarEntry(root));
}

// Templates of the hello model (samples/hello/daml/src/Hello.daml). Token's only signatory is its
// issuer and its owner is an observer, so a create as one party works for the permissions suite
// (issuer and owner both that party), and one with the owner on the other validator is a two-party
// transaction that both validators see, which the ledger suite needs.
export const HELLO_TOKEN = A0_TEMPLATES.token;
export const PERMISSIONS_CREATE = JSON.stringify({ issuer: "{{a}}", owner: "{{a}}", description: "qual" });
export const DEPLOY_CREATE = JSON.stringify({ issuer: "{{a}}", owner: "{{b}}", description: "qual" });

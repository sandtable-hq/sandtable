// The network every phase A0 experiment runs on (PLAN.md section 18): a copy of examples/hello opened
// as network qual-a0 on port base 36000. That is an SV and two validators, bank-a and bank-b, with
// the parties issuer, alice (bank-a) and bob (bank-b), the users issuer-app, alice-app and bob-app,
// the hello DAR on both validators, and the hello app served by its gateway.
//
// Each experiment file opens it with openA0Network(). The first one to run brings it up; the ones
// after find it running and only check it. Approving the example goes through the daemon's
// control API with the session token, as the person does in the Apps screen. At the end the network
// is stopped, keeping its data, unless SANDTABLE_QUAL_KEEP is 1: `npm run a0` keeps it running
// between experiments and stops it after the last.

import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { coreRoutes, type Endpoint, type Env, type EnvUnit } from "@sandtable/model";
import { appRoutes, type AppInfo } from "@sandtable/feature-apps/shared";
import { qualificationContext } from "../harness/context.ts";
import { bringUp, waitUntil } from "../harness/control.ts";
import { recordFinding, type Finding } from "../harness/findings.ts";
import { openSuiteAt, MINUTE, PLAN_TIMEOUT, type Suite } from "../harness/suite.ts";

export const A0_SUITE = "experiments";
export const A0_NETWORK = "qual-a0";
export const A0_PORT_BASE = 36000;
// What the hello example seeds, so experiments name them without reading the spec.
export const A0_UNITS = { sv: "global", a: "bank-a", b: "bank-b" } as const;
export const A0_USERS = { issuer: "issuer-app", alice: "alice-app", bob: "bob-app" } as const;
export const A0_TEMPLATES = { token: "#sandtable-hello:Hello:Token", offer: "#sandtable-hello:Hello:TransferOffer" } as const;

export interface A0Network {
  suite: Suite;
  // The copy of examples/hello the network runs from.
  exampleDir: string;
  // The connection contract, with admin tokens. Never write it to a finding as it is.
  env: Env;
  // The hello app, serving: its gateway's origin is app.url without the trailing slash.
  app: AppInfo;
  gateway: string;
  unit(id: string): EnvUnit;
  // An endpoint of a unit by name (ENDPOINT_NAMES in packages/model), such as "json-api".
  endpoint(unit: string, name: string): Endpoint;
  // A Ledger API token for a user on a unit, minted by the daemon.
  token(user: string, unit: string): Promise<string>;
  // Records a finding of this experiment.
  record(finding: Omit<Finding, "experiment">): Promise<Finding>;
  close(): Promise<void>;
}

// Copies the example, names the copy's network, and starts the daemon on it.
async function prepare(workdir: string, root: string): Promise<{ exampleDir: string; specPath: string }> {
  const exampleDir = join(workdir, "hello");
  // The copy is refreshed from examples/hello each time. What the daemon keeps in its .sandtable
  // folder (lock, state, approval) stays, so a second run finds the network it made.
  for (const part of ["sandtable.json", "GUIDE.md", "README.md", "daml", "ui"]) await rm(join(exampleDir, part), { recursive: true, force: true });
  await cp(join(root, "examples", "hello"), exampleDir, { recursive: true, filter: (source) => !source.split(sep).includes(".sandtable") });
  const specPath = join(exampleDir, "sandtable.json");
  const spec = JSON.parse(await readFile(specPath, "utf8")) as { name: string; runtime: { portBase: number } };
  spec.name = A0_NETWORK;
  spec.runtime.portBase = A0_PORT_BASE;
  await writeFile(specPath, `${JSON.stringify(spec, null, 2)}\n`);
  return { exampleDir, specPath };
}

// Without an experiment, as `npm run a0` opens it for the suites that run on it, nothing is recorded.
export async function openA0Network(experiment?: string): Promise<A0Network> {
  if (experiment !== undefined && !/^E\d+$/.test(experiment)) throw new Error(`"${experiment}" is not an experiment name`);
  const ctx = qualificationContext(A0_SUITE);
  const { exampleDir, specPath } = await prepare(ctx.workdir, ctx.root);
  const suite = await openSuiteAt(A0_SUITE, specPath);
  const client = suite.daemon.client;
  try {
    const plan = await bringUp(client, PLAN_TIMEOUT);
    if (plan.state !== "done")
      throw new Error(`bringing ${A0_NETWORK} up ended ${plan.state}: ${plan.steps.map((step) => `${step.id} ${step.state}`).join(", ")}`);

    const review = await client.call(appRoutes.review);
    if (review.problems.length > 0)
      throw new Error(`the example cannot be approved: ${review.problems.map((problem) => `${problem.path}: ${problem.message}`).join("; ")}`);
    if (review.approval.state !== "approved") {
      if (review.approval.fingerprint === null) throw new Error(`the example's fingerprint cannot be read: ${review.approval.problem ?? "no reason given"}`);
      await client.call(appRoutes.approve, { body: { fingerprint: review.approval.fingerprint } });
    }
    const app = await waitUntil(
      "the hello app to be served",
      async () => {
        const list = await client.call(appRoutes.list);
        return list.apps.find((item) => item.id === "hello" && item.status === "serving" && item.url !== null);
      },
      { timeoutMs: 5 * MINUTE, intervalMs: 2000 },
    );
    const env = await client.call(coreRoutes.env);
    const unit = (id: string): EnvUnit => {
      const found = env.units.find((item) => item.id === id);
      if (!found) throw new Error(`no unit ${id} in the env. Units: ${env.units.map((item) => item.id).join(", ")}`);
      return found;
    };
    return {
      suite,
      exampleDir,
      env,
      app,
      gateway: (app.url ?? "").replace(/\/$/, ""),
      unit,
      endpoint(id, name) {
        const found = unit(id).endpoints.find((item) => item.name === name);
        if (!found)
          throw new Error(
            `unit ${id} has no endpoint ${name}. It has: ${unit(id)
              .endpoints.map((item) => item.name)
              .join(", ")}`,
          );
        return found;
      },
      async token(user, unitId) {
        return (await client.call(coreRoutes.token, { body: { user, unit: unitId } })).token;
      },
      record: async (finding) => {
        if (experiment === undefined) throw new Error("this network was opened without an experiment, so it records no findings");
        return recordFinding(ctx.root, { ...finding, experiment });
      },
      close: () => suite.close(),
    };
  } catch (error) {
    await suite.close();
    throw error;
  }
}

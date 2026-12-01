import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeMerged, loadStack, render, specOf } from "./fakes.ts";
import { checkMerged } from "./merged.ts";
import { recordOf, type SharedRecord } from "./record.ts";

const stack = await loadStack();
const spec = specOf({
  name: "demo",
  stack: stack.id,
  runtime: { portBase: 21000 },
  units: [
    { id: "global", kind: "sv" },
    { id: "bank-a", kind: "validator" },
  ],
});
const rendered = render(spec, stack, { "bank-a": "a" });
const record = recordOf(rendered) as SharedRecord;

type Services = Record<string, Record<string, unknown>>;

function broken(change: (merged: Record<string, unknown>, services: Services) => void): string[] {
  const merged = fakeMerged(rendered);
  change(merged, merged.services as Services);
  return checkMerged(record, merged, null);
}

function has(problems: string[], text: string): void {
  assert.ok(
    problems.some((problem) => problem.includes(text)),
    `expected a problem containing "${text}", got:\n${problems.join("\n")}`,
  );
}

test("the merged configuration of a rendering follows every rule", () => {
  assert.deepEqual(checkMerged(record, fakeMerged(rendered), null), []);
  assert.deepEqual(checkMerged(record, fakeMerged(rendered), fakeMerged(rendered)), []);
});

test("ports must be on loopback and exactly the rendered ones", () => {
  has(
    broken((_, services) => {
      const ports = services.canton!.ports as Record<string, unknown>[];
      ports[0]!.host_ip = "0.0.0.0";
    }),
    "canton: port 21001 is published on 0.0.0.0, not on 127.0.0.1",
  );
  has(
    broken((_, services) => {
      services.postgres!.ports = [{ host_ip: "127.0.0.1", published: "5432", target: 5432 }];
    }),
    "postgres: 127.0.0.1:5432:5432 is published but was not rendered",
  );
  has(
    broken((_, services) => {
      services.splice!.ports = [];
    }),
    "splice: 127.0.0.1:21012:5012 was rendered but is not published",
  );
});

test("services must be renamed, never restart by themselves, and be only the sv role's", () => {
  has(
    broken((_, services) => {
      services.canton!.container_name = "canton";
    }),
    "canton: the container name is canton, expected st-demo-canton",
  );
  has(
    broken((_, services) => {
      delete services.nginx!.restart;
    }),
    "nginx: the restart policy is upstream's default, expected no",
  );
  has(
    broken((_, services) => {
      services["wallet-web-ui-app-user"] = { container_name: "wallet-web-ui-app-user" };
    }),
    "the service wallet-web-ui-app-user would start",
  );
  has(
    broken((_, services) => {
      delete services["scan-web-ui"];
    }),
    "the service scan-web-ui is missing",
  );
  has(
    broken((merged) => {
      merged.name = "localnet";
    }),
    "the project is named localnet, expected st-demo",
  );
});

test("the include slot must hold this configuration, and both validator roles must be off", () => {
  has(
    broken((_, services) => {
      services.splice!.volumes = [];
    }),
    "splice: /app/app-user/on must be the generated configuration",
  );
  has(
    broken((_, services) => {
      (services.canton!.environment as Record<string, string>).APP_USER_PROFILE = "on";
    }),
    "canton: APP_USER_PROFILE is on, expected off",
  );
});

test("networks and volumes must be the network's own, unlabeled, and unchanged", () => {
  has(
    broken((merged) => {
      merged.networks = { default: { name: "splice-sv_splice-sv-public", external: true } };
    }),
    "the network default is external",
  );
  has(
    broken((merged) => {
      merged.volumes = { postgres: { name: "st-demo_postgres", labels: { "sandtable.network": "demo" } } };
    }),
    "the volume st-demo_postgres carries a Sandtable label",
  );
  const applied = fakeMerged(rendered);
  const merged = fakeMerged(rendered);
  merged.volumes = { postgres: { name: "st-demo_postgres", driver: "other" } };
  has(checkMerged(record, merged, applied), "the definition of a network or volume would change");
});

test("Postgres must accept the connections the units need", () => {
  has(
    broken((_, services) => {
      services.postgres!.command = ["postgres", "-c", "max_connections=100"];
    }),
    "Postgres accepts 100 connections and the units need about 256",
  );
});

test("something that is not a configuration is one problem", () => {
  assert.deepEqual(checkMerged(record, "nonsense", null), ["the merged configuration is not an object"]);
});

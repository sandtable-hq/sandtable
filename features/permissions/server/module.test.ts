import assert from "node:assert/strict";
import { test } from "node:test";
import { cliCommands } from "../shared/cli.ts";
import { AdoptUserRequestSchema, CheckRequestSchema, CreateUserRequestSchema, GrantRequestSchema, RevokeRequestSchema } from "../shared/requests.ts";
import { permissionsRoutes } from "../shared/routes.ts";
import type { PartiesResponse, UsersResponse } from "../shared/types.ts";
import permissions from "./index.ts";
import { harness } from "./testing/harness.ts";

test("the module is named permissions and serves every route once, under /api/permissions", () => {
  assert.equal(permissions.name, "permissions");
  const served = permissions.routes.map((route) => `${route.method} ${route.path}`);
  assert.deepEqual(
    served.sort(),
    Object.values(permissionsRoutes)
      .map((route) => `${route.method} ${route.path}`)
      .sort(),
  );
  assert.equal(new Set(served).size, served.length);
  assert.ok(permissions.routes.every((route) => route.path.startsWith("/api/permissions/")));
  // Routes with a body check it; reads have none.
  for (const route of permissions.routes) assert.equal(route.body === undefined, route.method === "GET", `${route.method} ${route.path}`);
});

test("CLI commands call this feature's routes and have names no other feature uses", () => {
  const names = cliCommands.map((command) => command.name);
  assert.equal(new Set(names).size, names.length);
  for (const command of cliCommands) {
    assert.ok(command.route.path.startsWith("/api/permissions/"), command.name);
    assert.ok(!["parties", "user add", "user list", "party add", "party list"].includes(command.name), `${command.name} is another feature's`);
  }
});

test("request schemas take bodies as the CLI builds them: comma lists, flags as text", () => {
  assert.ok(CreateUserRequestSchema.safeParse({ id: "alice-app", on: "bank-a", rights: "actAs:alice,readAsAnyParty" }).success);
  assert.ok(GrantRequestSchema.safeParse({ user: "alice-app", on: "bank-a", rights: ["read-as:alice::1220ab"] }).success);
  assert.ok(RevokeRequestSchema.safeParse({ user: "alice-app", on: "bank-a", rights: "actAs:alice", confirm: "true" }).success);
  assert.ok(CheckRequestSchema.safeParse({ user: "alice-app", on: "bank-a", ability: "act-as", party: "alice", prove: true }).success);
  assert.ok(AdoptUserRequestSchema.safeParse({ user: "alice-app", on: "bank-a", preview: "false" }).success);

  const bad = GrantRequestSchema.safeParse({ user: "alice-app", on: "bank-a", rights: "actAs:alice,fly" });
  assert.equal(bad.success, false);
  assert.match(bad.error?.issues[0]?.message ?? "", /"fly" is not a right/);
  assert.equal(GrantRequestSchema.safeParse({ user: "Alice App", on: "bank-a", rights: "readAsAnyParty" }).success, false);
  assert.equal(RevokeRequestSchema.safeParse({ user: "a", on: "bank-a", rights: "readAsAnyParty", confirm: "yes" }).success, false);
});

test("users and party access take app: that app's validators and parties, and an app the network lacks is refused", async () => {
  const h = harness();
  // A DEX on bank-b. The snapshot is the harness's own object, which its network answers.
  h.snapshot.apps.push({ id: "dex", title: "DEX", source: { kind: "path", path: "d.json" }, validators: ["bank-b"], parties: [], users: [], dars: [] });
  const call = async (path: string, app: string) => {
    const route = permissions.routes.find((candidate) => candidate.path === path && candidate.method === "GET");
    assert.ok(route);
    return route.handle({ params: {}, body: undefined, query: { app }, signal: new AbortController().signal }, h.ctx);
  };
  const users = (await call(permissionsRoutes.users.path, "dex")) as UsersResponse;
  assert.deepEqual(
    users.units.map((unit) => unit.unit),
    ["bank-b"],
  );
  const parties = (await call(permissionsRoutes.parties.path, "dex")) as PartiesResponse;
  assert.ok(parties.parties.every((party) => party.hostedOn.includes("bank-b")));
  await assert.rejects(call(permissionsRoutes.users.path, "registry"), /no app registry: its apps are dex/);
});

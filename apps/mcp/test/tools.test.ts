import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { discoverCliCommands } from "@sandtable/cli";
import { route, routeAccess, type CliCommand, type Env, type HttpMethod, type NetworkSnapshot, type Plan } from "@sandtable/model";
import {
  ArgumentError,
  CORE_TOOLS,
  asToolText,
  DaemonRefused,
  buildTools,
  commandTool,
  confirmationOf,
  createSandtableServer,
  DOCS_ONLY_INSTRUCTIONS,
  INSTRUCTIONS,
  toolNameOf,
  type AgentClient,
  type Tool,
} from "../src/index.ts";

interface Seen {
  method: HttpMethod;
  path: string;
  body: unknown;
}

function fakeClient(answer: (seen: Seen) => unknown): AgentClient & { seen: Seen[] } {
  const seen: Seen[] = [];
  return {
    project: { root: "/project" },
    seen,
    async call<T>(method: HttpMethod, path: string, body?: unknown): Promise<T> {
      const request = { method, path, body };
      seen.push(request);
      return answer(request) as T;
    },
  };
}

const tool = (name: string): Tool => {
  const found = CORE_TOOLS.find((candidate) => candidate.description.name === name);
  assert.ok(found, name);
  return found;
};

const plan: Plan = {
  id: "plan-7",
  title: "Remove bank-b",
  specRevision: "rev-3",
  createdAt: "2026-12-01T10:00:00Z",
  state: "awaiting-approval",
  steps: [
    {
      id: "stop",
      class: "disruptive",
      title: "Stop bank-b",
      unit: "bank-b",
      interrupts: "bank-b's ledger",
      loses: null,
      state: "awaiting-approval",
      detail: null,
    },
    {
      id: "wipe",
      class: "destructive",
      title: "Delete bank-b's data",
      unit: "bank-b",
      interrupts: null,
      loses: "bank-b's contracts",
      state: "awaiting-approval",
      detail: null,
    },
    { id: "done", class: "safe", title: "Write state", unit: null, interrupts: null, loses: null, state: "pending", detail: null },
  ],
  restart: null,
  memory: null,
  adds: [],
  removes: ["bank-b"],
};

test("tool names: the feature first unless the command starts with it, and only the characters MCP allows", () => {
  assert.equal(toolNameOf("deploy", "deploy dar"), "deploy_dar");
  assert.equal(toolNameOf("network", "add"), "network_add");
  assert.equal(toolNameOf("permissions", "user  create"), "permissions_user_create");
  assert.equal(toolNameOf("x", "a.b c"), "x_a_b_c");
});

test("a feature command becomes a tool whose arguments are read the way the CLI reads them", async () => {
  const command: CliCommand = {
    name: "thing make",
    summary: "Makes a thing",
    route: route("POST", "/api/thing/:unit/make"),
    arguments: [
      { name: "unit", description: "The unit", required: true, in: "path" },
      { name: "tags", description: "Tags", required: false, in: "query", variadic: true },
      { name: "dar", description: "The DAR", required: false, in: "body", kind: "file" },
      { name: "on", description: "Validators", required: false, in: "body", kind: "list" },
      { name: "args", description: "Arguments", required: false, in: "body", kind: "json" },
      { name: "flag", description: "A flag", required: false, in: "body", kind: "boolean" },
      { name: "loose", description: "Anything", required: false, in: "body" },
    ],
  };
  const made = commandTool("thing", command);
  assert.equal(made.description.name, "thing_make");
  assert.equal(made.access, "change");
  assert.deepEqual(made.description.inputSchema["required"], ["unit"]);
  assert.deepEqual((made.description.inputSchema["properties"] as Record<string, unknown>)["tags"], {
    type: "array",
    items: { type: "string" },
    description: "Tags.",
  });

  const client = fakeClient(() => ({ ok: true }));
  await made.run({ unit: "bank a", tags: ["x", "y"], dar: "dars/app.dar", on: "bank-a, bank-b", args: '{"n":1}', flag: "true", loose: "true" }, client);
  assert.deepEqual(client.seen[0], {
    method: "POST",
    path: "/api/thing/bank%20a/make?tags=x&tags=y",
    body: { dar: "/project/dars/app.dar", on: ["bank-a", "bank-b"], args: { n: 1 }, flag: true, loose: true },
  });
  await assert.rejects(made.run({}, client), (error: unknown) => error instanceof ArgumentError && /needs unit/.test(error.message));
  await assert.rejects(made.run({ unit: "u", colour: "red" }, client), /takes no colour/);
  await assert.rejects(made.run({ unit: "u", flag: "maybe" }, client), /true or false/);

  const reading = commandTool("thing", { name: "things", summary: "Lists things", route: route("GET", "/api/thing"), arguments: [] });
  assert.equal(reading.access, "read");
  assert.equal(reading.description.annotations?.readOnlyHint, true);
});

test("a feature tool names its arguments where the CLI's text names a flag", () => {
  const names = new Set(["unit", "confirm", "vetAllPackages"]);
  assert.equal(asToolText("Without --unit, asks every participant", names), "Without unit, asks every participant");
  assert.equal(asToolText("With --confirm true, revoke them", names), "With confirm true, revoke them");
  assert.equal(asToolText("--vetAllPackages=false uploads without vetting", names), "vetAllPackages false uploads without vetting");
  assert.equal(asToolText("as --root does", names), "as --root does", "a flag the tool does not take stays as it is");
  const command: CliCommand = {
    name: "acs",
    summary: "List active contracts. Without --offset, at the ledger end",
    route: { method: "GET", path: "/api/ledger/acs" },
    arguments: [{ name: "offset", description: "Read at this offset, as --offset does on the CLI", required: false, in: "query" }],
  };
  const tool = commandTool("ledger", command).description;
  assert.match(tool.description, /Without offset, at the ledger end/);
  assert.match(JSON.stringify(tool.inputSchema), /as offset does on the CLI/);
});

test("every feature command an agent may call that changes something says whether it is destructive, as the tool's hint", async () => {
  const features = await discoverCliCommands(join(import.meta.dirname, "..", "..", "..", "features"));
  const tools = new Map(buildTools(features).map((tool) => [tool.description.name, tool]));
  for (const { feature, commands } of features)
    for (const command of commands) {
      const access = routeAccess(command.route);
      if (access !== "change") continue;
      assert.equal(typeof command.destructive, "boolean", `${feature}: \`sandtable ${command.name}\` says whether it is destructive`);
      const hint = tools.get(toolNameOf(feature, command.name))?.description.annotations?.destructiveHint;
      assert.equal(hint, command.destructive, `${toolNameOf(feature, command.name)} carries it`);
    }
});

test("an integer argument is a whole number, given as a number or as its digits", async () => {
  const command: CliCommand = {
    name: "page",
    summary: "A page",
    route: { method: "POST", path: "/api/things/page" },
    arguments: [{ name: "limit", description: "How many", required: false, in: "body", kind: "integer" }],
  };
  const tool = commandTool("ledger", command);
  assert.deepEqual((tool.description.inputSchema as { properties: Record<string, unknown> }).properties["limit"], {
    type: "integer",
    description: "How many.",
  });
  const client = fakeClient(() => ({}));
  await tool.run({ limit: 5 }, client);
  await tool.run({ limit: "7" }, client);
  assert.deepEqual(
    client.seen.map((request) => request.body),
    [{ limit: 5 }, { limit: 7 }],
  );
  await assert.rejects(tool.run({ limit: "five" }, client), /limit must be a whole number/);
});

test("every core tool's arguments are described", () => {
  for (const tool of CORE_TOOLS) {
    const properties = (tool.description.inputSchema as { properties?: Record<string, { description?: string }> }).properties ?? {};
    for (const [name, schema] of Object.entries(properties)) assert.ok((schema.description ?? "") !== "", `${tool.description.name}.${name} has a description`);
  }
});

test("routes for the session only are never tools, and two tools with one name stop the server", () => {
  const tools = buildTools([
    { feature: "keys", commands: [{ name: "keys", summary: "Lists keys", route: route("GET", "/api/keys", "session"), arguments: [] }] },
    { feature: "notes", commands: [{ name: "notes", summary: "Lists notes", route: route("GET", "/api/notes"), arguments: [] }] },
  ]);
  assert.ok(!tools.some((candidate) => candidate.description.name.startsWith("keys")));
  assert.ok(tools.some((candidate) => candidate.description.name === "notes"));
  assert.throws(
    () => buildTools([{ feature: "network", commands: [{ name: "status", summary: "x", route: route("GET", "/api/network/x"), arguments: [] }] }]),
    /two tools are named network_status/,
  );
});

test("approve_plan states what the steps interrupt and lose, and approves only with the code for those steps of that revision", async () => {
  const client = fakeClient((seen) => (seen.method === "GET" ? plan : { ...plan, state: "running" }));
  const approve = tool("approve_plan");
  const first = await approve.run({ plan: "plan-7" }, client);
  assert.ok("text" in first);
  assert.match(first.text, /- stop \(disruptive\): Stop bank-b\.\n {2}Interrupts: bank-b's ledger\./);
  assert.match(first.text, /- wipe \(destructive\): Delete bank-b's data\.\n {2}Loses: bank-b's contracts\. This cannot be undone\./);
  assert.match(first.text, /Nothing is approved yet/);
  const code = confirmationOf(plan, ["stop", "wipe"]);
  assert.ok(first.text.includes(code));
  assert.ok(client.seen.every((seen) => seen.method === "GET"));

  // A code for other steps approves nothing.
  const other = await approve.run({ plan: "plan-7", steps: ["stop"], confirmation: code }, client);
  assert.ok("text" in other && /does not match/.test(other.text));
  assert.ok(client.seen.every((seen) => seen.method === "GET"));

  const done = await approve.run({ plan: "plan-7", confirmation: code }, client);
  assert.ok("text" in done && done.text.startsWith("Approved stop, wipe."));
  assert.deepEqual(client.seen.at(-1), { method: "POST", path: "/api/plans/plan-7/approve", body: { specRevision: "rev-3", steps: ["stop", "wipe"] } });
  await assert.rejects(approve.run({ plan: "plan-7", steps: ["done"] }, client), /does not wait for approval/);
});

test("change_network makes its changes against the current revision unless told one", async () => {
  const client = fakeClient((seen) => (seen.method === "GET" ? { specRevision: "rev-9" } : plan));
  const answer = await tool("change_network").run({ changes: [{ op: "remove-unit", id: "bank-b" }] }, client);
  assert.deepEqual(client.seen[1], {
    method: "POST",
    path: "/api/network/changes",
    body: { baseRevision: "rev-9", changes: [{ op: "remove-unit", id: "bank-b" }] },
  });
  assert.ok("text" in answer && /waits for approval of stop, wipe/.test(answer.text));
  await assert.rejects(tool("change_network").run({ changes: [{ op: "fly", id: "x" }] }, client), ArgumentError);
});

const env = {
  version: 1,
  network: "demo",
  audience: "https://canton.network.global",
  units: [
    {
      id: "bank-a",
      kind: "validator",
      endpoints: [{ name: "json-api", address: "http://127.0.0.1:20175", protocol: "http", auth: "token" }],
      parties: { alice: "alice::1220aa" },
      users: ["alice-app"],
      adminToken: "eyJ.admin",
    },
  ],
};

test("network_env answers the contract as JSON, or as the dotenv file and shell lines the CLI writes", async () => {
  const client = fakeClient(() => env);
  assert.deepEqual(await tool("network_env").run({}, client), { json: env });
  // The public contract: an agent that may only read gets no admin token.
  assert.equal(client.seen[0]?.path, "/api/env/public");
  assert.equal(tool("network_env").access, "read");
  assert.deepEqual(await tool("network_env").run({ format: "json" }, client), { json: env });
  const dotenv = await tool("network_env").run({ format: "dotenv" }, client);
  assert.ok("text" in dotenv);
  assert.match(dotenv.text, /^SANDTABLE_BANK_A_JSON_API=http:\/\/127\.0\.0\.1:20175$/m);
  assert.match(dotenv.text, /^SANDTABLE_BANK_A_PARTY_ALICE=alice::1220aa$/m);
  assert.doesNotMatch(dotenv.text, /ADMIN_TOKEN/);
  const shell = await tool("network_env").run({ format: "shell" }, client);
  assert.ok("text" in shell && /^export SANDTABLE_NETWORK=demo$/m.test(shell.text));
  await assert.rejects(tool("network_env").run({ format: "yaml" }, client), ArgumentError);
  await assert.rejects(
    tool("network_env").run(
      { format: "dotenv" },
      fakeClient(() => ({ network: "demo", units: [] })),
    ),
    /not version 1/,
  );
});

test("network_status and network_env take app: that app's validators and its part of the contract", async () => {
  const withApps = {
    ...env,
    units: [...env.units, { ...env.units[0], id: "issuer", parties: { admin: "admin::1220cc" }, users: [] }],
    apps: [{ id: "registry", title: "Token registry", validators: ["issuer"], parties: { admin: "admin::1220cc" }, users: [] }],
  };
  const narrowed = await tool("network_env").run(
    { app: "registry" },
    fakeClient(() => withApps),
  );
  assert.ok("json" in narrowed);
  assert.deepEqual(
    (narrowed.json as Env).units.map((unit) => unit.id),
    ["issuer"],
  );
  const dotenv = await tool("network_env").run(
    { app: "registry", format: "dotenv" },
    fakeClient(() => withApps),
  );
  assert.ok("text" in dotenv && /^SANDTABLE_APP_REGISTRY_PARTY_ADMIN=admin::1220cc$/m.test(dotenv.text) && !dotenv.text.includes("BANK_A"));
  await assert.rejects(
    tool("network_env").run(
      { app: "dex" },
      fakeClient(() => withApps),
    ),
    /no app dex: its apps are registry/,
  );

  const snapshot = {
    name: "demo",
    instanceId: "nw-1",
    layout: "shared",
    specRevision: "r",
    appliedSpecRevision: "r",
    observedAt: "2026-12-02T00:00:00Z",
    hosts: [],
    units: [{ id: "global" }, { id: "bank-a" }],
    links: [],
    departed: [],
    memory: null,
    apps: [{ id: "registry", title: "Token registry", source: { kind: "path", path: "r.json" }, validators: ["bank-a"], parties: [], users: [], dars: [] }],
  };
  const status = await tool("network_status").run(
    { app: "registry" },
    fakeClient(() => snapshot),
  );
  assert.ok("json" in status);
  assert.deepEqual(
    (status.json as NetworkSnapshot).units.map((unit) => unit.id),
    ["bank-a"],
  );
  await assert.rejects(
    tool("network_status").run(
      { app: "dex" },
      fakeClient(() => snapshot),
    ),
    ArgumentError,
  );
});

test("mint_token asks the daemon for a token, and only agents that may operate are offered it", async () => {
  const client = fakeClient(() => ({ unit: "bank-a", user: "alice-app", audience: "aud", token: "t" }));
  assert.equal(tool("mint_token").access, "change");
  assert.deepEqual(await tool("mint_token").run({ unit: "bank-a", user: "alice-app" }, client), {
    json: { unit: "bank-a", user: "alice-app", audience: "aud", token: "t" },
  });
  assert.deepEqual(client.seen.at(-1), { method: "POST", path: "/api/tokens", body: { unit: "bank-a", user: "alice-app" } });
  await assert.rejects(tool("mint_token").run({ unit: "bank-a", user: "Alice App" }, client), ArgumentError);
  await assert.rejects(tool("mint_token").run({ unit: "bank-a" }, client), ArgumentError);
});

test("the server offers what the agent's access allows, explains failures, and cuts long answers", async () => {
  let access: "read" | "operate" = "read";
  const client = fakeClient((seen) => {
    if (seen.path === "/api/access") return { kind: "agent", name: "bot", access };
    if (seen.path === "/api/env/public") throw new DaemonRefused(401, "unauthorized", "no", undefined);
    if (seen.path === "/api/plans") return "x".repeat(200_000);
    return {};
  });
  let clock = 0;
  const server = createSandtableServer({ client, tools: CORE_TOOLS, version: "1", now: () => clock });
  const reading = (await server.list()).map((description) => description.name);
  assert.deepEqual(reading, ["network_status", "network_env", "list_plans", "get_plan", "unit_logs"]);
  assert.match(await server.instructions(), /agent bot, with read access/);
  access = "operate";
  clock += 60_000;
  assert.equal((await server.list()).length, CORE_TOOLS.length);

  const refused = await server.call("network_env", {});
  assert.equal(refused.isError, true);
  assert.match(refused.content[0]?.text ?? "", /may have been revoked/);
  const long = await server.call("list_plans", {});
  assert.ok((long.content[0]?.text.length ?? 0) < 100_200);
  assert.match(long.content[0]?.text ?? "", /cut at 100000 characters/);
  const bad = await server.call("get_plan", {});
  assert.equal(bad.isError, true);
  assert.match(bad.content[0]?.text ?? "", /plan/);
  await assert.rejects(server.call("nope", {}), /Unknown tool: nope/);
});

test("a daemon that does not answer in time is reported, not waited for", async () => {
  const { createServer } = await import("node:http");
  const { mkdtemp, mkdir, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { agentClient, DaemonUnavailable } = await import("../src/index.ts");
  const silent = createServer(() => undefined);
  await new Promise<void>((resolveListen) => silent.listen(0, "127.0.0.1", resolveListen));
  const port = (silent.address() as { port: number }).port;
  const root = await mkdtemp(join(tmpdir(), "st-mcp-timeout-"));
  try {
    await mkdir(join(root, ".sandtable", "demo"), { recursive: true });
    await writeFile(
      join(root, ".sandtable", "demo", "daemon.json"),
      JSON.stringify({ pid: process.pid, network: "demo", port, url: `http://127.0.0.1:${port}`, token: "t".repeat(32), startedAt: new Date().toISOString() }),
    );
    const client = agentClient({ root, network: "demo" }, "sta_x");
    await assert.rejects(
      client.call("GET", "/api/network", undefined, { timeoutMs: 200 }),
      (error: unknown) => error instanceof DaemonUnavailable && /did not answer GET \/api\/network/.test(error.message),
    );
  } finally {
    silent.closeAllConnections();
    silent.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("without a client, the server offers the tools it was given and never asks a daemon", async () => {
  const fake: Tool = {
    description: { name: "docs_echo", description: "Echo", inputSchema: { type: "object" } },
    access: "read",
    run: async (args, client) => {
      // A tool that tries the daemon anyway is told why it cannot.
      if (args["daemon"] === true) await client.call("GET", "/api/network");
      return { text: "echo" };
    },
  };
  const server = createSandtableServer({ client: null, tools: [fake], version: "1" });
  assert.equal(await server.instructions(), DOCS_ONLY_INSTRUCTIONS);
  assert.match(DOCS_ONLY_INSTRUCTIONS, /--docs-only/);
  assert.match(DOCS_ONLY_INSTRUCTIONS, /Agents screen/);
  // Deleting a network is the person's: both briefs say which commands to suggest.
  for (const brief of [INSTRUCTIONS, DOCS_ONLY_INSTRUCTIONS]) assert.match(brief, /no tool does it.*sandtable list.*sandtable destroy <folder>.*--orphaned/);
  assert.deepEqual(
    (await server.list()).map((description) => description.name),
    ["docs_echo"],
  );
  assert.equal((await server.call("docs_echo", {})).content[0]?.text, "echo");
  const tried = await server.call("docs_echo", { daemon: true });
  assert.equal(tried.isError, true);
  assert.match(tried.content[0]?.text ?? "", /runs with --docs-only, so it reads no network/);
});

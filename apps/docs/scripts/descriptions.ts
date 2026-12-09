// Words for the reference pages that the code does not carry at run time, in Markdown. The generators fail when
// a route, topic, error code, or spec field has no description here (or, for a route, no single CLI
// command whose summary describes it), and when a description names something that no longer exists.
// Write each for a person using Sandtable: what it does or means, in one or two sentences.

import {
  APP_API_VERSION,
  DEFAULT_PORT_BASE,
  EPHEMERAL_PORT_START,
  MIN_PORT_BASE,
  NETWORK_API_VERSION,
  PORT_BLOCK_SIZE,
  WORKFLOW_API_VERSION,
} from "@sandtable/model";

// Keyed by "<METHOD> <path>". Routes that one feature command calls take that command's summary
// unless they are listed here.
export const ROUTE_DESCRIPTIONS: Readonly<Record<string, string>> = {
  "GET /api/network":
    "The network as observed now: hosts and units with their status, intent, and activity, links, departed units, memory, and the spec revision on disk and applied",
  "GET /api/access":
    "Who the request's token belongs to: your session, or an agent and its access. The MCP server asks it to offer only the tools an agent may call",
  "GET /api/env":
    "The connection contract, version 1, for your application: for every unit its kind, endpoints, party ids by alias, the users the spec seeds on it, and an admin token. The daemon keeps the same in `.sandtable/<network>/env.json`",
  "GET /api/env/public": "The connection contract without its admin tokens: what an agent with read access gets",
  "POST /api/tokens":
    "A Ledger API token for a user on a unit that hosts a participant. The body is `{ unit, user }`, and the answer `{ unit, user, audience, token }`. It hands out that user's rights, so an agent needs operate access. Tokens are signed with upstream's public demo secret",
  "POST /api/network/changes":
    "Writes changes into `sandtable.json` and answers with the plan for the new revision. The body is `{ baseRevision, changes }`, where `baseRevision` is the spec revision the changes were made against",
  "POST /api/plans/from-spec": "Makes a plan from `sandtable.json` as it is on disk, after you edit it by hand. Safe steps start; the rest wait for approval",
  "POST /api/network/destroy":
    "A plan that deletes the network: every container, volume, and Docker network of its Compose projects, and what Sandtable records of it. It waits for an approval that names its step. Your session only: no agent may call it",
  "GET /api/plans": "Every plan, newest first",
  "GET /api/plans/:id": "One plan, with the class and state of each step",
  "POST /api/plans/:id/approve":
    "Approves exactly the named steps, for exactly the named spec revision. The body is `{ specRevision, steps }`. A plan made for an older revision cannot be approved",
  "POST /api/plans/:id/cancel":
    "Cancels a plan. Its changes stay in `sandtable.json`, except a removal: cancelling one puts the units back in the spec, if the spec has not changed since. A removal that has started cannot be cancelled",
  "POST /api/plans/:id/steps/:step/decision":
    "Decides what happens to a step that ended uncertain. The body is `{ specRevision, decision }`, where `decision` is `rerun`, `mark-done`, or `reset`",
  "GET /api/units/:id/logs":
    "A unit's log lines from the hosts it runs in. The query parameter `tail` sets how many lines to read from each host (default 500)",
  "GET /api/events": "The event stream: Server-Sent Events for the network, plans, and every feature topic below",
  "GET /api/deploy/dars/:sha256/types":
    "The main package's templates, interfaces, choices, and the data types they use, read from a DAR Sandtable stored or the spec names. The Submit tab builds its forms from this",
  "GET /api/deploy/packages/:packageId/types": "The same for one package, from whichever stored or spec DAR holds it",
  "POST /api/deploy/submit":
    "Submits one create or exercise command through a validator and waits for the transaction. A committed transaction cannot be undone",
  "GET /api/deploy/watch":
    "Watch mode: whether it is on, whether dpm was found and where, each seed DAR with the Daml project it is built from and what watch mode is doing with it, and the last 20 builds with their trigger, duration, outcome, main package, each validator's answer, and dpm's output when a build failed. Any agent may read it",
  "POST /api/deploy/watch/start":
    "Turns watch mode on: after every change to a seed DAR's Daml sources, Sandtable builds it with your dpm, writes the DAR the spec names, and uploads and vets it on the validators the seed entry names. Refused with `invalid-request` when dpm is not found or no seed DAR has a Daml project. For your session only: it runs a build tool on your machine, so an agent never starts it",
  "POST /api/deploy/watch/build":
    "Builds now, without waiting for a change, while watch mode is on. The body is `{ dar }`, the seed DAR's path as the spec writes it, or empty for every watched one. For your session only",
  "POST /api/deploy/watch/bump":
    "Writes the next patch version into the `daml.yaml` that builds a seed DAR, so a validator takes a changed package. The body is `{ dar, from }`: the seed DAR's path, and optionally the version you expect, so nothing is written if the file says another. Watch mode never does this by itself. For your session only",
  "POST /api/topology/refresh": "Reads party hosting and package vetting from the nodes now, instead of from the cache of the last few seconds",
  "POST /api/wallet/requests/:id/approve":
    "Approves a request that waits on the Wallet screen. For a dApp that asks to connect, the body may be `{ primary }`, the party id of the account it acts and reads as by default; it defaults to the first account. For a transaction the body is `{}`, and approving submits it to the account's validator; a committed transaction cannot be undone. For your session only: an agent never approves",
  "POST /api/wallet/requests/:id/reject":
    "Rejects a request that waits on the Wallet screen. A rejected transaction never runs, and its dApp hears `txChanged` failed with code 4001. For your session only",
  "POST /api/wallet/dapps/:id/settings":
    "Changes a connected dApp's settings. The body is `{ primary?, autoApprove? }`: `primary` is the party id of its new primary account, which the dApp hears as `accountsChanged`; `autoApprove: true` runs the transactions of its origin without asking, until Sandtable stops or it is turned off. For your session only",
  "POST /api/wallet/dapps/:id/disconnect":
    "Ends a dApp's connection to the wallet. Its event stream hears `statusChanged` not connected and closes, and its transactions that still wait end with code 4900. For your session only",
};

// Keyed by topic.
export const TOPIC_DESCRIPTIONS: Readonly<Record<string, string>> = {
  network: "The whole network snapshot, each time it changes, the same as `GET /api/network`. Also sent first when a stream opens",
  plan: "A plan, each time any plan changes. The open plan is also sent when a stream opens",
  env: "The connection contract, the same as `GET /api/env`, each time it changes: after a plan or a step, or when the spec's seed users change. The daemon writes the same to `.sandtable/<network>/env.json`",
  "deploy/dars": "After a DAR upload: the DAR's checksum and the units it went to",
  "deploy/parties": "After a party is allocated: the unit and the party",
  "deploy/users": "After a user is created or given rights through the deploy feature: the unit and the user id",
  "deploy/submissions": "After a command is submitted: the unit, the command id, and the outcome",
  "deploy/watch":
    "Watch mode's status, the same as `GET /api/deploy/watch`, each time it changes: turned on or off, a change seen, a build that starts, uploads, or ends, or a new version in `daml.yaml`",
  "ledger/collectors": "Each unit's update collector status, the same list as `GET /api/ledger/collectors`, when a collector changes state or stores updates",
  "ledger/updates":
    "The updates a live collector stored, as they arrive: `{ unit, instanceId, headers, dropped }`, at most 100 headers per unit, with `dropped` counting the rest. History read while a collector catches up is not sent. The Live view follows it",
  "permissions/users": "After a user is created, its rights change, or it is deleted: the unit and the user id",
  "topology/snapshot": "Party hosting and package vetting, when a read finds something different from the read before it",
  "topology/admin": "Members and topology transactions from the Admin API, when a read finds something different from the read before it",
  "traffic/members": "No data: the daemon took a new sample of every member's traffic, so a screen reads `GET /api/traffic/members` again",
  "wallet/status":
    "The wallet, the same as `GET /api/wallet`, each time it changes: its endpoint starts or fails, a request arrives or is decided, a dApp connects or disconnects, a transaction runs, or the accounts change. Never a token",
};

// Keyed by error code (API_ERROR_CODES in the model).
export const ERROR_DESCRIPTIONS: Readonly<Record<string, string>> = {
  unauthorized:
    "The request has no token, or one this daemon does not accept: not its session token, and not the token of an agent it knows (an agent's token may have been revoked). Retrying does not help: use the token the daemon printed when it started, or connect the agent again",
  forbidden:
    "The token is valid and does not allow this: an agent with read access asked for a change, or the route is for your session only. Retrying does not help",
  "forbidden-origin": "The Host or Origin header is not the daemon's own. Requests from other web pages are refused. Retrying does not help",
  "not-found": "No such route, unit, plan, or object",
  "invalid-request": "The body or the parameters are not valid. `details` lists each problem with its path",
  "stale-revision": "`sandtable.json` changed since the request was made. Read the network or the plan again, and send the request with the new revision",
  busy: "Another operation holds the network",
  "invalid-spec": "The change would make the spec invalid. `details` lists each problem with its path",
  "node-unreachable": "A node did not answer",
  "node-refused": "A node answered and refused or failed the request. `details` carries the node's reason and code",
  internal: "Anything else. The daemon writes it to its log",
};

// Keyed by the field's path in the file: `apps[url].sha256` is the `sha256` field of an app spec named
// by URL, `seed.users[].rights[].actAs` the actAs form of a right. The fields sandtable.json and app
// specs share, such as the seed's entries.
export const SHARED_FIELD_DESCRIPTIONS: Readonly<Record<string, string>> = {
  name: "The network's name. It becomes part of container and database names, which is why it is short",
  stack: "The stack the network runs: the name of a manifest in `stacks/`, without `.json`. The presets name the supported one",
  runtime: "How the network runs",
  "runtime.layout": "Which processes run the units. Only `shared` is built: every Canton node in one process, every Splice app in another, and one Postgres",
  "runtime.portBase": `The first host port. Each unit gets a block of ${PORT_BLOCK_SIZE} ports from here, and the lock records which block each unit has. A multiple of ${PORT_BLOCK_SIZE}, at least ${MIN_PORT_BASE}, and every block below ${EPHEMERAL_PORT_START}. Defaults to ${DEFAULT_PORT_BASE}`,
  seed: "What the network holds once it runs: parties, users, and DARs. Seed only adds: removing an entry deletes nothing on the ledger",
  "seed.parties": "Parties to allocate",
  "seed.parties[].alias":
    "The party's name in the spec, the UI, and the CLI. Its party id differs on every network, and the seed records it. Unique in the spec",
  "seed.parties[].on": "The validator that allocates the party, and so owns it. It hosts the party with `permission`",
  "seed.parties[].permission":
    "How `on` hosts the party: `submission` (submit and confirm for it), `confirmation` (confirm only), or `observation` (see its transactions only). Defaults to `submission`",
  "seed.parties[].alsoOn":
    'Other validators that host the party, each with its permission, such as `{ "bank-b": "confirmation" }`. In an app spec, only the app\'s own validators',
  "seed.parties[].threshold":
    "How many hosts with `submission` or `confirmation` must confirm a transaction for the party. Defaults to 1. Above 1, no host may have `submission`: Canton then refuses the party's submissions",
  "seed.parties[].synchronizer": "The synchronizer to allocate the party on, by unit id. Needed only when the validator is linked to more than one",
  "seed.users": "Ledger users to create, with their rights",
  "seed.users[].id": "The user id. Not `ledger-api-user` or `st-reader`, which Sandtable makes for itself",
  "seed.users[].on": "The validator the user is created on",
  "seed.users[].rights":
    "The user's rights. A party right names an alias hosted on the user's validator: `actAs` and `executeAs` need it hosted there with `submission`, `readAs` with any permission",
  "seed.users[].rights[].actAs": "Act as the party: submit commands as it, and read what it can see",
  "seed.users[].rights[].readAs": "Read what the party can see",
  "seed.users[].rights[].executeAs": "Prepare and execute submissions as the party, without reading",
  "seed.users[].rights[].actAsAnyParty": "Act as any party on the participant",
  "seed.users[].rights[].readAsAnyParty": "Read as any party on the participant",
  "seed.users[].rights[].executeAsAnyParty": "Execute as any party on the participant",
  "seed.users[].rights[].participantAdmin": "Manage users, rights, parties, and packages. It does not let the user act or read as a party",
  "seed.users[].primaryParty": "The party the user acts and reads as by default, as an alias hosted on the user's validator, with any permission",
  "seed.dars": "DARs to upload, and the validators that get each one",
  "seed.dars[path]": "A DAR file of the project",
  "seed.dars[path].sha256": "The sha256 the file must have. When given, `sandtable check`, `sandtable start`, and the seed refuse a file with any other",
  "seed.dars[path].on": "The validators to upload it to",
  "seed.dars[url]":
    "A DAR fetched from a URL, for a spec published on its own. Sandtable downloads it, checks it against its sha256 before it is used, keeps it by checksum, and puts the checked copy in the project's `.sandtable/_downloads/` folder",
  "seed.dars[url].url":
    "Where to fetch the DAR: an https URL, or an http URL on `127.0.0.1`, `localhost`, or `[::1]` for a server of your own. No user name or password",
  "seed.dars[url].sha256": "The sha256 the DAR must have. A download with any other stops `sandtable start` and names both",
  "seed.dars[url].on": "The validators to upload it to",
};

// sandtable.json at sandtable/v2 (PLAN.md v6). Fields it shares with app specs take their words from
// SHARED_FIELD_DESCRIPTIONS unless they are given here.
export const NETWORK_FIELD_DESCRIPTIONS: Readonly<Record<string, string>> = {
  "seed.dars[path].path": "The DAR file, relative to `sandtable.json`. The lock records its checksum and main package",
  apiVersion: `The file's format. Always \`${NETWORK_API_VERSION}\` for a network composed of app specs`,
  synchronizer: "The super validator, whose synchronizer every validator of the network links to. A network has one",
  "synchronizer.id": "The SV unit's id. Every app spec names it in its own `synchronizer`",
  apps: "The app specs the network is composed of, in the order their validators are added",
  "apps[path]": "An app spec on this machine",
  "apps[path].path":
    "The app spec's file, relative to `sandtable.json`, with forward slashes. It may leave the folder with `..`, such as `../registry/sandtable.app.json`, but is never absolute",
  "apps[url]": "An app spec published on its own, fetched by `sandtable start` and `sandtable check`, and checked against its sha256 before it is read",
  "apps[url].url":
    "Where to fetch the app spec: an https URL, or an http URL on `127.0.0.1`, `localhost`, or `[::1]` for a server of your own. No user name or password",
  "apps[url].sha256": "The sha256 the app spec must have. A download with any other stops `sandtable start` and names both",
  validators: "Validators that belong to no app, such as a wallet validator for the people who use the apps",
  "validators[].id":
    "The validator's id, unique across the network spec and every app spec. It names the validator's participant, databases, and party hint, so it cannot be a name upstream uses for its own nodes",
  seed: "What this file seeds on its own validators: parties, users, and DARs. Seed only adds: removing an entry deletes nothing on the ledger",
};

// An app spec, sandtable.app.json at sandtable-app/v1 (PLAN.md v6). The seed's entries take their
// words from SHARED_FIELD_DESCRIPTIONS.
export const APP_FIELD_DESCRIPTIONS: Readonly<Record<string, string>> = {
  "seed.dars[path].path":
    "The DAR file, relative to this app spec, such as `./dars/app.dar` or `../build/app.dar`, as the app spec's workflow paths are, so an app's folder keeps working wherever the network spec names it from. The lock records its checksum and main package",
  apiVersion: `The file's format. Always \`${APP_API_VERSION}\``,
  app: "The app's id, unique among the network's apps. Sandtable shows the app under it",
  title: "The app's name in Sandtable. Defaults to the id",
  synchronizer: "The synchronizer the app targets, by the id the network spec gives it. It must be the network's: a network has one",
  validators: "The validators that run the app. Each belongs to this app only, and an app has at least one",
  "validators[].id":
    "The validator's id, unique across the network spec and every app spec. It names the validator's participant, databases, and party hint, so it cannot be a name upstream uses for its own nodes",
  seed: "What the app seeds on its own validators: parties, users, and DARs. A DAR's path is relative to this file. In an app spec named by URL, DARs are named by URL",
  workflows:
    "The app's workflow specs (`sandtable-workflow/v1`), each the designed steps of one workflow, such as a delivery versus payment, which the Workflows screen draws. See [Workflow spec fields](workflow-spec-fields.md)",
  "workflows[path]": "A workflow spec in the app's own folder",
  "workflows[path].path":
    "The workflow spec's file, relative to this file, with forward slashes, such as `./workflows/dvp.json`. It is never absolute, and the list names it once",
  "workflows[url]":
    "A workflow spec published on its own, with the sha256 it must have. An app spec named by URL names its workflow specs this way. Sandtable does not download workflow specs yet, so it reports one listed by URL instead of reading it",
  "workflows[url].url":
    "Where to fetch the workflow spec: an https URL, or an http URL on `127.0.0.1`, `localhost`, or `[::1]` for a server of your own. No user name or password",
  "workflows[url].sha256": "The sha256 the workflow spec must have",
};

// A workflow spec at sandtable-workflow/v1 (milestone W). Most are written by agents, so each field
// says exactly what it holds and how it is checked.
const exercise = (at: string, what: string): Record<string, string> => ({
  [at]: `${what}: a choice, on a template's contract or through an interface. Name exactly one of \`template\` and \`interface\``,
  [`${at}.template`]: "The template whose contract the choice is exercised on, by package name. Checked against the network's DARs",
  [`${at}.interface`]:
    "The interface the choice is exercised through, by package name. A step named by interface matches any template that implements it, such as every registry's allocation. Checked against the network's DARs",
  [`${at}.choice`]: "The choice's name, as the DAR declares it on that template or interface",
});
const conditions = (at: string, what: string): Record<string, string> => ({
  [at]: `Conditions a transaction meets to be ${what}, all of them. They tell apart steps that take the same action, such as a burn and a transfer that both exercise TransferFactory_Transfer and differ only in the receiver. Sandtable reads them when it matches transactions to steps`,
  [`${at}[].field`]: "The field, through records, such as transfer.receiver.id",
  [`${at}[].in`]:
    "Where the field is read: `argument`, the choice's argument, which an exercise reads by default; or `contract`, the contract the choice is exercised on, or the one a create creates, which a create reads by default",
  [`${at}[].equals`]:
    "The value the field must have, as the JSON Ledger API writes it: Text, Party, Int64, and Numeric as strings, Bool as true or false, and an Optional's None as null. Give this or oneOf",
  [`${at}[].oneOf`]: "Values the field may have, any one of them, written as for equals",
});
const disclosed = (at: string): Record<string, string> => ({
  [at]: "Contracts the command takes in disclosed, which the acting party could not read itself, each with the app whose API hands it out",
  [`${at}[].contract`]: "What the contract is, in a few words, such as AllocationFactory",
  [`${at}[].from`]: "The app whose API serves it, by the id its app spec gives it, such as cash-registry. It must be an app of the network",
});

export const WORKFLOW_FIELD_DESCRIPTIONS: Readonly<Record<string, string>> = {
  apiVersion: `The file's format. Always \`${WORKFLOW_API_VERSION}\``,
  id: "The workflow's id, unique among the workflows its app lists. The Workflows screen's address names it",
  title: "The workflow's name, as the Workflows screen shows it",
  summary: "What the workflow is for, in one or two sentences, shown under its title",
  roles:
    "The roles parties play, such as the buyer and the seller, in the order they take their colors on the board. A role names no party: each run binds it to the party that acted",
  "roles[].id": "The role's id, which steps name as their actor and in visibleTo",
  "roles[].title": "The role's name on the board, such as Buyer",
  "roles[].party": "Pins the role to one party, by an alias the network seeds, for a role that is always the same party, such as a venue's operator",
  runs: "How Sandtable groups transactions into runs of this workflow, after each transaction's workflow id and before contract lineage",
  "runs.keys": "Fields whose value every transaction of one run shares, such as a settlement's reference",
  "runs.keys[].template": "The template whose arguments hold the field, by package name. Name exactly one of `template` and `interface`",
  "runs.keys[].interface": "The interface whose view holds the field, by package name",
  "runs.keys[].field": "The field, through records, such as allocation.settlement.settlementRef.id",
  steps:
    "The steps, each one transaction, and the outcomes where runs end. A run starts at a step that no step names in next; every step must be reachable from one, and every step must still be able to reach an outcome",
  "steps[].id": "The step's id, unique among the workflow's steps and legs. Other steps name it in next",
  "steps[].title": "The step's name on its card, such as Buyer locks USD",
  "steps[].summary": "What the step does and why, in one or two sentences, shown when it is selected",
  "steps[].actor": "The role that submits the step's transaction. Every step that is not an outcome has one",
  "steps[].create": "What the step creates. A step has a create or an exercise, and only one",
  "steps[].create.template": "The template of the contract it creates, by package name. Checked against the network's DARs",
  ...exercise("steps[].exercise", "What the step exercises"),
  "steps[].visibleTo":
    "The roles expected to see the step: its stakeholders and witnesses, the actor included. Every step that is not an outcome has them, and the matrix shows them",
  ...disclosed("steps[].disclosed"),
  "steps[].inside": "The sub-actions of the step's transaction, such as the two legs of a settlement, each with its own witnesses",
  "steps[].inside[].id": "The leg's id, unique among the workflow's steps and legs",
  "steps[].inside[].title": "The leg's name, such as USD leg",
  "steps[].inside[].actor": "The role that acts in the leg. Defaults to the step's actor",
  "steps[].inside[].create": "What the leg creates. A leg has a create or an exercise, and only one",
  "steps[].inside[].create.template": "The template of the contract it creates, by package name",
  ...exercise("steps[].inside[].exercise", "What the leg exercises"),
  "steps[].inside[].visibleTo": "The roles expected to see this leg, which may be fewer than see the whole step",
  ...disclosed("steps[].inside[].disclosed"),
  ...conditions("steps[].inside[].where", "this leg"),
  ...conditions("steps[].where", "this step"),
  "steps[].next": "The steps that can come after this one, by id. Every step that is not an outcome names at least one",
  "steps[].outcome":
    "Makes the step an outcome, where a run ends: `success` when the run did what the workflow is for, `other` when it ended another way, such as a release. An outcome has no actor, action, visibleTo, or next",
  "steps[].reachedBy": "For an outcome: the transactions or the deadline that reach it, shown in its details",
  "steps[].reachedBy[].actor": "The role that submits the transaction",
  ...exercise("steps[].reachedBy[].exercise", "The choice that reaches the outcome"),
  "steps[].reachedBy[].deadline":
    "A deadline that reaches the outcome when it passes, in a few words, such as settleBefore passes. Give it instead of an actor and an exercise",
};

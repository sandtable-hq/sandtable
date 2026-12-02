// Words for the reference pages that the code does not carry at run time, in Markdown. The generators fail when
// a route, topic, error code, or spec field has no description here (or, for a route, no single CLI
// command whose summary describes it), and when a description names something that no longer exists.
// Write each for a person using Sandtable: what it does or means, in one or two sentences.

import { DEFAULT_PORT_BASE, EPHEMERAL_PORT_START, MIN_PORT_BASE, PORT_BLOCK_SIZE, SPEC_API_VERSION } from "@sandtable/model";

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
  "GET /api/apps/examples":
    "The examples you opened or prepared, newest first, from the recent list in your Sandtable home: each one's folder, where it came from, its network, when, whether it is the one this daemon serves, whether its folder is still there, and the command that opens it. For your session only",
  "POST /api/apps/examples/prepare":
    "Takes a folder, a git URL, or a spec URL, as `sandtable open` does: clones it with your git or downloads it into your Sandtable home, downloads and checks the files its spec names by URL, adds it to the recent list, and answers its review and the command that opens it. Starts nothing. For your session only",
  "POST /api/apps/approve":
    "Approves the example as the review showed it. The body is `{ fingerprint }`, the review's fingerprint; if the example changed since, the answer is `stale-revision` and nothing is approved. Records it in `.sandtable/<network>/trust.json`, after which the app gateways serve. For your session only: an agent never approves an example",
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
  "apps/apps":
    "The apps and the approval, the same as `GET /api/apps`, each time they change: a gateway starts or stops, or the example is approved or changes",
  "apps/guide":
    "The guide, the same as `GET /api/apps/guide`, each time it changes: the file changes, a step starts, or a validator receives updates after a step's mark",
  "apps/calls":
    "One ledger call an app made through its gateway, as `GET /api/apps/calls` lists it, as soon as its answer ends: user, validator, method, path, status, duration, a submission's commands, its update id, or the error",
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

// Keyed by the field's path in sandtable.json: `units[validator].connects` is the `connects` field
// of a unit whose kind is validator, `seed.users[].rights[].actAs` the actAs form of a right.
export const SPEC_FIELD_DESCRIPTIONS: Readonly<Record<string, string>> = {
  apiVersion: `The spec's format. Always \`${SPEC_API_VERSION}\``,
  name: "The network's name. It becomes part of container and database names, which is why it is short",
  stack: "The stack the network runs: the name of a manifest in `stacks/`, without `.json`. The presets name the supported one",
  runtime: "How the network runs",
  "runtime.layout": "Which processes run the units. Only `shared` is built: every Canton node in one process, every Splice app in another, and one Postgres",
  "runtime.portBase": `The first host port. Each unit gets a block of ${PORT_BLOCK_SIZE} ports from here, and the lock records which block each unit has. A multiple of ${PORT_BLOCK_SIZE}, at least ${MIN_PORT_BASE}, and every block below ${EPHEMERAL_PORT_START}. Defaults to ${DEFAULT_PORT_BASE}`,
  units: "The network's nodes: exactly one `sv` unit, and any number of validators",
  "units[sv]": "The super validator: the synchronizer's sequencer and mediator, its own participant, and the SV app, Scan, and its own validator app",
  "units[sv].id": "The unit's id. Other fields name the unit by it",
  "units[sv].kind": "Always `sv` in this form",
  "units[validator]": "A validator: one participant and one Splice validator app, with two databases",
  "units[validator].id":
    "The unit's id. It names the validator's participant, databases, and party hint, so it cannot be a name upstream uses for its own nodes",
  "units[validator].kind": "Always `validator` in this form",
  "units[validator].connects": "The synchronizers the validator is linked to, by unit id. Defaults to the sv unit, the only synchronizer for now",
  seed: "What the network holds once it runs: parties, users, and DARs. Seed only adds: removing an entry deletes nothing on the ledger",
  "seed.parties": "Parties to allocate",
  "seed.parties[].alias":
    "The party's name in the spec, the UI, and the CLI. Its party id differs on every network, and the seed records it. Unique in the spec",
  "seed.parties[].on": "The validator that hosts the party",
  "seed.parties[].synchronizer": "The synchronizer to allocate the party on, by unit id. Needed only when the validator is linked to more than one",
  "seed.users": "Ledger users to create, with their rights",
  "seed.users[].id": "The user id. Not `ledger-api-user` or `st-reader`, which Sandtable makes for itself",
  "seed.users[].on": "The validator the user is created on",
  "seed.users[].rights": "The user's rights. A party right names an alias hosted on the same validator",
  "seed.users[].rights[].actAs": "Act as the party: submit commands as it, and read what it can see",
  "seed.users[].rights[].readAs": "Read what the party can see",
  "seed.users[].rights[].executeAs": "Prepare and execute submissions as the party, without reading",
  "seed.users[].rights[].actAsAnyParty": "Act as any party on the participant",
  "seed.users[].rights[].readAsAnyParty": "Read as any party on the participant",
  "seed.users[].rights[].executeAsAnyParty": "Execute as any party on the participant",
  "seed.users[].rights[].participantAdmin": "Manage users, rights, parties, and packages. It does not let the user act or read as a party",
  "seed.users[].primaryParty": "The party the user acts and reads as by default, as an alias hosted on the user's validator",
  "seed.dars": "DARs to upload, and the validators that get each one",
  "seed.dars[path]": "A DAR file of the example",
  "seed.dars[path].path": "The DAR file, relative to `sandtable.json`. The lock records its checksum and main package",
  "seed.dars[path].sha256":
    "The sha256 the file must have. When given, `sandtable check`, `sandtable open`, the review, and the seed refuse a file with any other",
  "seed.dars[path].on": "The validators to upload it to",
  "seed.dars[url]":
    "A DAR fetched from a URL, for a spec published on its own. Sandtable downloads it, checks it against its sha256 before it is used, keeps it by checksum, and puts the checked copy in the example's `.sandtable/_downloads/` folder",
  "seed.dars[url].url":
    "Where to fetch the DAR: an https URL, or an http URL on `127.0.0.1`, `localhost`, or `[::1]` while you write the example. No user name or password",
  "seed.dars[url].sha256": "The sha256 the DAR must have. A download with any other stops `sandtable open` and names both",
  "seed.dars[url].on": "The validators to upload it to",
  apps: "The example's apps. Sandtable serves each app's UI on its own loopback port, the app gateway, and passes its ledger calls to its validators with a token for the user it acts as, once you approve the example. See [Open an example](../apps/open.md)",
  "apps[].id": "The app's id: lowercase letters, digits, and hyphens, starting with a letter, at most 20. Unique among the apps",
  "apps[].title": "The app's name in Sandtable. Defaults to the id",
  "apps[].ui": "The app's UI: a folder of the example, or a zip archive of its files named by URL",
  "apps[].ui[dir]": "A folder of the example",
  "apps[].ui[dir].dir":
    "The folder of static files to serve, relative to `sandtable.json` and inside its folder. It must hold `index.html`. Point it at built files, not at a project with its dependencies",
  "apps[].ui[archive]":
    "A zip archive of the UI's files, fetched from a URL and unpacked into the example's `.sandtable/_downloads/` folder once it matches its sha256. `index.html` is at the archive's root. An archive holds at most 5,000 files and 256 MiB, and no symbolic link or path outside it",
  "apps[].ui[archive].archive": "The archive",
  "apps[].ui[archive].archive.url":
    "Where to fetch the zip archive: an https URL, or an http URL on `127.0.0.1`, `localhost`, or `[::1]`. No user name or password",
  "apps[].ui[archive].archive.sha256": "The sha256 the archive must have",
  "apps[].on": "The validators whose JSON Ledger API the app reaches, by unit id",
  "apps[].users":
    "The ledger users the app may act as. Each is seeded (`seed.users`) on at least one of the app's validators. The gateway refuses any other user",
  guide: "The example's walkthrough, in Markdown: a file of the example, or one named by URL",
  "guide[path]": "A Markdown file relative to `sandtable.json` and inside its folder",
  "guide[url]": "A Markdown file fetched from a URL, checked against its sha256 before it is shown",
  "guide[url].url": "Where to fetch the guide: an https URL, or an http URL on `127.0.0.1`, `localhost`, or `[::1]`. No user name or password",
  "guide[url].sha256": "The sha256 the guide must have",
};

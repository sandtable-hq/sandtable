# Security

Sandtable is a local development tool. It runs networks with upstream's public demo credentials, and its goal is that nothing outside your own session on your machine can drive it.

> **Danger** Never point Sandtable at anything that holds real value. Database passwords and token secrets are upstream's published defaults, and anyone on your machine can reach the nodes' Admin APIs.

## The daemon

- **Loopback only.** The daemon listens on 127.0.0.1.
- **A session token on every request.** Every `/api` request, the event stream included, needs `Authorization: Bearer <token>`. The token is 32 random bytes, new for each start unless you set `SANDTABLE_SESSION_TOKEN`, and compared in constant time. It reaches the browser only in the address fragment the daemon prints, which browsers never send to a server, and never travels in a query string.
- **The page keeps it for one tab.** The web UI stores the token in session storage for its tab, never in local storage, and removes it from the address bar.
- **Host and Origin are checked.** The Host header must name the daemon, which blocks DNS rebinding. An Origin, when present, must be the daemon's own or the development origin you allowed with `--dev-origin`. No CORS headers are ever sent, so a web page from another site cannot call the API.
- **The UI itself needs no token.** The built web app is served without one, because a browser's first load cannot send a header. It holds no secrets.
- **For the CLI**, the daemon writes its port and token to `.sandtable/<network>/daemon.json`, readable by you only, and removes it when it stops.

## The nodes

- **Every endpoint is published on 127.0.0.1**, never on all interfaces.
- **An example is code.** Before anything an example brings is served, Sandtable shows what it brings and you approve it, from the Apps screen or with `sandtable open`; only your session may approve. The approval covers a fingerprint of the spec, every DAR, every UI file, and the guide, kept in `.sandtable/<network>/trust.json`, readable by you only. A change to any of them needs approval again. See [Open an example](../apps/open.md).
- **An app's page never holds a ledger token.** Each app is served on its own loopback port, a separate origin from Sandtable's page and its session token. Its ledger calls go through the app gateway, which adds a token only for a user the app declares, and refuses calls from other web pages, other apps' pages included. The gateway's call log keeps, in memory only, what each call was and how it ended; it never records a token or a command's arguments.
- **The wallet asks you first.** Sandtable's [wallet](../apps/wallet.md) listens on its own loopback port and lets in pages from loopback origins only, after checking the Host header. Connecting a dApp, and each transaction it sends, waits for your approval on the Wallet screen, through routes for your session only; a switch per dApp runs its transactions without asking, until Sandtable stops. A dApp gets a session token of the wallet's own, never a ledger token, bound to the origin that connected and kept only in memory, as a hash. The dApp SDK sends that session token in the event stream's query string, because a browser's EventSource cannot set headers; Sandtable never logs a URL. Its reads through `ledgerApi` are reads only.
- **A guide is text.** Sandtable reads an example's guide only from a regular file inside the example's folder, never through a symbolic link, and shows it from its parsed Markdown: HTML in it is never interpreted. Its links open Sandtable's own screens, the example's apps, or web pages in a new tab, and nothing else.
- **The Ledger API needs a token for a user**, signed with upstream LocalNet's settings. The signing secret is upstream's public one, so tokens separate users from each other; they do not keep anyone out. The tokens `sandtable env` and `sandtable token` print, and the Network and Connect screens show, are signed this way. Minting a token for a user (`POST /api/tokens`) needs your session or an agent with operate access.
- **The Admin API of every node has no auth**, as upstream ships it. Anyone on this machine can call it. The UI marks every such endpoint.
- **Sandtable's own calls** each carry a token for an explicit user: `ledger-api-user` for admin calls, `st-reader` for reading every party's updates.

## Agents

- **Agents never get the session token.** Each agent has its own token, with read or operate access, which you create and revoke on the Agents screen or with `sandtable agents`. Agents can never manage agents.
- **Only a hash is kept.** The daemon keeps the SHA-256 of each agent's token in `.sandtable/<network>/agents.json`, readable by you only.
- **Every change is logged.** The daemon's log has a line for every change an agent makes.
- **Tokens limit agents, not your own programs.** Any program running as you can read Sandtable's files, the session token included. See [Agent access and tokens](../agents/access.md#limits).

## Files on disk

- **State is local and ignored.** Everything under `.sandtable/` is Sandtable's own, and it writes a `.gitignore` there so nothing in it is committed.
- **Secrets are owner-only.** The network's state folder, `.sandtable/<network>/`, is readable by you only: its state with the onboarding secrets, the generated overlay, the merged Compose configuration, `daemon.json`, and `env.json` with its admin tokens. A file `sandtable env --out` writes is readable by you only too; keep it out of git. Secrets reach the Splice process as variables, and are never written into plans.
- **Commit the spec and the lock.** `sandtable.json` and `sandtable.lock.json` hold no secrets.

## A spec is code

A spec names DARs to upload to your nodes. Treat a spec from someone else as you would their code: read it before you plan it. A plan lists every step before anything that interrupts or deletes runs.

## Data you can lose

Only a step you approved deletes data: removing a validator drops its databases, with its ledger data and keys. The approval names that exact step and the spec revision, and is written to the journal. Removing data from outside Sandtable, such as `docker compose down --volumes` or deleting Docker volumes, is not guarded.

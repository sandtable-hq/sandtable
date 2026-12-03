# Security

Sandtable is a local development tool that runs networks with upstream's public demo credentials. It aims to let only your own session on your machine drive it.

> **Danger** Never point Sandtable at anything that holds real value. Database passwords and token secrets are upstream's published defaults, and anyone on your machine can reach the nodes' Admin APIs.

## The daemon

- **Loopback only.** The daemon listens on 127.0.0.1.
- **A session token on every request.** Every `/api` request, the event stream included, needs `Authorization: Bearer <token>`. The token is 32 random bytes, new for each start unless you set `SANDTABLE_SESSION_TOKEN`, and the daemon compares it in constant time. The token reaches the browser only in the address fragment the daemon prints. Browsers never send that fragment to a server, and the token never travels in a query string.
- **The page keeps it for one tab.** The web UI stores the token in session storage for its tab, never in local storage, and removes it from the address bar.
- **Host and Origin are checked.** The Host header must name the daemon, which blocks DNS rebinding. An Origin, when present, must be the daemon's own or the development origin you allowed with `--dev-origin`. The daemon never sends CORS headers, so a web page from another site cannot call the API.
- **The UI itself needs no token.** The daemon serves the built web app without one, because a browser's first load cannot send a header, and the app itself holds no secrets.
- **For the CLI**, the daemon writes its port and token to `.sandtable/<network>/daemon.json`, readable by you only, and removes it when it stops.

## The nodes

- **Every endpoint is published on 127.0.0.1**, never on all interfaces.
- **The wallet asks you first.** Sandtable's [wallet](../apps/wallet.md) listens on its own loopback port, checks the Host header, and lets in pages from loopback origins only. Connecting a dApp waits for your approval on the Wallet screen, and so does each transaction the dApp sends. You give those approvals through routes for your session only. A switch per dApp runs its transactions without asking, until Sandtable stops. A dApp gets a session token of the wallet's own, never a ledger token. That token is bound to the origin that connected, and the wallet keeps it only in memory, as a hash. The dApp SDK sends the session token in the event stream's query string, because a browser's EventSource cannot set headers, and Sandtable never logs a URL. What a dApp does through `ledgerApi` is limited to reads.
- **The Ledger API needs a token for a user**, signed with upstream LocalNet's settings. The signing secret is upstream's public one, so tokens separate users from each other but do not keep anyone out. The tokens that `sandtable env` and `sandtable token` print, and that the Network and Connect screens show, are signed this way. Minting a token for a user (`POST /api/tokens`) needs your session or an agent with operate access.
- **The Admin API of every node has no auth**, as upstream ships it, so anyone on this machine can call it. The UI marks every such endpoint.
- **Sandtable's own calls** each carry a token for an explicit user, `ledger-api-user` for admin calls and `st-reader` for reading every party's updates.

## Agents

- **Agents never get the session token.** Each agent has its own token, with read or operate access, which you create and revoke on the Agents screen or with `sandtable agents`. No agent can manage agents.
- **Only a hash is kept.** The daemon keeps the SHA-256 of each agent's token in `.sandtable/<network>/agents.json`, readable by you only.
- **Every change is logged.** The daemon's log has a line for every change an agent makes.
- **Tokens limit agents, not your own programs.** Any program running as you can read Sandtable's files, including the session token. See [Agent access and tokens](../agents/access.md#limits).

## Files on disk

- **State is local and ignored.** Everything under `.sandtable/` is Sandtable's own, and it writes a `.gitignore` there so nothing in it is committed.
- **Secrets are owner-only.** The network's state folder, `.sandtable/<network>/`, is readable by you only. It holds the state with the onboarding secrets, the generated overlay, the merged Compose configuration, `daemon.json`, and `env.json` with its admin tokens. A file that `sandtable env --out` writes is also readable by you only, and you should keep it out of git. Secrets reach the Splice process as variables and are never written into plans.
- **Commit the spec and the lock.** `sandtable.json` and `sandtable.lock.json` hold no secrets.

## A spec is code

A spec names DARs to upload to your nodes, so treat a spec from someone else as you would their code, and read it before you plan it. A plan lists every step before anything that interrupts or deletes runs.

A DAR the spec names by URL carries its sha256. `sandtable start` and `sandtable check` fetch it over https, or over http from this machine only, and refuse it before anything uses it if its sha256 differs. See [Seed](../concepts/seed.md#dars).

Sandtable serves no app's UI and runs no app's backend. Your app's UI and backend run as your own programs, with the tokens you give them. See [Connect your app](../apps/connect.md).

## Data you can lose

Only a step you approved deletes data. Removing a validator is such a step, and it drops the validator's databases along with its ledger data and keys. The approval names that exact step and the spec revision, and it is written to the journal. Sandtable does not guard against removing data from outside it, such as with `docker compose down --volumes` or by deleting Docker volumes.

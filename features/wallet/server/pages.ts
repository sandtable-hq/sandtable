// The wallet's own pages, on its own origin, apart from Sandtable's UI and its session token:
//
// - `/approve#<ticket>`, the CIP-103 `userUrl` the dApp opens in a popup. It shows what waits, and
//   says to approve or reject it on Sandtable's Wallet screen: approving is the person's, through
//   routes for Sandtable's session only, so this page has no button that approves. Once a connection
//   is approved, it hands the session token to the dApp's window the way the dApp SDK listens for
//   one (core/provider-dapp/src/DappAsyncProvider.ts): `postMessage({ type:
//   "SPLICE_WALLET_IDP_AUTH_SUCCESS", token, sessionId }, <the origin that asked to connect>)`. It
//   also answers the SDK's popup handshake (core/wallet-ui-components/src/windows/popup.ts), which
//   posts `{ type: "SPLICE_WALLET_BROADCAST_ORIGIN", origin }` until it gets
//   `{ type: "SPLICE_WALLET_BROADCAST_ORIGIN_ACK", origin }` back (core/types/src/index.ts, whose
//   schema requires the origin). Message types from canton-network/wallet at 69b01e5.
// - `/`, the provider's own userUrl, which only says what the endpoint is.
//
// The script is a file of its own, so the pages' Content-Security-Policy allows no inline script. It
// writes text only, never HTML.

import { APPROVE_SCRIPT_PATH, RPC_PATH, TICKET_PATH } from "../shared/protocol.ts";

export const PAGE_HEADERS: Readonly<Record<string, string>> = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

const STYLE = `:root{color-scheme:light dark;font:15px/1.5 system-ui,sans-serif;color:#1f2933;background:#fff}
@media(prefers-color-scheme:dark){:root{color:#e4e9ef;background:#0f1720}.muted{color:#9aa5b1!important}code,.box{background:#1b2531!important}}
body{max-width:30rem;margin:0 auto;padding:1.5rem 1rem}h1{font-size:1.15rem;font-weight:600;margin:0 0 .5rem}
p{margin:.5rem 0}.muted{color:#52606d;font-size:.9rem}code{font-size:.85em;background:#f0f2f5;padding:.1em .3em;border-radius:3px;word-break:break-all}
.box{background:#f5f7fa;border-radius:6px;padding:.6rem .8rem;margin:.75rem 0}ul{margin:.25rem 0;padding-left:1.1rem}li{margin:.2rem 0}`;

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>${STYLE}</style></head>
<body>${body}</body>
</html>
`;
}

export const APPROVE_PAGE = page(
  "Sandtable wallet",
  `<h1 id="title">Sandtable wallet</h1>
<p id="text">Reading the request…</p>
<div id="details" class="box" hidden></div>
<p id="hint" class="muted">Sandtable's wallet is local: it acts as the parties your spec seeds, and runs nothing until you approve it on Sandtable's Wallet screen.</p>
<script src="${APPROVE_SCRIPT_PATH}"></script>`,
);

export const HOME_PAGE = page(
  "Sandtable wallet",
  `<h1>Sandtable wallet</h1>
<p>This is Sandtable's CIP-103 wallet for the dApps you test on your local network. Give a dApp <code>${RPC_PATH}</code> on this address as a remote wallet's RPC URL.</p>
<p class="muted">Connections and transactions wait for you on Sandtable's Wallet screen.</p>`,
);

// Plain JavaScript for the browser. Kept to what every current browser runs without a build.
export const APPROVE_SCRIPT = `"use strict";
(function () {
  var ticket = location.hash.slice(1);
  if (ticket !== "") history.replaceState(null, "", location.pathname);
  var title = document.getElementById("title");
  var text = document.getElementById("text");
  var details = document.getElementById("details");
  var hint = document.getElementById("hint");

  // The dApp SDK's popup handshake: answer the window that opened this one, from its own origin.
  window.addEventListener("message", function (event) {
    var data = event.data;
    if (!data || typeof data !== "object" || data.type !== "SPLICE_WALLET_BROADCAST_ORIGIN") return;
    if (!window.opener || event.source !== window.opener || data.origin !== event.origin) return;
    window.opener.postMessage({ type: "SPLICE_WALLET_BROADCAST_ORIGIN_ACK", origin: location.origin }, event.origin);
  });

  function show(heading, body, lines) {
    title.textContent = heading;
    text.textContent = body;
    details.replaceChildren();
    if (lines && lines.length > 0) {
      var list = document.createElement("ul");
      lines.forEach(function (line) {
        var item = document.createElement("li");
        item.textContent = line;
        list.appendChild(item);
      });
      details.appendChild(list);
      details.hidden = false;
    } else {
      details.hidden = true;
    }
  }

  function closeSoon(ms) {
    hint.textContent = "This window closes by itself.";
    setTimeout(function () { window.close(); }, ms);
  }

  function commandLine(command) {
    if (command.kind === "create") return "Create " + command.templateId;
    var on = command.contractId ? " on " + command.contractId.slice(0, 16) + "…" : "";
    if (command.kind === "exercise") return "Exercise " + command.choice + " of " + command.templateId + on;
    if (command.kind === "create-and-exercise") return "Create " + command.templateId + " and exercise " + command.choice;
    return "Exercise " + command.choice + " of " + command.templateId + " by key";
  }

  function txLines(answer) {
    var lines = ["As " + answer.account.alias + " (" + answer.account.user + " on " + answer.account.unit + ")"];
    answer.commands.forEach(function (command) { lines.push(commandLine(command)); });
    return lines;
  }

  function from(answer) {
    return answer.origin ? answer.origin : "a client without an origin";
  }

  // The first ask answers at once; later ones wait for a change.
  function ask(wait) {
    return fetch(${JSON.stringify(TICKET_PATH)}, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ticket: ticket, wait: wait, handOver: Boolean(window.opener) }),
      cache: "no-store",
    }).then(function (response) {
      if (!response.ok) throw new Error("HTTP " + response.status);
      return response.json();
    });
  }

  // True when the answer is final.
  function render(answer) {
    if (answer.kind === "unknown") {
      show("Nothing to approve here", answer.message);
      return true;
    }
    if (answer.kind === "connect") {
      if (answer.state === "waiting") {
        show("Approve the connection in Sandtable", from(answer) + " asks to connect to Sandtable's wallet. Approve or reject it on Sandtable's Wallet screen, in the tab where Sandtable is open.");
        return false;
      }
      if (answer.state === "approved") {
        if (answer.token && answer.origin && window.opener) {
          window.opener.postMessage({ type: "SPLICE_WALLET_IDP_AUTH_SUCCESS", token: answer.token, sessionId: answer.sessionId }, answer.origin);
          show("Connected", from(answer) + " is connected to Sandtable's wallet.");
          closeSoon(1500);
        } else if (!window.opener) {
          show("Approved", "The connection is approved. The window the dApp opened passes it on to the dApp; this page is not that window.");
        } else if (answer.token) {
          show("Approved", "The connection is approved, and this client has no web origin to pass it to.");
        } else {
          show("Connected", "The connection was handed to the dApp already.");
          closeSoon(1500);
        }
        return true;
      }
      show(answer.state === "rejected" ? "Connection rejected" : "Connection expired",
        answer.state === "rejected" ? "You rejected this connection in Sandtable." : "Nobody approved this connection in time.");
      closeSoon(4000);
      return true;
    }
    var lines = txLines(answer);
    if (answer.state === "waiting") {
      show("Approve the transaction in Sandtable", from(answer) + " sent a transaction. Approve or reject it on Sandtable's Wallet screen, in the tab where Sandtable is open.", lines);
      return false;
    }
    if (answer.state === "submitting") {
      show("Submitting", "Approved. Sandtable is submitting it to the validator.", lines);
      return false;
    }
    if (answer.state === "executed") {
      show("Executed", "The transaction is committed: update " + answer.updateId + ".", lines);
      closeSoon(2000);
      return true;
    }
    var why = answer.error ? answer.error.message : "";
    var heading = answer.state === "rejected" ? "Rejected" : answer.state === "expired" ? "Expired" : "Failed";
    show(heading, why, lines);
    closeSoon(6000);
    return true;
  }

  function loop(failures, wait) {
    if (ticket === "") {
      show("Nothing to approve here", "This page shows a request a dApp sent to Sandtable's wallet. Its address carries the request, and this one carries none.");
      return;
    }
    ask(wait).then(function (answer) {
      if (!render(answer)) loop(0, true);
    }, function () {
      show("Sandtable's wallet does not answer", "Is Sandtable still running? This page tries again.");
      setTimeout(function () { loop(failures + 1, false); }, Math.min(10000, 1000 * (failures + 1)));
    });
  }

  loop(0, false);
})();
`;

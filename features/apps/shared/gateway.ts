// What an app's gateway answers that a page or a script reads: its paths, and the words of a
// refusal. Shared so the docs, the CLI, and the screen say the same.

// Every path under this prefix belongs to the gateway, never to the app's files.
export const GATEWAY_PREFIX = "/sandtable/";
export const APP_JSON_PATH = "/sandtable/app.json";
// ANY /sandtable/ledger/<unit>/<user>/<path> is proxied to <unit's JSON Ledger API>/<path>.
export const LEDGER_PREFIX = "/sandtable/ledger/";

export const NOT_APPROVED_MESSAGE = "This example has not been approved yet. Review it in Sandtable's Apps screen, or with `sandtable open`.";

// An app's address on loopback.
export function appUrl(port: number): string {
  return `http://127.0.0.1:${port}/`;
}

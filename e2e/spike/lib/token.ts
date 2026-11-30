// Ledger API tokens for local networks: HS256 signed with upstream's public "unsafe" secret.

import { createHmac } from "node:crypto";

function base64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

export function hs256Token(subject: string, audience: string, secret = "unsafe"): string {
  const unsigned = `${base64url({ alg: "HS256", typ: "JWT" })}.${base64url({ sub: subject, aud: audience })}`;
  return `${unsigned}.${createHmac("sha256", secret).update(unsigned).digest("base64url")}`;
}

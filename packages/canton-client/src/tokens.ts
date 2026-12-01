// Ledger API tokens for local networks (PLAN.md section 6.6). Upstream LocalNet configures every
// participant with `unsafe-jwt-hmac-256`, the secret "unsafe", and a target audience
// (localnet/conf/canton/sv/app-auth.conf and localnet/env/sv-auth-on.env in the pinned upstream
// files). A token is an HS256 JWT whose `sub` is the Ledger API user id. The secret is public, so a
// token separates users from each other and keeps nobody out.

import { createHmac } from "node:crypto";

// The audience upstream LocalNet's env files default to, and the secret its auth configuration uses.
export const LOCALNET_AUDIENCE = "https://canton.network.global";
export const LOCALNET_SECRET = "unsafe";

export interface TokenOptions {
  audience: string;
  secret: string;
}

// Signs a token for one user. The claims are only `sub` and `aud`, as upstream's own console
// script signs them (localnet/docker/console/entrypoint.sh). There is no expiry: LocalNet sets no
// maximum token lifetime.
export function signToken(userId: string, options: TokenOptions = { audience: LOCALNET_AUDIENCE, secret: LOCALNET_SECRET }): string {
  const unsigned = `${base64url({ alg: "HS256", typ: "JWT" })}.${base64url({ sub: userId, aud: options.audience })}`;
  const signature = createHmac("sha256", options.secret).update(unsigned).digest("base64url");
  return `${unsigned}.${signature}`;
}

function base64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

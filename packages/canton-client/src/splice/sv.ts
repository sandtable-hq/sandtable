// The sv unit's SV app, served under /api/sv.

import type { SvAppApi } from "@sandtable/model";
import { protocolError } from "../errors.ts";
import { spliceCall, spliceReady, type SpliceContext } from "./context.ts";

export function svAppApi(ctx: SpliceContext): SvAppApi {
  return { ready: () => spliceReady(ctx), issueOnboardingSecret: () => issueOnboardingSecret(ctx) };
}

// POST /api/sv/v0/devnet/onboard/validator/prepare, no body, no token -> the secret as plain text.
// Available because the SV runs in DevNet mode. Every call issues a new secret, so a caller keeps the
// one it gets (PLAN.md section 7.5). Used this way by the spike (E1, E12) and documented in "Required
// network parameters" on docs.canton.network.
export function issueOnboardingSecret(ctx: SpliceContext): Promise<string> {
  return spliceCall(
    ctx,
    { method: "POST", path: "/v0/devnet/onboard/validator/prepare" },
    {
      decode: (response) => {
        const secret = unquote(response.text.trim());
        if (secret.length === 0 || /\s/.test(secret)) throw protocolError(response.what, "expected the onboarding secret as one token of text");
        return secret;
      },
    },
  );
}

// The spike saw the secret as bare text. A JSON string is accepted too.
function unquote(text: string): string {
  if (!text.startsWith('"')) return text;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "string" ? value.trim() : text;
  } catch {
    return text;
  }
}

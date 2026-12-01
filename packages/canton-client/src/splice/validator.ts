// A validator's Splice validator app, served under /api/validator.

import type { ValidatorAppApi } from "@sandtable/model";
import { object, parseBody, string } from "../wire.ts";
import { spliceCall, spliceReady, type SpliceContext } from "./context.ts";

export function validatorAppApi(ctx: SpliceContext): ValidatorAppApi {
  return { ready: () => spliceReady(ctx), operatorParty: () => operatorParty(ctx) };
}

// GET /api/validator/v0/validator-user -> { party_id, user_name, featured }.
//
// Unstable: this endpoint is in the validator app's internal API (validator-internal.yaml, tag
// validator_public, operationId getValidatorUserInfo, no security), which may change without notice.
// No external Splice API names the validator's own party. Found in the validator app's OpenAPI
// document on docs.canton.network. Not yet called on a live network. The lifecycle qualification
// suite covers it, since every validator join records this party.
export function operatorParty(ctx: SpliceContext): Promise<string> {
  return spliceCall(
    ctx,
    { method: "GET", path: "/v0/validator-user" },
    { decode: (response) => string(object(parseBody(response), response.what), "party_id", response.what) },
  );
}

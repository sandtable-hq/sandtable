// The sv unit's Scan app, served under /api/scan. Public endpoints of its external API.

import type { ScanApi } from "@sandtable/model";
import { allPages } from "../paging.ts";
import { list, object, optionalInteger, parseBody, string } from "../wire.ts";
import { spliceCall, spliceReady, type SpliceContext } from "./context.ts";

export function scanApi(ctx: SpliceContext): ScanApi {
  return { ready: () => spliceReady(ctx), validatorLicenses: () => validatorLicenses(ctx) };
}

// GET /api/scan/v0/admin/validator/licenses?limit=1000[&after=<token>]
//   -> { validator_licenses: [Contract], next_page_token }.
// Tagged external in scan.yaml. Each contract is a Splice.ValidatorLicense:ValidatorLicense, whose
// payload names the validator party in `validator`. Sorted newest first. A removed validator keeps
// its license, and adding the same id again adds a second one (spike, F16).
export function validatorLicenses(ctx: SpliceContext): Promise<{ validatorParty: string; contractId: string }[]> {
  return allPages("GET /api/scan/v0/admin/validator/licenses", (after) =>
    spliceCall(
      ctx,
      {
        method: "GET",
        path: "/v0/admin/validator/licenses",
        query:
          after === null
            ? [["limit", "1000"]]
            : [
                ["limit", "1000"],
                ["after", after],
              ],
      },
      {
        decode: (response) => {
          const where = response.what;
          const body = object(parseBody(response), where);
          const items = list(body, "validator_licenses", where).map((entry) => {
            const contract = object(entry, where);
            return { validatorParty: string(object(contract.payload, where), "validator", where), contractId: string(contract, "contract_id", where) };
          });
          const next = optionalInteger(body, "next_page_token", where);
          return { items, next: next === null ? null : String(next) };
        },
      },
    ),
  );
}

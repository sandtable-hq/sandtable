// The permissions screen under the app filter (PLAN.md v6, phase A8): what the selected apps keep of
// the users and the parties. Pure, so it is tested without a browser.

import type { AppFilter } from "@sandtable/model";
import type { PartiesResponse, UsersResponse } from "./types.ts";

// The validators of the selected apps, with their users: those the app specs declare, and any other
// on those validators.
export function usersOfApps(data: UsersResponse, filter: Pick<AppFilter, "showsUnit" | "showsUser">): UsersResponse {
  return {
    ...data,
    units: data.units
      .filter((unit) => filter.showsUnit(unit.unit))
      .map((unit) => (unit.status === "ok" ? { ...unit, users: unit.users.filter((user) => filter.showsUser(user.id, unit.unit)) } : unit)),
  };
}

// The parties the selected apps' specs declare, or their validators host.
export function partiesOfApps(data: PartiesResponse, filter: Pick<AppFilter, "showsParty" | "showsUnit">): PartiesResponse {
  return {
    ...data,
    parties: data.parties.filter((party) => filter.showsParty(party.id, party.hostedOn)),
    unknown: data.unknown.filter((item) => filter.showsUnit(item.unit)),
  };
}

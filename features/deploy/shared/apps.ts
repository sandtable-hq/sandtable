// The Deploy screen under the app filter (PLAN.md v6, phase A8): what the selected apps keep of the
// DARs, the parties, and the users. Pure, so it is tested without a browser.

import type { AppFilter } from "@sandtable/model";
import type { DarListResponse, PartyListResponse, UserListResponse } from "./types.ts";

type Keeps = Pick<AppFilter, "showsUnit" | "showsDar" | "showsParty" | "showsUser">;

// The selected apps' validators as columns, and the DARs their specs declare or their validators
// hold.
export function darsOfApps(data: DarListResponse, filter: Keeps): DarListResponse {
  const validators = data.validators.filter((unit) => filter.showsUnit(unit));
  return {
    ...data,
    validators,
    dars: data.dars
      .filter(
        (row) => row.specEntries.some((entry) => filter.showsDar(entry.path)) || row.units.some((unit) => unit.onNode === "yes" && filter.showsUnit(unit.unit)),
      )
      .map((row) => ({ ...row, units: row.units.filter((unit) => validators.includes(unit.unit)) })),
  };
}

// The selected apps' validators, with the parties on them their specs declare or they host.
export function partiesOfApps(data: PartyListResponse, filter: Keeps): PartyListResponse {
  return {
    units: data.units
      .filter((unit) => filter.showsUnit(unit.unit))
      .map((unit) => (unit.status === "ok" ? { ...unit, parties: unit.parties.filter((party) => filter.showsParty(party.id, [unit.unit])) } : unit)),
  };
}

// The selected apps' validators, with their users.
export function usersOfApps(data: UserListResponse, filter: Keeps): UserListResponse {
  return {
    units: data.units
      .filter((unit) => filter.showsUnit(unit.unit))
      .map((unit) => (unit.status === "ok" ? { ...unit, users: unit.users.filter((user) => filter.showsUser(user.id, unit.unit)) } : unit)),
  };
}

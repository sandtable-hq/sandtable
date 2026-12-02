// The app filter (PLAN.md v6, phase A8): the apps the address selects, `?app=registry&app=dex`, and
// what belongs to them. Pure, so the shell, the screens, the daemon's routes, the CLI, and the MCP
// tools decide alike.
//
// What belongs to an app:
//   a unit       when the app runs on it: one of the validators its spec declares
//   a party      when its spec declares it, or when a screen knows it is hosted on one of the app's
//                validators, as a party the app's backend allocated at run time is
//   a user       when its spec declares it, or when it is on one of the app's validators
//   a DAR        when its spec declares it, by the DAR's key in the resolved spec (darKeyOf)
//   a transaction  when one of the app's validators saw it, or one of the app's parties is in it
// A transaction that belongs to two apps or more is one between them.

import type { PublicEnv } from "./env.ts";
import { RouteError, type NetworkService } from "./modules.ts";
import type { NetworkSnapshot } from "./network.ts";
import type { AppDef } from "./spec-v2.ts";

// The query parameter. Repeated for several apps; a comma-separated value is read too, which is how
// the CLI's `--app` and the MCP tools' `app` send several.
export const APP_PARAM = "app";

// The app ids a query string selects, each once, in the order given.
export function appsInSearch(search: string): string[] {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  return appsInValues(params.getAll(APP_PARAM));
}

// App ids from a parameter's values, each of which may hold several separated by commas.
export function appsInValues(values: readonly string[]): string[] {
  const ids: string[] = [];
  for (const value of values) for (const id of value.split(",")) if (id.trim() !== "" && !ids.includes(id.trim())) ids.push(id.trim());
  return ids;
}

// A query string with these app ids in place of any it had, after its other parameters: "" when it
// ends up empty, else starting with "?".
export function searchWithApps(search: string, apps: readonly string[]): string {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  params.delete(APP_PARAM);
  for (const id of apps) params.append(APP_PARAM, id);
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
}

// Where `to` leads, keeping the filter of the address it is reached from: `to` as it is when it names
// apps itself or there is no filter, else with the current apps added. A path such as "/network",
// "/ledger/updates?unit=bank-a", or a search alone, "?plan=p".
export function keepApps(to: string, currentSearch: string): string {
  const current = appsInSearch(currentSearch);
  const hash = to.indexOf("#");
  const beforeHash = hash === -1 ? to : to.slice(0, hash);
  const fragment = hash === -1 ? "" : to.slice(hash);
  const query = beforeHash.indexOf("?");
  const path = query === -1 ? beforeHash : beforeHash.slice(0, query);
  const search = query === -1 ? "" : beforeHash.slice(query);
  if (current.length === 0 || new URLSearchParams(search.slice(1)).has(APP_PARAM)) return to;
  return `${path}${searchWithApps(search, current)}${fragment}`;
}

export interface AppFilter {
  // Every app the network is composed of, in its spec's order.
  apps: readonly { id: string; title: string }[];
  // The selected ids the network has, in the network's order. Empty: no filter, everything is shown.
  selected: readonly string[];
  // Selected ids the network does not have, in the order given, so a screen can say so.
  unknown: readonly string[];
  // An app's title, or the id itself for an app the network does not have.
  titleOf(id: string): string;
  // What something belongs to, whatever the filter. Null: no app.
  appOfUnit(unitId: string): string | null;
  appOfParty(partyId: string, hostedOn?: readonly string[]): string | null;
  appOfUser(userId: string, on?: string | null): string | null;
  appOfDar(key: string): string | null;
  // The apps a transaction belongs to, from the units that saw it and the parties in it, in the
  // network's order. Two or more: it is between them.
  appsOf(seen: { units?: Iterable<string>; parties?: Iterable<string> }): string[];
  // Whether something is shown: it belongs to a selected app. Always true with no filter.
  showsUnit(unitId: string): boolean;
  showsParty(partyId: string, hostedOn?: readonly string[]): boolean;
  showsUser(userId: string, on?: string | null): boolean;
  showsDar(key: string): boolean;
  // Whether a transaction, or anything else that belongs to these apps, is shown.
  showsApps(appIds: readonly string[]): boolean;
}

// The filter for a network's apps, as its snapshot or resolved spec lists them, with the party ids
// its env resolved (null before the env is read: then a party belongs to an app only through the
// validators it is hosted on), and the ids the address selects.
export function appFilterOf(apps: readonly AppDef[], env: Pick<PublicEnv, "apps"> | null, wanted: readonly string[]): AppFilter {
  const selected = apps.filter((app) => wanted.includes(app.id)).map((app) => app.id);
  const unknown = wanted.filter((id) => !apps.some((app) => app.id === id));
  const unitApp = new Map<string, string>();
  const userApp = new Map<string, string>();
  const darApp = new Map<string, string>();
  for (const app of apps) {
    for (const unit of app.validators) if (!unitApp.has(unit)) unitApp.set(unit, app.id);
    for (const user of app.users) if (!userApp.has(user)) userApp.set(user, app.id);
    for (const dar of app.dars) if (!darApp.has(dar)) darApp.set(dar, app.id);
  }
  const partyApp = new Map<string, string>();
  for (const app of env?.apps ?? []) for (const id of Object.values(app.parties)) if (!partyApp.has(id)) partyApp.set(id, app.id);
  const order = (ids: Iterable<string>): string[] => {
    const set = new Set(ids);
    return apps.filter((app) => set.has(app.id)).map((app) => app.id);
  };

  const appOfUnit = (unitId: string): string | null => unitApp.get(unitId) ?? null;
  const appOfParty = (partyId: string, hostedOn: readonly string[] = []): string | null =>
    partyApp.get(partyId) ?? hostedOn.map(appOfUnit).find((app): app is string => app !== null) ?? null;
  const appOfUser = (userId: string, on: string | null = null): string | null => userApp.get(userId) ?? (on === null ? null : appOfUnit(on));
  const appOfDar = (key: string): string | null => darApp.get(key) ?? null;
  const shows = (app: string | null): boolean => selected.length === 0 || (app !== null && selected.includes(app));

  return {
    apps: apps.map((app) => ({ id: app.id, title: app.title })),
    selected,
    unknown,
    titleOf: (id) => apps.find((app) => app.id === id)?.title ?? id,
    appOfUnit,
    appOfParty,
    appOfUser,
    appOfDar,
    appsOf: ({ units = [], parties = [] }) => {
      const found: string[] = [];
      for (const unit of units) {
        const app = appOfUnit(unit);
        if (app !== null) found.push(app);
      }
      for (const party of parties) {
        const app = partyApp.get(party);
        if (app !== undefined) found.push(app);
      }
      return order(found);
    },
    showsUnit: (unitId) => shows(appOfUnit(unitId)),
    // A party hosted on several validators is shown when one of them, or its spec, is a selected app's.
    showsParty: (partyId, hostedOn = []) => selected.length === 0 || shows(partyApp.get(partyId) ?? null) || hostedOn.some((unit) => shows(appOfUnit(unit))),
    showsUser: (userId, on = null) => shows(appOfUser(userId, on)),
    showsDar: (key) => shows(appOfDar(key)),
    showsApps: (appIds) => selected.length === 0 || appIds.some((id) => selected.includes(id)),
  };
}

// A snapshot narrowed to some apps, for `sandtable status --app` and the network_status tool: their
// validators, the links and departed instances of those, and those apps. The hosts stay, with the
// kept units in each, since the apps' validators run in them. With no id, the snapshot as it is; an
// id the snapshot has no app for selects nothing.
export function snapshotOfApps(snapshot: NetworkSnapshot, ids: readonly string[]): NetworkSnapshot {
  if (ids.length === 0) return snapshot;
  const apps = snapshot.apps.filter((app) => ids.includes(app.id));
  const kept = new Set(apps.flatMap((app) => app.validators));
  return {
    ...snapshot,
    hosts: snapshot.hosts.map((host) => ({ ...host, units: host.units.filter((unit) => kept.has(unit)) })),
    units: snapshot.units.filter((unit) => kept.has(unit.id)),
    links: snapshot.links.filter((link) => kept.has(link.from)),
    departed: snapshot.departed.filter((departed) => kept.has(departed.id)),
    apps,
  };
}

// The filter a route was asked for, as `app` in its query or body: an app id, or several separated by
// commas, as the CLI's `--app` and the MCP tools' `app` send it. Null when none was. An app the
// network does not have is refused with `invalid-request`, naming the apps it has. The env gives the
// apps' party ids; when it cannot be read, a party belongs to an app only through where it is hosted.
export async function appFilterFor(network: Pick<NetworkService, "snapshot" | "env">, app: string | undefined): Promise<AppFilter | null> {
  const wanted = appsInValues(app === undefined ? [] : [app]);
  if (wanted.length === 0) return null;
  const [snapshot, env] = await Promise.all([network.snapshot(), network.env().catch(() => null)]);
  const filter = appFilterOf(snapshot.apps, env, wanted);
  if (filter.unknown.length > 0) {
    const has = snapshot.apps.length === 0 ? "it is composed of no app" : `its apps are ${snapshot.apps.map((item) => item.id).join(", ")}`;
    throw new RouteError("invalid-request", `The network has no app ${filter.unknown.join(", ")}: ${has}.`);
  }
  return filter;
}

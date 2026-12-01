// GET /sandtable/app.json: what an app's page needs to know, with no secret in it. Built from the
// spec and the public part of the connection contract.

import { publicEnv, type AppSpec, type Env, type NetworkSpec, type PublicEnv } from "@sandtable/model";
import { APP_JSON_VERSION, type AppJson, type AppJsonUser } from "../shared/types.ts";

export function appJsonOf(spec: NetworkSpec, app: AppSpec, env: Env | PublicEnv): AppJson {
  const contract = publicEnv(env);
  const units = app.on.map((id) => ({ id, parties: { ...(contract.units.find((unit) => unit.id === id)?.parties ?? {}) } }));
  const users: AppJsonUser[] = [];
  for (const id of app.users) {
    for (const unit of app.on) {
      const seeded = spec.seed.users.find((user) => user.id === id && user.on === unit);
      if (seeded === undefined) continue;
      users.push({
        id,
        unit,
        primaryParty: seeded.primaryParty ?? null,
        actAs: seeded.rights.flatMap((right) => ("actAs" in right ? [right.actAs] : [])),
        readAs: seeded.rights.flatMap((right) => ("readAs" in right ? [right.readAs] : [])),
      });
    }
  }
  return { version: APP_JSON_VERSION, app: { id: app.id, title: app.title ?? app.id }, network: spec.name, units, users };
}

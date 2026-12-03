// Sentences that say what a change of rights does, before it runs and after. The server answers
// with them and the screens show them above their buttons, so the CLI and the UI say the same thing.

import type { LedgerRight } from "@sandtable/model";
import { describeAbility, describeRight, grantsOf, revokeEffects, sameRight, type PartyName, type RevokeEffect } from "./rights.ts";

const asIs: PartyName = (party) => party;

// What a user loses with one ability, as the node will show it.
export function describeLoss(user: string, ability: LedgerRight, unit: string, name: PartyName = asIs): string {
  switch (ability.kind) {
    case "actAs":
      return `Commands ${user} submits as ${name(ability.party)} on ${unit} will be refused.`;
    case "readAs":
      return `Reads as ${name(ability.party)} with ${user}'s token on ${unit} will be refused.`;
    case "executeAs":
      return `${user} can no longer execute prepared transactions as ${name(ability.party)} on ${unit}.`;
    case "actAsAnyParty":
      return `${user} can no longer submit commands as parties it has no act-as right for on ${unit}.`;
    case "readAsAnyParty":
      return `Reads as parties ${user} has no read-as right for, and participant-wide reads, on ${unit} will be refused.`;
    case "executeAsAnyParty":
      return `${user} can no longer execute prepared transactions as parties it has no right for on ${unit}.`;
    case "participantAdmin":
      return `${user} can no longer manage users, rights, parties, or packages on ${unit}.`;
    case "identityProviderAdmin":
      return `${user} can no longer manage the users and parties of its identity provider on ${unit}.`;
  }
}

// What granting `requested` to a user that holds `current` changes, one sentence per right.
export function grantStatement(
  user: string,
  unit: string,
  current: readonly LedgerRight[],
  requested: readonly LedgerRight[],
  name: PartyName = asIs,
): string[] {
  const lines: string[] = [];
  for (const right of requested) {
    const label = describeRight(right, name);
    if (current.some((has) => sameRight(has, right))) {
      lines.push(`${user} already has "${label}" on ${unit}. Nothing changes for it.`);
      continue;
    }
    const through = grantsOf(current, right).filter((grant) => grant.basis !== "direct");
    const [first] = through;
    if (first !== undefined) {
      lines.push(
        `${user} can already ${describeAbility(right, name)} through "${describeRight(first.right, name)}". Granting "${label}" on its own keeps it if that right is revoked.`,
      );
    } else {
      lines.push(`${user} will be able to ${describeAbility(right, name)} on ${unit}.`);
    }
    if (right.kind === "actAs") lines.push(`Act-as includes reading and executing as ${name(right.party)}.`);
    if (right.kind === "participantAdmin") lines.push("Participant admin does not let it act or read as any party.");
  }
  if (lines.length > 0) lines.push("Nothing is written into the spec.");
  return lines;
}

// What revoking does, from the effects rights.ts works out: what stops working first, then what
// keeps working and why.
export function revokeStatement(
  user: string,
  unit: string,
  effects: readonly RevokeEffect[],
  name: PartyName = asIs,
  inSpec: (right: LedgerRight) => boolean = () => false,
): { stopsWorking: string[]; statement: string[] } {
  const stopsWorking: string[] = [];
  const statement: string[] = [];
  for (const effect of effects) {
    const label = describeRight(effect.right, name);
    if (!effect.held) {
      statement.push(`${user} does not have "${label}" on ${unit}. Nothing changes for it.`);
      continue;
    }
    for (const ability of effect.lost) stopsWorking.push(describeLoss(user, ability, unit, name));
    for (const kept of effect.kept) {
      const [through] = kept.through;
      if (through !== undefined) statement.push(`${user} can still ${describeAbility(kept.ability, name)} through "${describeRight(through.right, name)}".`);
    }
    if (inSpec(effect.right)) statement.push(`The spec's seed declares "${label}" for ${user}. A network made from the spec has it again.`);
  }
  if (effects.some((effect) => effect.held) && stopsWorking.length === 0)
    statement.unshift("Nothing stops working, because the user's other rights allow the same.");
  return { stopsWorking, statement: [...stopsWorking, ...statement] };
}

// What deleting a user does: every request with its token is refused from then on, so it loses each
// ability its rights gave it. Stated before anything is deleted.
export function deleteStatement(
  user: string,
  unit: string,
  rights: readonly LedgerRight[],
  options: { name?: PartyName; primaryParty?: string | null; inSpec?: boolean } = {},
): { stopsWorking: string[]; statement: string[] } {
  const name = options.name ?? asIs;
  const stopsWorking = [`Every request made with ${user}'s token on ${unit} will be refused, because the node will no longer know the user.`];
  for (const effect of revokeEffects(rights, rights)) {
    for (const ability of effect.lost) {
      const line = describeLoss(user, ability, unit, name);
      if (!stopsWorking.includes(line)) stopsWorking.push(line);
    }
  }
  const statement = [...stopsWorking];
  statement.push(
    rights.length === 0
      ? `${user} has no rights on ${unit}, so only its token stops being accepted.`
      : `Its ${rights.length === 1 ? "right is" : `${rights.length} rights are`} deleted with it. A user created later with the same id starts with no rights.`,
  );
  if (options.primaryParty !== undefined && options.primaryParty !== null)
    statement.push(`Its primary party, ${name(options.primaryParty)}, is no longer set for it. The party itself stays.`);
  if (options.inSpec === true)
    statement.push(
      `The spec's seed declares ${user} on ${unit}. A network made from the spec has it again. This network does not create it again by itself, because its seed records the user as applied.`,
    );
  statement.push("Nothing is written into the spec.");
  return { stopsWorking, statement };
}

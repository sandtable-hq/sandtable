// Ids for new validators: read from what a person typed, and checked with the model's naming rules
// (names.ts and the spec rules in spec.ts) against the network as it is. Pure. The daemon checks the
// spec again when it writes the change; this lets the screen and the CLI say what is wrong first.

import {
  EPHEMERAL_PORT_START,
  PARTY_HINT,
  PORT_BLOCK_SIZE,
  RESERVED_VALIDATOR_IDS,
  UNIT_ID,
  UNIT_ID_RULE,
  partyHint,
  type NetworkSnapshot,
} from "@sandtable/model";

export interface IdMessage {
  // The id the message is about, or null for the request as a whole.
  id: string | null;
  message: string;
}

export interface NewIdsCheck {
  ids: string[];
  // Each one stops the change.
  problems: IdMessage[];
  // Worth knowing, does not stop the change.
  notes: IdMessage[];
}

// "bank-a, bank-b bank-c" -> ["bank-a", "bank-b", "bank-c"]. Also takes a list, each item split the same way.
export function splitIds(input: string | readonly string[]): string[] {
  const parts = typeof input === "string" ? [input] : input;
  return parts.flatMap((part) => part.split(/[\s,]+/)).filter((id) => id !== "");
}

// `pending` names validators the spec adds already that the daemon does not list yet, such as those
// of a plan that waits for approval.
export function checkNewValidatorIds(
  ids: readonly string[],
  network: Pick<NetworkSnapshot, "units" | "departed">,
  pending: readonly string[] = [],
): NewIdsCheck {
  const problems: IdMessage[] = [];
  const notes: IdMessage[] = [];
  if (ids.length === 0) problems.push({ id: null, message: "Name at least one validator." });

  const existing = new Map(network.units.map((unit) => [unit.id, unit]));
  // Party hints of the validators that exist, and of the new ones as they are read.
  const hints = new Map<string, string>();
  for (const unit of network.units) if (unit.kind === "validator") hints.set(partyHint(unit.id), unit.id);
  for (const id of pending) hints.set(partyHint(id), id);
  const seen = new Set<string>();

  for (const id of ids) {
    if (seen.has(id)) {
      problems.push({ id, message: `${id} is listed twice.` });
      continue;
    }
    seen.add(id);
    if (!UNIT_ID.test(id)) {
      problems.push({ id, message: `"${id}" is not a valid id. A unit id is ${UNIT_ID_RULE}.` });
      continue;
    }
    const unit = existing.get(id);
    if (unit) {
      problems.push({ id, message: `A unit named ${id} exists already${unit.inSpec ? "" : ", out of the spec but not removed yet"}.` });
      continue;
    }
    if (pending.includes(id)) {
      problems.push({ id, message: `The spec already adds ${id}, in a change that has not run yet.` });
      continue;
    }
    if (RESERVED_VALIDATOR_IDS.includes(id)) {
      problems.push({ id, message: `Upstream uses the name ${id} for its own nodes in the shared processes.` });
      continue;
    }
    const hint = partyHint(id);
    if (!PARTY_HINT.test(hint)) {
      problems.push({ id, message: `${id} gives the invalid party hint ${hint}.` });
      continue;
    }
    const clash = hints.get(hint);
    if (clash !== undefined) {
      problems.push({ id, message: `${id} and ${clash} differ only by hyphens, which gives them the same party hint, ${hint}.` });
      continue;
    }
    hints.set(hint, id);
    if (network.departed.some((departed) => departed.id === id)) {
      notes.push({
        id,
        message: `${id} was removed before. Adding it again creates a new instance with a new identity, so the SV then lists two licenses for that name.`,
      });
    }
  }

  // Every unit in the spec has a block of 100 ports, and the blocks must stay below the ephemeral
  // range. The port base is not in the snapshot, so the lowest block in use stands in for it.
  const bases = network.units.map((unit) => unit.portBase).filter((base): base is number => base !== null);
  if (bases.length > 0 && ids.length > 0) {
    const inSpec = network.units.filter((unit) => unit.inSpec).length + pending.filter((id) => !existing.has(id)).length;
    const lastPort = Math.min(...bases) + PORT_BLOCK_SIZE * (inSpec + ids.length);
    if (lastPort > EPHEMERAL_PORT_START) {
      problems.push({
        id: null,
        message: `With ${ids.length === 1 ? "this validator" : "these validators"} the port blocks reach ${lastPort}, past the start of the ephemeral port range at ${EPHEMERAL_PORT_START}.`,
      });
    }
  }

  return { ids: [...seen], problems, notes };
}

// The ids of the check that have no problem of their own.
export function acceptedIds(check: NewIdsCheck): string[] {
  return check.ids.filter((id) => !check.problems.some((problem) => problem.id === id));
}

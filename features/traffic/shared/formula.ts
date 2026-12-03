// The traffic cost formula (PLAN.md sections 4, Traffic, and 17): a copy of the calculation the
// sequencer charges by. Where it comes from is pinned in the stack manifest, `trafficFormula`: the
// source file, its checksum at the tag, and the lines this follows. A stack whose formula changed is
// a reviewed change to this file and to the manifest, and the traffic suite fails until both follow.
//
// An envelope's write cost is its size, the bytes of its uncompressed payload. Its read cost is
// size × recipients × factor / 10000, rounded down, where a group recipient, such as a mediator
// group, counts as its members. An event costs the synchronizer's base event cost plus its
// envelopes. Up to protocol version 37, identical envelopes, the same bytes to the same recipients,
// are counted once. The arithmetic is on 64-bit integers, and a product past their range is refused
// rather than wrapped, as upstream does.

// Protocol versions up to this one count identical envelopes once.
export const IDENTICAL_ENVELOPES_COUNT_ONCE_UP_TO = 37;

const LONG_MAX = 2n ** 63n - 1n;

export class TrafficCostOverflow extends Error {
  constructor(input: { size: number; recipients: number; factor: number }) {
    super(`Overflow in cost computation: size ${input.size}, recipients ${input.recipients}, factor ${input.factor}`);
    this.name = "TrafficCostOverflow";
  }
}

export interface EnvelopeCost {
  writeCost: number;
  readCost: number;
  cost: number;
}

function wholeBytes(value: number, what: string): bigint {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${what} must be a whole number of 0 or more, not ${value}`);
  return BigInt(value);
}

function toNumber(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError(`${value} is past what a number holds exactly`);
  return Number(value);
}

// One envelope. `recipients` counts members: a group as its members.
export function envelopeCost(size: number, recipients: number, factor: number): EnvelopeCost {
  const write = wholeBytes(size, "size");
  const product = write * wholeBytes(recipients, "recipients") * wholeBytes(factor, "factor");
  if (product > LONG_MAX) throw new TrafficCostOverflow({ size, recipients, factor });
  const read = product / 10000n;
  if (write + read > LONG_MAX) throw new TrafficCostOverflow({ size, recipients, factor });
  return { writeCost: toNumber(write), readCost: toNumber(read), cost: toNumber(write + read) };
}

export interface EnvelopeInput {
  size: number;
  recipients: number;
  // What makes two envelopes identical: the same bytes to the same recipients. Envelopes with the
  // same key count once up to protocol version 37. Absent: never identical to another.
  key?: string;
}

export interface EventCost {
  // One per envelope, in the order given, identical ones included.
  envelopes: EnvelopeCost[];
  // The base event cost plus the envelopes, identical ones once up to protocol version 37.
  total: number;
}

export function eventCost(envelopes: readonly EnvelopeInput[], parameters: { factor: number; baseEventCost: number; protocolVersion: number }): EventCost {
  const costs = envelopes.map((envelope) => envelopeCost(envelope.size, envelope.recipients, parameters.factor));
  const once = parameters.protocolVersion <= IDENTICAL_ENVELOPES_COUNT_ONCE_UP_TO;
  const counted = new Set<string>();
  let total = wholeBytes(parameters.baseEventCost, "base event cost");
  costs.forEach((cost, index) => {
    const key = envelopes[index]?.key;
    if (once && key !== undefined) {
      if (counted.has(key)) return;
      counted.add(key);
    }
    total += BigInt(cost.cost);
  });
  return { envelopes: costs, total: toNumber(total) };
}

// The size an envelope of this cost has, to this many recipients: the one size the formula gives
// the cost for. Null when no size does, which says the recipients or the factor are not the ones
// the sequencer charged with. Cost grows by at least one byte per byte of size, so there is never
// more than one.
export function sizeOf(cost: number, recipients: number, factor: number): number | null {
  const target = wholeBytes(cost, "cost");
  const rate = wholeBytes(recipients, "recipients") * wholeBytes(factor, "factor");
  // cost = size + floor(size × rate / 10000), so size is near cost × 10000 / (10000 + rate).
  const estimate = (target * 10000n) / (10000n + rate);
  for (const size of [estimate - 1n, estimate, estimate + 1n]) {
    if (size < 0n) continue;
    if (size + (size * rate) / 10000n === target) return toNumber(size);
  }
  return null;
}

// The protocol version a physical synchronizer id names: "<id>::<protocol version>-<serial>". Null
// for a logical id, which names none.
export function protocolVersionOf(physicalSynchronizerId: string): number | null {
  const match = /::(\d+)-\d+$/.exec(physicalSynchronizerId);
  return match === null ? null : Number(match[1]);
}

// A count the sequencer reports past what a number holds exactly, which is how Splice gives the SV's
// participant and mediator unlimited extra traffic (spike F32).
export function isUnlimited(bytes: number): boolean {
  return bytes >= Number.MAX_SAFE_INTEGER;
}

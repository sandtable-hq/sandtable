// Bytes priced at a public network's fees and prices (PLAN.md section 17, "Priced"; milestone M5,
// phase T2), from its dated snapshot in stacks/networks/. Pricing is not projecting: it prices the
// bytes a transaction cost here, not what the same transaction would cost there, where it goes to
// more mediators (phase T3).
//
// Traffic beyond the free allowance is bought in Canton Coin (Splice's AmuletRules): USD per MB is
// the open round's traffic price when it sets one, otherwise the extra traffic price, and coin is
// USD over the coin price. A purchase buys at least the minimum top-up.

import type { TrafficSnapshot } from "@sandtable/model";

// A snapshot older than this many days is shown with a warning (PLAN.md section 17).
export const STALE_AFTER_DAYS = 30;

const BYTES_PER_MB = 1_000_000;

export interface PricedBytes {
  bytes: number;
  pricePerMb: { usd: number; from: "round" | "fees" };
  // What the bytes cost as bought traffic.
  usd: number;
  coin: number;
  // How many of these fit in the free allowance each window, and the window.
  freePerWindow: number;
  windowSeconds: number;
  // The least one purchase of extra traffic buys.
  minTopup: { bytes: number; usd: number; coin: number };
}

export function pricePerMb(snapshot: TrafficSnapshot): { usd: number; from: "round" | "fees" } {
  return snapshot.round.trafficPrice === null
    ? { usd: Number(snapshot.fees.extraTrafficPrice), from: "fees" }
    : { usd: Number(snapshot.round.trafficPrice), from: "round" };
}

export function priceBytes(bytes: number, snapshot: TrafficSnapshot): PricedBytes {
  const price = pricePerMb(snapshot);
  const coinPrice = Number(snapshot.round.amuletPrice);
  const usdOf = (n: number): number => (n / BYTES_PER_MB) * price.usd;
  const coinOf = (amount: number): number => (coinPrice > 0 ? amount / coinPrice : Number.NaN);
  const cost = usdOf(bytes);
  const topup = usdOf(snapshot.fees.minTopupAmount);
  return {
    bytes,
    pricePerMb: price,
    usd: cost,
    coin: coinOf(cost),
    freePerWindow: bytes > 0 ? Math.floor(snapshot.fees.burstAmount / bytes) : 0,
    windowSeconds: snapshot.fees.burstWindowSeconds,
    minTopup: { bytes: snapshot.fees.minTopupAmount, usd: topup, coin: coinOf(topup) },
  };
}

// Whole days since the snapshot was read.
export function ageInDays(snapshot: TrafficSnapshot, now: Date): number {
  const read = Date.parse(snapshot.readAt);
  return Number.isNaN(read) ? Number.POSITIVE_INFINITY : Math.max(0, Math.floor((now.getTime() - read) / 86_400_000));
}

export function isStale(snapshot: TrafficSnapshot, now: Date): boolean {
  return ageInDays(snapshot, now) > STALE_AFTER_DAYS;
}

// Four significant digits, without trailing zeros: 0.178740 to "0.1787", 0.5000 to "0.5".
function significant(amount: number): string {
  const text = amount.toPrecision(4);
  if (!text.includes(".") || text.includes("e")) return text;
  let end = text.length;
  while (text[end - 1] === "0") end -= 1;
  if (text[end - 1] === ".") end -= 1;
  return text.slice(0, end);
}

// "$0.1787" below a dollar, "$12.00" from a dollar.
export function usd(amount: number): string {
  if (!Number.isFinite(amount)) return "unknown";
  if (amount >= 1) return `$${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return `$${significant(amount)}`;
}

// "35.75 CC".
export function coin(amount: number): string {
  if (!Number.isFinite(amount)) return "unknown";
  return `${amount.toLocaleString("en-US", { maximumFractionDigits: amount >= 100 ? 0 : 4 })} CC`;
}

import { cappedDelta, cappedPrice, YEAR_SECONDS } from "../../engine/src/pricing.ts";
import { HEDGE_BAND } from "./config.ts";

export interface OpenOption {
  id: bigint;
  buyer: `0x${string}`;
  marketId: number;
  expiry: number;
  isCall: boolean;
  strike: bigint;
  size: bigint;
  premium: bigint;
  maxPayout: bigint;
}

/** Units of the underlying to hold against every open option in one market. */
export function targetPosition(options: OpenOption[], spot: number, vol: number, now: number) {
  let units = 0;
  let notional = 0;
  for (const o of options) {
    if (o.expiry <= now) continue;
    const size = Number(o.size) / 1e18;
    const strike = Number(o.strike) / 1e8;
    const width = Number(o.maxPayout) / 1e6 / size;
    units += cappedDelta(o.isCall ? "call" : "put", spot, strike, width, (o.expiry - now) / YEAR_SECONDS, vol) * size;
    notional += size * spot;
  }
  return { units, notional };
}

/** What an open option is worth at the model price, without the markup, in dollars. */
export function optionValue(o: OpenOption, spot: number, vol: number, now: number): number {
  const size = Number(o.size) / 1e18;
  const cap = Number(o.maxPayout) / 1e6;
  const years = Math.max(o.expiry - now, 0) / YEAR_SECONDS;
  const unit = cappedPrice(o.isCall ? "call" : "put", spot, Number(o.strike) / 1e8, cap / size, years, vol);
  return Math.min(unit * size, cap);
}

/** Order size in 1e18 units, or 0n when the hedge is close enough or the order is under the venue minimum. */
export function hedgeOrder(p: {
  target: number;
  notional: number;
  position: bigint;
  spot: number;
  sizeIncrement: bigint;
  minOrderUsd: number;
}): bigint {
  const diff = BigInt(Math.round(p.target * 1e9)) * 1_000_000_000n - p.position;
  const usd = (Math.abs(Number(diff)) / 1e18) * p.spot;
  if (usd < p.minOrderUsd || usd < HEDGE_BAND * p.notional) return 0n;
  return (diff / p.sizeIncrement) * p.sizeIncrement;
}

/** Whether the hedge is too far off to keep selling: more than one order's worth beyond the rebalancing band. */
export const hedgeBehind = (p: { target: number; notional: number; position: number; spot: number; allowed: number }): boolean =>
  Math.abs(p.target - p.position) * p.spot > HEDGE_BAND * p.notional + p.allowed;

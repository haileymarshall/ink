import { cappedDelta, payoff, YEAR_SECONDS, type Side } from "./pricing.ts";

export interface Venue {
  /** Taker fee as a fraction of notional. */
  takerFee: number;
  /** Spread and impact paid on each trade, as a fraction of notional. */
  slippage: number;
  /** Smallest order, in dollars. Also the notional used for the minimum taker fee. */
  minOrderUsd: number;
  /** Order sizes are multiples of this many units. */
  sizeIncrement: number;
}

export interface HedgeInput {
  side: Side;
  strike: number;
  /** Units of the underlying the option covers. */
  units: number;
  vol: number;
  stepSeconds: number;
  /** prices[0] is the price at open, the last entry is the price at expiry. */
  prices: ArrayLike<number>;
  /** Funding paid by longs during the step ending at i, as a fraction of notional. */
  funding: ArrayLike<number>;
  /** Trade once the hedge is off by this fraction of the option's notional. */
  band: number;
  /** Price move past the strike at which the payout stops growing. */
  capWidth?: number;
  venue: Venue;
}

export interface HedgeResult {
  payoff: number;
  hedgePnl: number;
  fees: number;
  slippage: number;
  funding: number;
  trades: number;
  /** What it cost the seller to provide this option, before any premium. */
  cost: number;
}

/** Replays delta hedging for the seller of one option along a price path. */
export function simulateHedge(o: HedgeInput): HedgeResult {
  const { venue: v } = o;
  const last = o.prices.length - 1;
  if (last < 1) throw new Error("need at least two prices");
  const notional = o.units * o.prices[0];
  const width = o.capWidth ?? Infinity;
  let position = 0;
  let hedgePnl = 0;
  let fees = 0;
  let slippage = 0;
  let funding = 0;
  let trades = 0;

  const trade = (size: number, spot: number) => {
    const usd = Math.abs(size) * spot;
    fees += Math.max(usd, v.minOrderUsd) * v.takerFee;
    slippage += usd * v.slippage;
    position += size;
    trades++;
  };

  for (let i = 0; i <= last; i++) {
    const spot = o.prices[i];
    if (i > 0) {
      hedgePnl += position * (spot - o.prices[i - 1]);
      funding += position * o.prices[i - 1] * o.funding[i];
    }
    if (i === last) break;
    const years = ((last - i) * o.stepSeconds) / YEAR_SECONDS;
    const target = cappedDelta(o.side, spot, o.strike, width, years, o.vol) * o.units;
    const size = Math.round((target - position) / v.sizeIncrement) * v.sizeIncrement;
    const usd = Math.abs(size) * spot;
    if (usd >= v.minOrderUsd && usd >= o.band * notional) trade(size, spot);
  }
  if (Math.abs(position) > v.sizeIncrement / 2) trade(-position, o.prices[last]);

  const paid = Math.min(payoff(o.side, o.prices[last], o.strike), width) * o.units;
  return { payoff: paid, hedgePnl, fees, slippage, funding, trades, cost: paid - hedgePnl + fees + slippage + funding };
}

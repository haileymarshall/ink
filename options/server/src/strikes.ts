import { cappedGreeks, cappedPrice, normCdf, YEAR_SECONDS, type Greeks } from "../../engine/src/pricing.ts";
import { CASH_OUT_FEE } from "./config.ts";
import { makeTerms } from "./quote.ts";

/** Sold this far past the market at most. The contract allows 2% from its own feed, which may be 1% from ours. */
const IN_THE_MONEY = 0.0075;
/** Strikes less likely than this to be reached are not sold: a payout of five times the price would be too small for them. */
const LEAST_CHANCE = 0.24;
const STEPS = [1, 2, 2.5, 5, 10];

interface View { spot: number; vol: number; now: number; expiry: number }

/** How likely the model thinks it is that the market ends beyond a strike. */
function reach(isCall: boolean, strike: number, v: View): number {
  const s = v.vol * Math.sqrt((v.expiry - v.now) / YEAR_SECONDS);
  return normCdf((isCall ? 1 : -1) * (Math.log(v.spot / strike) / s - s / 2));
}

export function sellable(isCall: boolean, strike: number, v: View): boolean {
  if (!(strike > 0) || !Number.isFinite(strike)) return false;
  const past = isCall ? 1 - strike / v.spot : strike / v.spot - 1;
  return past <= IN_THE_MONEY && reach(isCall, strike, v) >= LEAST_CHANCE;
}

/** Round strikes about an eighth of the expected move apart, lowest first. */
export function strikes(v: View, strikeStep: number): number[] {
  const wanted = (v.spot * v.vol * Math.sqrt((v.expiry - v.now) / YEAR_SECONDS)) / 8;
  const scale = 10 ** Math.floor(Math.log10(wanted));
  const step = Math.max(strikeStep, STEPS.find((s) => s * scale >= wanted * 0.8)! * scale);
  const middle = Math.round(v.spot / step);
  const all = Array.from({ length: 29 }, (_, i) => Number(((middle + i - 14) * step).toPrecision(10)));
  return all.filter((k) => sellable(true, k, v) || sellable(false, k, v));
}

export interface Side extends Greeks {
  /** What we sell one unit for. Null at strikes that are not sold any more. */
  ask: number | null;
  /** What we pay to take one back that was bought earlier. */
  bid: number;
  /** The model price, with no fee in it. */
  mark: number;
  breakEven: number;
  capPrice: number;
}

export function sideOf(isCall: boolean, strike: number, v: View, m: { strikeStep: number; markup: number }): Side | null {
  // Too close to expiry or too far away to put a price on.
  if (!(cappedPrice(isCall ? "call" : "put", v.spot, strike, v.spot, (v.expiry - v.now) / YEAR_SECONDS, v.vol) > 0)) return null;
  const t = makeTerms({ isCall, strike, budget: 100, ...v, ...m });
  const width = Math.abs(t.capPrice - strike);
  const years = (v.expiry - v.now) / YEAR_SECONDS;
  const side = isCall ? "call" : "put";
  const mark = cappedPrice(side, v.spot, strike, width, years, v.vol);
  return {
    ask: sellable(isCall, strike, v) ? Math.abs(t.breakEven - strike) : null, mark, bid: mark * (1 - CASH_OUT_FEE),
    breakEven: t.breakEven, capPrice: t.capPrice, ...cappedGreeks(side, v.spot, strike, width, years, v.vol),
  };
}

export const chainRows = (v: View, m: { strikeStep: number; markup: number }) =>
  strikes(v, m.strikeStep).map((strike) => ({ strike, call: sideOf(true, strike, v, m), put: sideOf(false, strike, v, m) }));

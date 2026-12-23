import { cappedPrice, capWidth, normCdf, YEAR_SECONDS } from "../../engine/src/pricing.ts";
import { PAYOUT_MULTIPLE } from "./config.ts";

export interface Terms {
  isCall: boolean;
  strike: bigint;
  size: bigint;
  expiry: bigint;
  premium: bigint;
  maxPayout: bigint;
  /** Price at which the buyer gets their money back. */
  breakEven: number;
  /** Price at which the payout stops growing. */
  capPrice: number;
  /** How likely the model thinks a profit is, from 0 to 1. */
  chance: number;
}

export interface TermsInput {
  isCall: boolean;
  spot: number;
  vol: number;
  budget: number;
  expiry: number;
  now: number;
  strikeStep: number;
  /** The market price now, unless another is asked for. */
  strike?: number;
  /** Added on top of the model price, as a fraction. */
  markup: number;
}

/** Turns a budget into an option: the buyer picks what to spend, we work out how much it buys. */
export function makeTerms(i: TermsInput): Terms {
  const side = i.isCall ? "call" : "put";
  const years = (i.expiry - i.now) / YEAR_SECONDS;
  const strike = Math.round((i.strike ?? i.spot) / i.strikeStep) * i.strikeStep;
  const width = capWidth(side, i.spot, strike, years, i.vol, PAYOUT_MULTIPLE * (1 + i.markup));
  const unit = cappedPrice(side, i.spot, strike, width, years, i.vol) * (1 + i.markup);
  if (!(unit > 0) || !Number.isFinite(unit)) throw new Error("cannot price this option");
  const units = i.budget / unit;
  const sign = i.isCall ? 1 : -1;
  const spread = i.vol * Math.sqrt(years);
  const premium = BigInt(Math.round(i.budget * 1e6));
  return {
    isCall: i.isCall,
    strike: BigInt(Math.round(strike * 1e8)),
    size: BigInt(Math.floor(units * 1e12)) * 1_000_000n,
    expiry: BigInt(i.expiry),
    premium,
    maxPayout: premium * BigInt(PAYOUT_MULTIPLE),
    breakEven: strike + sign * unit,
    capPrice: strike + sign * width,
    chance: normCdf(sign * (Math.log(i.spot / (strike + sign * unit)) / spread - spread / 2)),
  };
}

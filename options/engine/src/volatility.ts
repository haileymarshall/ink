import { YEAR_SECONDS } from "./pricing.ts";

/**
 * Annualised realised volatility from the `lookback` steps ending at `end`.
 * Only reads prices up to and including `end`, so it is safe to price with.
 */
export function realizedVol(
  prices: ArrayLike<number>,
  end: number,
  lookback: number,
  stride: number,
  stepSeconds: number,
): number {
  if (end - lookback < 0) throw new Error("not enough history for the volatility window");
  let sum = 0;
  let n = 0;
  for (let i = end; i - stride >= end - lookback; i -= stride) {
    const r = Math.log(prices[i] / prices[i - stride]);
    sum += r * r;
    n++;
  }
  return Math.sqrt((sum / n) * (YEAR_SECONDS / (stride * stepSeconds)));
}

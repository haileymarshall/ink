import { readFileSync } from "node:fs";
import type { History, Market } from "./markets.ts";

export interface Series {
  times: number[];
  prices: number[];
  /** Funding rate summed over each step, aligned with prices. */
  funding: Float64Array;
}

/**
 * Drops candles from before the perp was live (Nado backfills those from the
 * underlying's own trading hours) and lines funding prints up with candles.
 */
export function toSeries(h: Pick<History, "times" | "prices" | "funding">): Series {
  if (h.funding.length === 0) throw new Error("no funding history, cannot tell when the market opened");
  const from = h.times.findIndex((t) => t >= h.funding[0][0]);
  if (from < 0) throw new Error("no candles after the market opened");
  const times = h.times.slice(from);
  const prices = h.prices.slice(from);
  const funding = new Float64Array(times.length);
  let i = 0;
  for (const [t, rate] of h.funding) {
    while (i < times.length && times[i] < t) i++;
    if (i === times.length) break;
    funding[i] += rate;
  }
  return { times, prices, funding };
}

/** Latest value published at or before `t`, or null. */
export function latest(points: [number, number][], t: number): number | null {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid][0] <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo === 0 ? null : points[lo - 1][1];
}

export function loadHistory(market: Market): History {
  return JSON.parse(readFileSync(new URL(`../data/${market}.json`, import.meta.url), "utf8"));
}

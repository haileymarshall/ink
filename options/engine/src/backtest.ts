import { simulateHedge } from "./hedge.ts";
import { latest, loadHistory, toSeries } from "./history.ts";
import { MARKETS, MIN_ORDER_USD, STEP_SECONDS, TAKER_FEE, type Market } from "./markets.ts";
import { cappedPrice, capWidth, YEAR_SECONDS } from "./pricing.ts";
import { realizedVol } from "./volatility.ts";

const DAY = 86400 / STEP_SECONDS;
const LOOKBACK = 14 * DAY;
const HOUR = 3600 / STEP_SECONDS;
const START_EVERY = 6 * HOUR;
const TENORS = [1, 3, 7];
const PREMIUMS = [10, 100, 1000];
/** Largest payout, as a multiple of what the buyer pays. */
export const PAYOUT_MULTIPLE = 5;
export const MARKUP = 0.15;
const BANDS = [0.02, 0.05, 0.1, 0.2, 0.35];

interface Run {
  start: number;
  /** Everything below is per $1 of model premium. */
  cost: number;
  frictions: number;
  funding: number;
  trades: number;
  /** Premium at Deribit's implied volatility, when there is an index for it. */
  market: number | null;
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const quantile = (xs: number[], q: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(q * xs.length))];

/** `away` moves the strike past the market, as a share of the usual move until the end. */
export function backtest(market: Market, away = 0) {
  const h = loadHistory(market);
  const { times, prices, funding } = toSeries(h);
  const venue = {
    takerFee: TAKER_FEE,
    slippage: Math.max(0.0001, 1.5 * h.halfSpread),
    minOrderUsd: MIN_ORDER_USD,
    sizeIncrement: MARKETS[market].sizeIncrement,
  };
  const rows = [];

  for (const tenor of TENORS) {
    const steps = tenor * DAY;
    const years = (steps * STEP_SECONDS) / YEAR_SECONDS;
    for (const premium of PREMIUMS) {
      const byBand = BANDS.map((band) => {
        const runs: Run[] = [];
        for (let i = LOOKBACK; i + steps < prices.length; i += START_EVERY) {
          const vol = realizedVol(prices, i, LOOKBACK, HOUR, STEP_SECONDS);
          const spot = prices[i];
          const path = prices.slice(i, i + steps + 1);
          const rates = funding.subarray(i, i + steps + 1);
          const iv = latest(h.dvol, times[i]);
          for (const side of ["call", "put"] as const) {
            const strike = spot * Math.exp((side === "call" ? 1 : -1) * away * vol * Math.sqrt(years));
            const width = capWidth(side, spot, strike, years, vol, PAYOUT_MULTIPLE * (1 + MARKUP));
            const unit = cappedPrice(side, spot, strike, width, years, vol);
            const units = premium / unit;
            const r = simulateHedge({ capWidth: width, side, strike, units, vol, stepSeconds: STEP_SECONDS, prices: path, funding: rates, band, venue });
            runs.push({
              start: i,
              cost: r.cost / premium,
              frictions: (r.fees + r.slippage) / premium,
              funding: r.funding / premium,
              trades: r.trades,
              market: iv === null ? null : cappedPrice(side, spot, strike, width, years, iv) / unit,
            });
          }
        }
        return { band, runs };
      });

      // Pick the band on the first half, report on the second half only.
      const middle = LOOKBACK + (prices.length - LOOKBACK) / 2;
      const scored = byBand.map((b) => ({ ...b, early: b.runs.filter((r) => r.start + steps <= middle), late: b.runs.filter((r) => r.start >= middle) }));
      if (scored[0].early.length < 20 || scored[0].late.length < 20) continue;
      const best = scored.reduce((a, b) => (mean(b.early.map((r) => r.cost)) < mean(a.early.map((r) => r.cost)) ? b : a));
      const costs = best.late.map((r) => r.cost);
      const m = mean(costs);
      const sd = Math.sqrt(mean(costs.map((c) => (c - m) ** 2)));
      const independent = Math.max(1, (prices.length - middle) / steps - 1);
      const withIv = best.late.filter((r) => r.market !== null);
      rows.push({
        market,
        days: tenor,
        premium,
        band: best.band,
        firstHalf: mean(best.early.map((r) => r.cost)),
        cost: m,
        stderr: sd / Math.sqrt(independent),
        frictions: mean(best.late.map((r) => r.frictions)),
        funding: mean(best.late.map((r) => r.funding)),
        p95: quantile(costs, 0.95),
        worst: Math.max(...best.runs.map((r) => r.cost)),
        trades: mean(best.late.map((r) => r.trades)),
        deribit: withIv.length ? mean(withIv.map((r) => r.market as number)) : null,
      });
    }
  }
  return { market, from: times[0], to: times[times.length - 1], slippageBps: venue.slippage * 1e4, rows };
}

if (import.meta.main) {
  const market = process.argv[2] as Market;
  if (!(market in MARKETS)) throw new Error(`usage: backtest.ts <${Object.keys(MARKETS).join("|")}>`);
  const away = Number(process.argv.find((a) => a.startsWith("--away="))?.slice(7) ?? 0);
  const r = backtest(market, away);
  if (process.argv.includes("--json")) console.log(JSON.stringify(r));
  else {
    const day = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);
    console.log(`${market} ${day(r.from)} to ${day(r.to)}, slippage ${r.slippageBps.toFixed(1)} bps. Costs are per $1 of model premium.`);
    console.table(r.rows.map(({ market: _, ...row }) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === "number" ? Number(v.toFixed(3)) : v]))));
  }
}

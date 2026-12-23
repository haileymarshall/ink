import assert from "node:assert/strict";
import { test } from "node:test";
import { simulateHedge, type HedgeInput, type Venue } from "../src/hedge.ts";
import { cappedDelta, cappedPrice, capWidth, delta, normCdf, payoff, price, YEAR_SECONDS } from "../src/pricing.ts";
import { realizedVol } from "../src/volatility.ts";

const near = (a: number, b: number, tol: number) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`);
const FREE: Venue = { takerFee: 0, slippage: 0, minOrderUsd: 0, sizeIncrement: 1e-9 };
const NADO: Venue = { takerFee: 0.00035, slippage: 0.0001, minOrderUsd: 100, sizeIncrement: 0.001 };

function rng(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomPath(rand: () => number, steps: number, stepSeconds: number, vol: number): number[] {
  const s = vol * Math.sqrt(stepSeconds / YEAR_SECONDS);
  const out = [100];
  for (let i = 0; i < steps; i++) {
    const z = Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
    out.push(out[i] * Math.exp(s * z - (s * s) / 2));
  }
  return out;
}

const input = (prices: number[], extra: Partial<HedgeInput> = {}): HedgeInput => ({
  side: "call", strike: 100, units: 100, vol: 0.5, stepSeconds: 900, prices,
  funding: new Array(prices.length).fill(0), band: 0, venue: FREE, ...extra,
});

test("prices match reference values", () => {
  near(normCdf(1.96), 0.9750021, 1e-7);
  near(price("call", 100, 100, 1, 0.2), 7.96557, 1e-4);
  near(price("call", 100, 110, 0.5, 0.3) - price("put", 100, 110, 0.5, 0.3), 100 - 110, 1e-9);
  assert.equal(price("put", 90, 100, 0, 0.3), 10);
});

test("delta is the slope of the price", () => {
  for (const side of ["call", "put"] as const) {
    const h = 1e-3;
    const slope = (price(side, 100 + h, 105, 0.1, 0.6) - price(side, 100 - h, 105, 0.1, 0.6)) / (2 * h);
    near(delta(side, 100, 105, 0.1, 0.6), slope, 1e-6);
  }
});

test("free, frequent hedging costs the model price", () => {
  const steps = 672;
  const years = (steps * 900) / YEAR_SECONDS;
  for (const side of ["call", "put"] as const) {
    const rand = rng(7);
    const fair = price(side, 100, 100, years, 0.5) * 100;
    const costs = Array.from({ length: 400 }, () => simulateHedge(input(randomPath(rand, steps, 900, 0.5), { side })).cost);
    const mean = costs.reduce((a, b) => a + b) / costs.length;
    const sd = Math.sqrt(costs.reduce((a, c) => a + (c - mean) ** 2, 0) / costs.length);
    near(mean / fair, 1, 0.02);
    assert.ok(sd / fair < 0.1, `spread too wide: ${sd / fair}`);
  }
});

test("cost adds up when recomputed from its parts", () => {
  const prices = [100, 104, 97, 108];
  const funding = [0, 0.001, -0.002, 0.0005];
  const r = simulateHedge(input(prices, { funding, venue: NADO }));
  near(r.cost, r.payoff - r.hedgePnl + r.fees + r.slippage + r.funding, 1e-9);
  assert.equal(r.payoff, payoff("call", 108, 100) * 100);
  assert.ok(r.fees > 0 && r.slippage > 0);
});

test("longs pay positive funding and shorts receive it", () => {
  const flat = new Array(10).fill(100);
  const funding = new Array(10).fill(0.0001);
  assert.ok(simulateHedge(input(flat, { funding })).funding > 0);
  assert.ok(simulateHedge(input(flat, { funding, side: "put" })).funding < 0);
});

test("hedges below the venue minimum are not placed", () => {
  const prices = randomPath(rng(3), 50, 900, 0.5);
  assert.equal(simulateHedge(input(prices, { units: 1, venue: NADO })).trades, 0);
  assert.ok(simulateHedge(input(prices, { units: 100, venue: NADO })).trades > 0);
});

test("a wider band trades less", () => {
  const prices = randomPath(rng(5), 672, 900, 0.5);
  const tight = simulateHedge(input(prices, { venue: NADO, band: 0.02 })).trades;
  const wide = simulateHedge(input(prices, { venue: NADO, band: 0.15 })).trades;
  assert.ok(wide < tight, `${wide} vs ${tight}`);
});

test("volatility is recovered and ignores the future", () => {
  const prices = randomPath(rng(11), 20000, 900, 0.6);
  near(realizedVol(prices, 19000, 18000, 4, 900), 0.6, 0.02);
  const before = realizedVol(prices, 5000, 1344, 4, 900);
  for (let i = 5001; i < prices.length; i++) prices[i] = 1;
  assert.equal(realizedVol(prices, 5000, 1344, 4, 900), before);
});

test("a capped option never costs or pays more than its cap", () => {
  const years = 7 / 365;
  for (const side of ["call", "put"] as const) {
    const width = capWidth(side, 100, 100, years, 0.5, 5.75);
    near(width / cappedPrice(side, 100, 100, width, years, 0.5), 5.75, 1e-6);
    near(cappedPrice(side, side === "call" ? 1000 : 1, 100, width, years, 0.5), width, 1e-6);
    near(cappedDelta(side, side === "call" ? 1000 : 1, 100, width, years, 0.5), 0, 1e-6);
    const end = side === "call" ? 200 : 20;
    assert.equal(simulateHedge(input([100, end], { side, capWidth: width })).payoff, width * 100);
  }
});

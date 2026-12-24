import assert from "node:assert/strict";
import { test } from "node:test";
import { cappedGreeks, cappedPrice, normCdf } from "../../engine/src/pricing.ts";
import { expiryFor, reportsBetween } from "../src/calendar.ts";
import type { Challenge } from "../src/challenges.ts";
import { feedDue, type Feed } from "../src/feeds.ts";
import { hedgeBehind, hedgeOrder, optionValue, targetPosition, type OpenOption } from "../src/hedge.ts";
import { cache, limiter, queue } from "../src/limits.ts";
import { buildOrder, recentVol, subaccount, type Candle } from "../src/nado.ts";
import { makeTerms } from "../src/quote.ts";
import { chainRows, sellable } from "../src/strikes.ts";
import { inForce, priceProof, type Round } from "../src/rounds.ts";

const NOW = 1_800_000_123;
const terms = (isCall: boolean, over = {}) =>
  makeTerms({ isCall, spot: 47_437.2, vol: 0.5, budget: 25, expiry: expiryFor(NOW, 3, false)!, now: NOW, strikeStep: 1, markup: 0.15, ...over });

test("a quote charges the model price plus the markup and caps the payout at 5x", () => {
  for (const isCall of [true, false]) {
    const t = terms(isCall);
    const size = Number(t.size) / 1e18;
    const strike = Number(t.strike) / 1e8;
    const width = Math.abs(t.capPrice - strike);
    const years = (Number(t.expiry) - NOW) / (365 * 86400);
    const fair = cappedPrice(isCall ? "call" : "put", 47_437.2, strike, width, years, 0.5) * size;
    assert.ok(Math.abs((fair * 1.15) / 25 - 1) < 1e-6);
    assert.equal(t.maxPayout, 125_000_000n);
    assert.ok(Math.abs(width * size - 125) < 1e-3, "payout reaches the cap exactly at capPrice");
    assert.ok(Math.abs(Math.abs(t.breakEven - strike) * size - 25) < 1e-3, "break-even returns the budget");
    assert.equal(Number(t.expiry) % 3600, 0);
    assert.ok(Number(t.expiry) >= NOW + 3 * 86400);
  }
});

const open = (isCall: boolean, over: Partial<OpenOption> = {}): OpenOption => {
  const t = terms(isCall);
  return { id: 0n, buyer: "0x0000000000000000000000000000000000000001", marketId: 0, expiry: Number(t.expiry), isCall, strike: t.strike, size: t.size, premium: t.premium, maxPayout: t.maxPayout, ...over };
};

test("calls are hedged long, puts short, and a pair nearly cancels", () => {
  const call = targetPosition([open(true)], 47_437, 0.5, NOW);
  const put = targetPosition([open(false)], 47_437, 0.5, NOW);
  const both = targetPosition([open(true), open(false)], 47_437, 0.5, NOW);
  assert.ok(call.units > 0 && put.units < 0);
  assert.ok(Math.abs(both.units) < 0.15 * call.units, `${both.units} vs ${call.units}`);
  assert.ok(Math.abs(both.notional - call.notional - put.notional) < 1e-6);
});

test("expired options are not hedged", () => {
  assert.equal(targetPosition([open(true, { expiry: NOW })], 47_437, 0.5, NOW).units, 0);
});

test("orders respect the minimum, the band and the size step", () => {
  const base = { position: 0n, spot: 50_000, sizeIncrement: 50_000_000_000_000n, minOrderUsd: 100, notional: 1000 };
  assert.equal(hedgeOrder({ ...base, target: 0.0019 }), 0n);
  assert.equal(hedgeOrder({ ...base, target: 0.0039, notional: 1000 }), 0n);
  const size = hedgeOrder({ ...base, target: 0.01237 });
  assert.equal(size, 12_350_000_000_000_000n);
  assert.equal(hedgeOrder({ ...base, target: 0, notional: 0, position: 12_350_000_000_000_000n }), -12_350_000_000_000_000n);
});

test("orders are immediate-or-cancel and never cross the slippage limit", () => {
  const owner = "0x7a5ec2748e9065794491a8d29dcf3f9edb8d7c43";
  assert.equal(subaccount(owner, "test0"), "0x7a5ec2748e9065794491a8d29dcf3f9edb8d7c43746573743000000000000000");
  const p = { owner, limit: 47_911.6, priceIncrement: 10n ** 18n, now: 1_800_000_000_000 } as const;
  const buy = buildOrder({ ...p, amount: 1n });
  const sell = buildOrder({ ...p, amount: -1n });
  assert.equal(buy.priceX18, 47_911n * 10n ** 18n);
  assert.equal(sell.priceX18, 47_912n * 10n ** 18n);
  assert.equal(buy.appendix, 513n);
  assert.equal(buy.nonce >> 20n, 1_800_000_010_000n);
});

test("finds the round in force at any moment, in any phase", async () => {
  const phase = (p: number, count: number, from: number, every: number) =>
    Array.from({ length: count }, (_, i): Round => ({ id: (BigInt(p) << 64n) + BigInt(i + 1), price: BigInt(p * 1000 + i), observedAt: from + i * every - 9, updatedAt: from + i * every }));
  const old = phase(1, 137, 1000, 10);
  const next = phase(2, 60, 2000, 10); // both publish for a while
  const all = new Map([...old, ...next].map((r) => [r.id, r]));
  let reads = 0;
  const get = async (id: bigint) => { reads++; return all.get(id) ?? { id: 0n, price: 0n, observedAt: 0, updatedAt: 0 }; };
  const latest = next.at(-1)!;
  for (let t = 990; t < 2700; t += 7) {
    for (const [p, rounds] of [[1, old], [2, next]] as const) {
      const want = rounds.filter((r) => r.updatedAt <= t).at(-1)?.id ?? BigInt(p) << 64n;
      assert.equal(await inForce(p, t, latest, get), want, `phase ${p} at ${t}`);
      if (p === 1 && t < 2360) assert.equal(await inForce(1, t, old.at(-1)!, get), want, `phase 1 as the current one at ${t}`);
    }
  }
  reads = 0;
  await inForce(1, 1500, latest, get);
  assert.ok(reads < 25, `${reads} reads`);

  // The bet's own phase counts while it is fresh. Then the next one does.
  assert.deepEqual(await priceProof(1, 2105, 30, latest, get), { rounds: [old[110].id], price: 1110n });
  assert.deepEqual(await priceProof(1, 2505, 30, latest, get), { rounds: [old[136].id, next[50].id], price: 2050n });
  assert.deepEqual(await priceProof(1, 2700, 30, latest, get), { rounds: [old[136].id, next[59].id], price: null });
  assert.deepEqual(await priceProof(1, 995, 30, latest, get), { rounds: [1n << 64n, 2n << 64n], price: null });
});

test("stock options end while New York is open", () => {
  const at = (iso: string) => Date.parse(iso) / 1000;
  const end = (iso: string, days: number) => new Date(expiryFor(at(iso), days, true)! * 1000).toISOString().slice(0, 16);
  assert.equal(end("2027-01-05T18:00:00Z", 1), "2027-01-06T20:00");
  assert.equal(end("2027-01-05T23:30:00Z", 1), "2027-01-06T20:00", "a little early rather than a day late");
  assert.equal(end("2027-01-06T00:30:00Z", 1), "2027-01-07T20:00");
  assert.equal(end("2027-01-08T18:00:00Z", 1), "2027-01-11T20:00", "a weekend is skipped");
  assert.equal(end("2027-01-14T18:00:00Z", 1), "2027-01-15T20:00");
  assert.equal(end("2027-01-15T18:00:00Z", 1), "2027-01-19T20:00", "and a holiday after it");
  assert.equal(end("2026-12-23T18:00:00Z", 1), "2026-12-28T20:00");
  for (let t = at("2026-12-23T00:00:00Z"); t < at("2027-12-01T00:00:00Z"); t += 3 * 3600) {
    for (const days of [1, 3, 7]) {
      const e = expiryFor(t, days, true)!;
      assert.ok(e >= t + days * 86400 - 4 * 3600 && e - t < 12 * 86400 - 3600, `${new Date(t * 1000).toISOString()} ${days}`);
    }
  }
  assert.equal(expiryFor(at("2027-12-30T00:00:00Z"), 7, true), null, "nothing past the end of the calendar");
  assert.equal(expiryFor(at("2027-01-08T18:00:01Z"), 1, false), at("2027-01-09T19:00:00Z"));
});

test("stocks are not sold across their results", () => {
  const at = (iso: string) => Date.parse(iso) / 1000;
  assert.equal(reportsBetween("most", at("2027-01-08T00:00:00Z"), at("2027-01-15T20:00:00Z")), false);
  assert.equal(reportsBetween("most", at("2027-01-14T00:00:00Z"), at("2027-01-21T20:00:00Z")), true);
  assert.equal(reportsBetween("most", at("2027-02-12T12:00:00Z"), at("2027-02-16T20:00:00Z")), true);
  assert.equal(reportsBetween("most", at("2027-02-13T01:00:00Z"), at("2027-02-16T20:00:00Z")), false);
  assert.equal(reportsBetween("nvidia", at("2027-02-13T01:00:00Z"), at("2027-02-16T20:00:00Z")), true);
  assert.equal(reportsBetween("none", at("2027-01-01T00:00:00Z"), at("2027-12-31T00:00:00Z")), false);
});

test("the chance shown matches the model", () => {
  for (const isCall of [true, false]) {
    const t = terms(isCall);
    const s = 0.5 * Math.sqrt((Number(t.expiry) - NOW) / (365 * 86400));
    const below = normCdf(Math.log(t.breakEven / 47_437.2) / s + s / 2);
    assert.ok(Math.abs(t.chance - (isCall ? 1 - below : below)) < 1e-9);
    assert.ok(t.chance > 0.2 && t.chance < 0.45, String(t.chance));
  }
});

test("sales stop when the hedge falls behind, even by a partial fill", () => {
  const p = { target: 1, notional: 100_000, spot: 50_000, allowed: 2500 };
  assert.equal(hedgeBehind({ ...p, position: 1 }), false);
  assert.equal(hedgeBehind({ ...p, position: 0.6 }), false);
  assert.equal(hedgeBehind({ ...p, position: 0.1 }), true);
  assert.equal(hedgeBehind({ ...p, notional: 0, target: 0, position: 0.1 }), true, "holding what nobody needs");
});

test("visitors are limited one by one", () => {
  let now = 0;
  const allow = limiter(2, 5, () => now);
  assert.deepEqual(Array.from({ length: 6 }, () => allow("a")), [true, true, true, true, true, false]);
  assert.equal(allow("b"), true);
  now = 1000;
  assert.deepEqual([allow("a"), allow("a"), allow("a")], [true, true, false]);
});

test("a failing source is asked rarely and the last answer is kept", async () => {
  let now = 0;
  let asked = 0;
  let down = false;
  const get = cache<number>(15_000, 100_000, () => now);
  const load = async () => { asked++; if (down) throw new Error("429"); return asked; };
  assert.deepEqual(await Promise.all([get("a", 1000, load), get("a", 1000, load)]), [1, 1], "asked once for both");
  now = 2000;
  down = true;
  for (let i = 0; i < 500; i++) assert.equal(await get("a", 1000, load), 1);
  assert.equal(asked, 2);
  await assert.rejects(get("b", 1000, load));
  for (let i = 0; i < 500; i++) await assert.rejects(get("b", 1000, load));
  assert.equal(asked, 3);
  now = 20_000;
  down = false;
  assert.equal(await get("a", 1000, load), 4);
  const run = queue(1, 2);
  const jobs = await Promise.allSettled([1, 2, 3].map((n) => run(async () => n)));
  assert.deepEqual(jobs.map((j) => j.status), ["fulfilled", "fulfilled", "rejected"]);
  assert.equal(await run(async () => 9), 9);
});

test("an option is worth its price less the markup at first, and its payout at the end", () => {
  const o = open(true);
  assert.ok(Math.abs(optionValue(o, 47_437.2, 0.5, NOW) - 25 / 1.15) < 1e-3);
  const strike = Number(o.strike) / 1e8;
  assert.equal(optionValue(o, strike - 1, 0.5, o.expiry), 0);
  assert.equal(optionValue(o, strike * 2, 0.5, o.expiry), 125);
});

test("volatility skips the unfinished hour and fills hours without trades", () => {
  const now = 1_800_003_000;
  const hour = Math.floor(now / 3600) * 3600;
  const candle = (t: number, close: number): Candle => [t, close, close, close, close];
  const flat = Array.from({ length: 340 }, (_, i) => candle(hour - (340 - i) * 3600, 100));
  assert.equal(recentVol([...flat, candle(hour, 500)], now), 0);
  assert.equal(recentVol(flat.filter((_, i) => i % 3 !== 1), now), 0);
  assert.throws(() => recentVol(flat.slice(-100), now));
  assert.equal(recentVol(flat, now, 100), 0);
  assert.ok(recentVol(flat, now, 105) > 0.2, "a jump counts before the hour is over");
});

test("test feeds publish only when something depends on them", () => {
  const feed = (at: number, price = 100): Feed => ({ address: "0x01", hub: "0x02", round: 5n, price, at });
  const bet = (over: Partial<Challenge>) => ({ status: "live", acceptedAt: NOW - 1000, startedAt: NOW - 900, endsAt: NOW + 1000, ...over }) as Challenge;
  const idle = (f: Feed, spot = 100) => feedDue(f, spot, NOW, false, [], []);
  assert.equal(idle({ ...feed(0), round: 0n }), true, "a new feed needs a first price");
  assert.equal(idle(feed(NOW - 90_000), 120), false, "no bets, nothing to pay for");
  assert.equal(feedDue(feed(NOW - 60), 100.2, NOW, true, [], []), false);
  assert.equal(feedDue(feed(NOW - 60), 100.3, NOW, true, [], []), true);
  assert.equal(feedDue(feed(NOW - 3600), 100, NOW, true, [], []), true);
  assert.equal(feedDue(feed(NOW - 60), 100, NOW, true, [NOW - 30], []), true, "an ended option waits for the next price");
  assert.equal(feedDue(feed(NOW - 20), 100, NOW, true, [NOW - 30], []), false);
  assert.equal(feedDue(feed(NOW - 60), 100, NOW, false, [], [bet({ status: "starting", acceptedAt: NOW - 40 })]), true);
  assert.equal(feedDue(feed(NOW - 60), 100, NOW, false, [], [bet({ status: "starting", acceptedAt: NOW - 20 })]), false, "too early to count");
  assert.equal(feedDue(feed(NOW - 2), 100, NOW, false, [], [bet({ status: "starting", acceptedAt: NOW - 40 })]), false);
  assert.equal(feedDue(feed(NOW - 60), 100.05, NOW, false, [], [bet({})]), false);
  assert.equal(feedDue(feed(NOW - 60), 100.15, NOW, false, [], [bet({})]), true);
  assert.equal(feedDue(feed(NOW - 120), 100, NOW, false, [], [bet({})]), true);
  assert.equal(feedDue(feed(NOW - 60), 100, NOW, false, [], [bet({ endsAt: NOW - 10 })]), false, "the price in force at the end is already there");
  assert.equal(feedDue(feed(NOW - 60), 120, NOW, false, [], [bet({ status: "won" }), bet({ status: "open" })]), false);
});

test("the chain sells round strikes the contract accepts, dearer than we take them back", () => {
  for (const [spot, strikeStep] of [[47_034, 1], [0.0495, 0.00001], [736.5, 0.01], [7.68, 0.001]]) {
    for (const vol of [0.2, 0.6, 1.4]) for (const days of [1, 3, 7]) {
      const v = { spot, vol, now: NOW, expiry: NOW + days * 86400 };
      const rows = chainRows(v, { strikeStep, markup: 0.15 });
      const [calls, puts] = [rows.filter((r) => r.call?.ask), rows.filter((r) => r.put?.ask)];
      assert.ok(calls.length >= 2 && puts.length >= 2, `${spot} at ${vol} for ${days} days`);
      assert.ok(rows.every((r) => r.call?.ask || r.put?.ask), "every strike shown is sold on one side");
      for (const r of rows) {
        // The contract refuses anything 2% past its own price, and that may be 1% from ours.
        if (r.call?.ask) assert.ok(r.strike >= spot * 0.99);
        if (r.put?.ask) assert.ok(r.strike <= spot * 1.01);
        for (const [s, up] of [[r.call, true], [r.put, false]] as const) {
          if (!s) continue;
          assert.equal(s.ask !== null, sellable(up, r.strike, v), "an ask means that it is sold");
          assert.ok(s.mark > s.bid && s.bid > 0, "bought earlier, it can still be given back");
          if (s.ask === null) continue;
          assert.ok(s.ask > s.mark);
          assert.ok(Math.abs(Math.abs(s.capPrice - r.strike) / s.ask - 5) < 1e-3, "five times the price at most");
          assert.ok(up ? s.delta > 0 && s.delta < 1 : s.delta < 0 && s.delta > -1);
          const t = makeTerms({ isCall: up, strike: r.strike, budget: 25, strikeStep, markup: 0.15, ...v });
          assert.equal(Number(t.strike), Math.round(r.strike * 1e8), "the strike shown is the strike sold");
        }
      }
      // Further strikes are cheaper.
      for (let i = 1; i < calls.length; i++) assert.ok(calls[i].call!.ask! < calls[i - 1].call!.ask!);
      for (let i = 1; i < puts.length; i++) assert.ok(puts[i].put!.ask! > puts[i - 1].put!.ask!);
    }
  }
  const v = { spot: 100, vol: 0.6, now: NOW, expiry: NOW + 86400 };
  for (const bad of [NaN, 0, -5, Infinity, 50, 98, 120]) assert.equal(sellable(true, bad, v), false, String(bad));
});

test("the Greeks match small moves of the price itself", () => {
  const [spot, years, vol] = [47_000, 3 / 365, 0.6];
  for (const [side, strike] of [["call", 48_000], ["put", 46_000]] as const) {
    const at = (s: number, y = years, v = vol) => cappedPrice(side, s, strike, 3500, y, v);
    const g = cappedGreeks(side, spot, strike, 3500, years, vol);
    const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a / b - 1) < 0.01, `${side} ${what}: ${a} vs ${b}`);
    near(g.delta, (at(spot + 1) - at(spot - 1)) / 2, "delta");
    near(g.gamma, (at(spot + 20) - 2 * at(spot) + at(spot - 20)) / 400, "gamma");
    near(g.vega, (at(spot, years, vol + 0.001) - at(spot, years, vol - 0.001)) / 0.2, "vega");
    near(g.theta, (at(spot, years - 1e-6) - at(spot, years + 1e-6)) / 2e-6 / 365, "theta");
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { cappedPrice } from "../../engine/src/pricing.ts";
import type { Challenge } from "../src/challenges.ts";
import { feedDue, type Feed } from "../src/feeds.ts";
import { hedgeOrder, optionValue, targetPosition, type OpenOption } from "../src/hedge.ts";
import { buildOrder, recentVol, subaccount, type Candle } from "../src/nado.ts";
import { makeTerms } from "../src/quote.ts";
import { roundAfter, roundAt, type Round } from "../src/rounds.ts";

const NOW = 1_800_000_123;
const terms = (isCall: boolean, over = {}) =>
  makeTerms({ isCall, spot: 47_437.2, vol: 0.5, budget: 25, days: 3, now: NOW, strikeStep: 1, markup: 0.15, ...over });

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

test("finds the round in force at any moment", async () => {
  const base = 1n << 64n;
  const rounds = Array.from({ length: 200 }, (_, i): Round => ({ id: base + BigInt(i + 1), price: BigInt(i), updatedAt: 1000 + i * 10 }));
  const get = async (id: bigint) => rounds[Number(id - base) - 1] ?? { id, price: 0n, updatedAt: 0 };
  const latest = rounds[199];
  for (let t = 1000; t < latest.updatedAt; t += 7) {
    const want = rounds.filter((r) => r.updatedAt <= t).at(-1);
    assert.equal((await roundAt(t, latest, get))?.id, want?.id, `at ${t}`);
  }
  assert.equal(await roundAt(latest.updatedAt, latest, get), null);
  assert.equal(await roundAt(999, latest, get), null);
  assert.equal((await roundAfter(1000, latest, get))?.price, 1n);
  assert.equal((await roundAfter(1009, latest, get))?.price, 1n);
  assert.equal(await roundAfter(latest.updatedAt, latest, get), null);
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
});

test("test feeds publish only when something depends on them", () => {
  const feed = (at: number, price = 100): Feed => ({ address: "0x01", hub: "0x02", round: 5n, price, at });
  const bet = (over: Partial<Challenge>) => ({ status: "live", acceptedAt: NOW - 1000, endsAt: NOW + 1000, ...over }) as Challenge;
  const idle = (f: Feed, spot = 100) => feedDue(f, spot, NOW, false, [], []);
  assert.equal(idle({ ...feed(0), round: 0n }), true, "a new feed needs a first price");
  assert.equal(idle(feed(NOW - 90_000), 120), false, "no bets, nothing to pay for");
  assert.equal(feedDue(feed(NOW - 60), 100.2, NOW, true, [], []), false);
  assert.equal(feedDue(feed(NOW - 60), 100.3, NOW, true, [], []), true);
  assert.equal(feedDue(feed(NOW - 3600), 100, NOW, true, [], []), true);
  assert.equal(feedDue(feed(NOW - 60), 100, NOW, true, [NOW - 30], []), true, "an ended option waits for the next price");
  assert.equal(feedDue(feed(NOW - 20), 100, NOW, true, [NOW - 30], []), false);
  assert.equal(feedDue(feed(NOW - 60), 100, NOW, false, [], [bet({ status: "starting", acceptedAt: NOW - 5 })]), true);
  assert.equal(feedDue(feed(NOW - 2), 100, NOW, false, [], [bet({ status: "starting", acceptedAt: NOW - 5 })]), false);
  assert.equal(feedDue(feed(NOW - 60), 100.05, NOW, false, [], [bet({})]), false);
  assert.equal(feedDue(feed(NOW - 60), 100.15, NOW, false, [], [bet({})]), true);
  assert.equal(feedDue(feed(NOW - 120), 100, NOW, false, [], [bet({})]), true);
  assert.equal(feedDue(feed(NOW - 60), 100, NOW, false, [], [bet({ endsAt: NOW - 10 })]), true);
  assert.equal(feedDue(feed(NOW - 60), 120, NOW, false, [], [bet({ status: "won" }), bet({ status: "open" })]), false);
});

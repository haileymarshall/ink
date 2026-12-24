import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { A, feedOf, world } from "./fake.ts";
const bets = await import("../src/challenges.ts");
const desk = await import("../src/desk.ts");
const { makeTerms } = await import("../src/quote.ts");

const errors: string[] = [];
console.error = (x: unknown) => { errors.push(String(x)); };
console.log = () => {};
const start = world.chainNow;
const usd = (n: number) => BigInt(Math.round(n * 1e8));
const option = (expiry: number) => {
  const t = makeTerms({ isCall: true, spot: 1500, vol: 0.6, budget: 200, expiry: world.chainNow + 86400, now: world.chainNow, strikeStep: 0.1, markup: 0.15 });
  return { buyer: A(7), marketId: 1, expiry, isCall: true, closed: false, phase: 0, strike: t.strike, size: t.size, premium: t.premium, maxPayout: t.maxPayout };
};
const bet = (over: object) => ({
  maker: A(1), marketId: 0, duration: 3600, makerUp: true, status: 1, feeBps: 0, taker: A(2), joinBy: start + 900, acceptedAt: start, phase: 0,
  opponent: A(0), stake: 500_000_000n, startPrice: 0n, endPrice: 0n, winner: A(0), startedAt: 0, ...over,
});
const sent = () => world.sent.map((s) => s.fn);

beforeEach(() => { world.sent.length = 0; });

test("starts and pays while Nado refuses every request", async () => {
  world.nadoDown = true;
  await desk.init();
  await bets.refresh();
  const eth = desk.markets[1];
  assert.equal(eth.spot, 1500, "shows the network's own price until Nado answers");
  assert.ok(desk.notReady(eth), "but sells nothing on it");

  world.options.push(option(start + 60));
  await desk.refreshDesk();
  world.chainNow = start + 90;
  await desk.refreshClock();
  await desk.settleExpired();
  assert.deepEqual(world.sent, [{ fn: "settle", args: [0n, [2n]] }]);
  world.options[0].closed = true;
  await desk.refreshDesk();
});

test("one market with an old price does not stop the others", async () => {
  world.nadoDown = false;
  world.stale = 126; // AMD
  await desk.refreshPrices();
  await desk.refreshHistory();
  assert.equal(desk.notReady(desk.markets[0]), null);
  assert.ok(desk.notReady(desk.markets[17]));
  world.stale = 0;
  await desk.refreshPrices();
  assert.equal(desk.notReady(desk.markets[17]), null);
});

test("nothing is published, sold or hedged on an old price", async () => {
  const m = desk.markets[1];
  world.options.push(option(world.chainNow + 86400));
  world.challenges.push(bet({ marketId: 1, acceptedAt: world.chainNow - 40 }));
  await desk.refreshDesk();
  await bets.refresh();
  world.nadoDown = true;
  m.spotAt -= 60;
  const orders = world.orders;
  await desk.publishTestFeeds(bets.all);
  assert.deepEqual(sent(), []);
  world.nadoDown = false;
  await desk.hedge();
  assert.equal(world.orders, orders);
  assert.match(m.hedgeError!, /fresh price/);

  await desk.refreshPrices();
  await desk.publishTestFeeds(bets.all);
  assert.deepEqual(sent(), ["publish"]);
  await bets.advance();
  assert.deepEqual(world.sent[1], { fn: "start", args: [0n, 3n] });
  world.challenges[0].status = 4;
  await bets.refresh();
});

test("a partly filled hedge stops sales", async () => {
  const m = desk.markets[1];
  for (let i = 0; i < 24; i++) world.options.push(option(world.chainNow + 86400));
  await desk.refreshDesk();
  assert.equal(desk.behind(m), true, "even before the next look at the hedge");
  world.fill = 0.1;
  await desk.hedge();
  assert.match(m.hedgeError!, /part of the order/);
  assert.equal(desk.behind(m), true);
  world.fill = 1;
  await desk.hedge();
  assert.equal(m.hedgeError, null);
  assert.equal(desk.behind(m), false);
  assert.ok(errors.some((e) => e.includes("hedge ETH: only part")), "and it is written to the log");
});

test("a stopped network stops sales", () => {
  const m = desk.markets[0];
  assert.equal(desk.notReady(m), null);
  const now = desk.status.now;
  desk.status.now = Math.floor(Date.now() / 1000) - 61;
  assert.match(desk.notReady(m)!, /network/);
  desk.status.now = now;
});

test("a server that comes back late still pays, and refunds only without a price", async () => {
  for (const o of world.options) o.closed = true;
  const end = world.chainNow + 3600;
  const rounds = world.rounds.get(feedOf(0))!;
  rounds.push({ price: usd(48_000), at: end - 20 }, { price: usd(49_000), at: end + 20 });
  const inTime = BigInt(rounds.length - 1);
  world.options.push({ ...option(end), marketId: 0 });
  world.challenges.push(
    bet({ status: 2, startPrice: usd(47_000), startedAt: end - 3600 }), // 1, has a price
    bet({ marketId: 2, status: 2, startPrice: usd(100), startedAt: end - 3600 }), // 2, nothing for an hour before its end
    bet({ marketId: 2, acceptedAt: end }), // 3, nothing published after joining
  );
  world.chainNow = end + 20 * 86400;
  await desk.refreshClock();
  await desk.refreshDesk();
  await bets.refresh();
  await bets.advance();
  assert.deepEqual(world.sent, [
    { fn: "finish", args: [1n, [inTime]] },
    { fn: "refund", args: [2n, [2n]] },
    { fn: "refund", args: [3n, [2n]] },
  ]);
  world.sent.length = 0;
  await desk.settleExpired();
  assert.deepEqual(world.sent.find((s) => s.args[0] === 26n), { fn: "settle", args: [26n, [inTime]] });
});

test("Nado's order book is passed on as plain numbers", async () => {
  assert.deepEqual(await (await import("../src/nado.ts")).book("http://archive", 2, 1), { bids: [[99, 2]], asks: [[101, 3]] });
});

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { Address } from "viem";
import { deskAbi, feedAbi, hubAbi } from "./abi.ts";
import { account, config, desk, message, pub, send } from "./chain.ts";
import { challenges, type Challenge } from "./challenges.ts";
import * as cfg from "./config.ts";
import { feedDue, type Feed } from "./feeds.ts";
import { hedgeOrder, optionValue, targetPosition, type OpenOption } from "./hedge.ts";
import * as nado from "./nado.ts";
import { roundAt, type Round } from "./rounds.ts";

export interface Market extends cfg.MarketConfig {
  id: number;
  /** Settles options. */
  feed: Feed;
  /** Settles bets between people. Often the same feed. */
  betFeed: Feed;
  open: boolean;
  betsOpen: boolean;
  spot: number;
  vol: number;
  hourly: nado.Candle[];
  target: number;
  sold: number;
  position: number;
  hedgeError: string | null;
}

interface Tracked extends OpenOption {
  /** Unique across both contracts. */
  key: string;
  desk: Address;
  closed: boolean;
  /** Closed early by the buyer. */
  cashedOut: boolean;
  openedAt: number | null;
  settlementPrice: number | null;
  payout: number | null;
}

export const markets: Market[] = [];
/** One entry per options contract: the current one, then the one it replaced if that still has options. */
const books = [config.desk, ...(config.oldDesk ? [config.oldDesk] : [])].map((address, i) => ({
  address,
  prefix: i === 0 ? "" : "old-",
  options: [] as Tracked[],
  opened: loadOpened(address),
}));
export const allOptions = () => books.flatMap((b) => b.options).sort((a, b) => (a.openedAt ?? 0) - (b.openedAt ?? 0));
const feeds = new Map<Address, Feed>();
export const status = { now: 0, pricedAt: 0, paused: false, freeReserve: 0n, locked: 0n, usd: "0x" as Address };
let products: Map<number, nado.Product>;

// The contract does not store when an option was bought, so remember when it was first seen.
function loadOpened(address: Address): Record<string, number> {
  try {
    return JSON.parse(readFileSync(openedFile(address), "utf8"));
  } catch (e: any) {
    if (e.code !== "ENOENT") throw e;
    return {};
  }
}
function openedFile(address: Address) {
  return new URL(`../data/opened-${address}.json`, import.meta.url);
}

export const toRound = (r: readonly [bigint, bigint, bigint, bigint, bigint]): Round => ({ id: r[0], price: r[1], updatedAt: Number(r[3]) });

export async function init() {
  const [chainId, usd, count, betCount, info] = await Promise.all([
    pub.getChainId(),
    pub.readContract({ ...desk, functionName: "usd" }),
    pub.readContract({ ...desk, functionName: "marketCount" }),
    pub.readContract({ ...challenges, functionName: "marketCount" }),
    nado.products(config.gateway),
  ]);
  if (chainId !== cfg.CHAIN_ID) throw new Error("RPC_URL is not Ink Sepolia");
  if (count !== betCount) throw new Error("the two contracts list different markets");
  status.usd = usd;
  products = info;
  await Promise.all(
    cfg.MARKETS.slice(0, Number(count)).map(async (m, id) => {
      const [[feed, , open], [betFeed, , betsOpen]] = await Promise.all([
        pub.readContract({ ...desk, functionName: "markets", args: [BigInt(id)] }),
        pub.readContract({ ...challenges, functionName: "markets", args: [BigInt(id)] }),
      ]);
      markets[id] = {
        ...m, id, open, betsOpen, feed: await track(feed), betFeed: await track(betFeed), spot: 0, vol: 0, hourly: [],
        target: 0, sold: 0, position: 0, hedgeError: null,
      };
    }),
  );
  if (config.oldDesk) {
    // Old options are paid from the feeds listed here, so both contracts must agree on them.
    const old = { address: config.oldDesk, abi: deskAbi } as const;
    const listed = Number(await pub.readContract({ ...old, functionName: "marketCount" }));
    for (let id = 0; id < listed; id++) {
      const [feed] = await pub.readContract({ ...old, functionName: "markets", args: [BigInt(id)] });
      if (feed !== markets[id].feed.address) throw new Error(`the old contract uses another feed for ${markets[id].symbol}`);
    }
  }
  await Promise.all([refreshPrices(), refreshHistory(), refreshDesk()]);
}

async function track(address: Address): Promise<Feed> {
  const hub = await ownHub(address);
  if (!feeds.has(address)) feeds.set(address, { address, hub, round: 0n, price: 0, at: 0 });
  return feeds.get(address)!;
}

async function ownHub(feed: Address): Promise<Address | null> {
  const hub = await pub.readContract({ address: feed, abi: feedAbi, functionName: "hub" }).catch(() => null);
  if (!hub) return null; // a Chainlink feed
  const owner = await pub.readContract({ address: hub, abi: hubAbi, functionName: "owner" });
  return owner === account.address ? hub : null;
}

export async function refreshPrices() {
  const tracked = [...feeds.values()];
  const [block, prices, rounds] = await Promise.all([
    pub.getBlock(),
    nado.indexPrices(config.archive, markets.map((m) => m.productId)),
    Promise.all(tracked.map((f) => pub.readContract({ address: f.address, abi: feedAbi, functionName: "latestRoundData" }))),
  ]);
  status.now = Math.max(status.now, Number(block.timestamp));
  for (const m of markets) m.spot = prices.get(m.productId)!;
  tracked.forEach((f, i) => Object.assign(f, { round: rounds[i][0], price: Number(rounds[i][1]) / 1e8, at: Number(rounds[i][3]) }));
  status.pricedAt = Date.now();
}

export async function refreshHistory() {
  await Promise.all(
    markets.map(async (m) => {
      m.hourly = await nado.candles(config.archive, m.productId, 3600, nado.VOL_HOURS + 14);
      m.vol = Math.max(cfg.MIN_VOL, nado.recentVol(m.hourly, Date.now() / 1000));
    }),
  );
}

export async function refreshDesk() {
  const [paused, free, locked] = await Promise.all([
    pub.readContract({ ...desk, functionName: "paused" }),
    pub.readContract({ ...desk, functionName: "freeReserve" }),
    pub.readContract({ ...desk, functionName: "locked" }),
  ]);
  Object.assign(status, { paused, freeReserve: free, locked });
  await Promise.all(books.map(refreshBook));
}

async function refreshBook(book: (typeof books)[number]) {
  const desk = { address: book.address, abi: deskAbi } as const;
  const { options, opened } = book;
  const count = await pub.readContract({ ...desk, functionName: "optionCount" });
  const unfinished = Array.from({ length: Number(count) }, (_, i) => i).filter((i) => !options[i]?.closed);
  let added = false;
  await Promise.all(
    unfinished.map(async (i) => {
      const o = await pub.readContract({ ...desk, functionName: "getOption", args: [BigInt(i)] });
      let settlementPrice: number | null = null;
      let payout: number | null = null;
      let cashedOut = false;
      if (o.closed && book.address === config.desk) {
        const paid = await pub.readContract({ ...desk, functionName: "cashedOut", args: [BigInt(i)] });
        cashedOut = paid > 0n;
        if (cashedOut) payout = Number(paid) / 1e6;
      }
      if (o.closed && !cashedOut) {
        const price = await pub.readContract({ ...desk, functionName: "settlementPrice", args: [BigInt(o.marketId), BigInt(o.expiry)] });
        if (price > 0n) {
          settlementPrice = Number(price) / 1e8;
          payout = Number(await pub.readContract({ ...desk, functionName: "payoutAt", args: [BigInt(i), price] })) / 1e6;
        } else payout = Number(o.premium) / 1e6;
      } else if (!o.closed && opened[i] === undefined && status.now > 0) {
        opened[i] = status.now;
        added = true;
      }
      options[i] = { ...o, id: BigInt(i), key: `${book.prefix}${i}`, desk: book.address, cashedOut, openedAt: opened[i] ?? null, settlementPrice, payout };
    }),
  );
  if (added) {
    mkdirSync(new URL(".", openedFile(book.address)), { recursive: true });
    writeFileSync(openedFile(book.address), JSON.stringify(opened));
  }
}

/** Keeps test feeds close to the market. Chainlink feeds look after themselves. */
export async function publishTestFeeds(bets: Challenge[]) {
  const open = allOptions().filter((o) => !o.closed);
  const due = markets.flatMap((m) =>
    [...new Set([m.feed, m.betFeed])]
      .filter((f) => {
        const forOptions = f === m.feed;
        const ends = forOptions ? open.filter((o) => o.marketId === m.id).map((o) => o.expiry) : [];
        return f.hub && feedDue(f, m.spot, status.now, forOptions, ends, f === m.betFeed ? bets.filter((b) => b.marketId === m.id) : []);
      })
      .map((f) => ({ ...f, spot: m.spot })),
  );
  for (const hub of new Set(due.map((f) => f.hub!))) {
    const mine = due.filter((f) => f.hub === hub);
    const args = [mine.map((f) => f.address), mine.map((f) => BigInt(Math.round(f.spot * 1e8)))];
    await send({ address: hub, abi: hubAbi, functionName: "publish", args });
  }
}

export async function hedge() {
  let held: Map<number, bigint> | null = null;
  let failure: string | null = null;
  try {
    held = await nado.positions(config.gateway, account.address);
    if (!held) failure = "hedge account has no funds yet";
  } catch (e) {
    failure = message(e);
  }
  const options = allOptions();
  for (const m of markets) {
    const open = options.filter((o) => !o.closed && o.marketId === m.id);
    const { units, notional } = targetPosition(open, m.spot, m.vol, status.now);
    m.target = units;
    m.sold = notional;
    if (!held) {
      m.hedgeError = failure;
      continue;
    }
    const position = held.get(m.productId) ?? 0n;
    m.position = Number(position) / 1e18;
    const info = products.get(m.productId)!;
    const amount = hedgeOrder({ target: units, notional, position, spot: m.spot, ...info });
    if (amount === 0n) {
      m.hedgeError = null;
      continue;
    }
    try {
      const limit = m.spot * (amount > 0n ? 1 + cfg.HEDGE_SLIPPAGE : 1 - cfg.HEDGE_SLIPPAGE);
      const order = nado.buildOrder({ owner: account.address, amount, limit, priceIncrement: info.priceIncrement, now: Date.now() });
      await nado.placeOrder(config.gateway, account, m.productId, order);
      const after = (await nado.positions(config.gateway, account.address))?.get(m.productId) ?? 0n;
      console.log(`hedge ${m.symbol}: ordered ${Number(amount) / 1e18}, position ${m.position} -> ${Number(after) / 1e18}`);
      m.position = Number(after) / 1e18;
      m.hedgeError = after === position ? "order did not fill within the price limit" : null;
    } catch (e) {
      m.hedgeError = message(e);
    }
  }
}

export async function settleExpired() {
  for (const o of allOptions()) {
    if (o.closed || o.expiry >= status.now) continue;
    try {
      await settleOne(o);
    } catch (e) {
      console.error(`option ${o.key}: ${message(e)}`);
    }
  }
}

async function settleOne(o: Tracked) {
  const desk = { address: o.desk, abi: deskAbi } as const;
  const key = [BigInt(o.marketId), BigInt(o.expiry)] as const;
  let price = await pub.readContract({ ...desk, functionName: "settlementPrice", args: key });
  if (price === 0n) {
    if (status.now > o.expiry + 7 * 86400) {
      await send({ ...desk, functionName: "refund", args: [o.id] });
      console.log(`refunded option ${o.key}`);
      return;
    }
    const feed = { address: markets[o.marketId].feed.address, abi: feedAbi } as const;
    const latest = toRound(await pub.readContract({ ...feed, functionName: "latestRoundData" }));
    const round = await roundAt(o.expiry, latest, async (id) =>
      toRound(await pub.readContract({ ...feed, functionName: "getRoundData", args: [id] })),
    );
    if (!round) return; // the feed has not published since expiry
    await send({ ...desk, functionName: "recordPrice", args: [...key, round.id] });
    price = round.price;
  }
  await send({ ...desk, functionName: "settle", args: [o.id] });
  console.log(`settled option ${o.key} at ${Number(price) / 1e8}`);
}

/** What we pay, in dollars, to close an option now. Null when it cannot be closed early. */
export function cashOutValue(o: Tracked): number | null {
  if (o.closed || o.desk !== config.desk || o.expiry - status.now < cfg.CASH_OUT_STOP) return null;
  const m = markets[o.marketId];
  const cents = Math.floor(optionValue(o, m.spot, m.vol, status.now) * (1 - cfg.CASH_OUT_FEE) * 100);
  return cents > 0 ? cents / 100 : null;
}

/** Plain numbers for the site. */
export function describe(o: Tracked) {
  const m = markets[o.marketId];
  const size = Number(o.size) / 1e18;
  const strike = Number(o.strike) / 1e8;
  const cost = Number(o.premium) / 1e6;
  const max = Number(o.maxPayout) / 1e6;
  const sign = o.isCall ? 1 : -1;
  return {
    id: o.key, buyer: o.buyer, market: m.symbol, up: o.isCall, strike, size, cost, max,
    breakEven: strike + (sign * cost) / size, capPrice: strike + (sign * max) / size,
    expiry: o.expiry, openedAt: o.openedAt, closed: o.closed, settlementPrice: o.settlementPrice, payout: o.payout,
    cashedOut: o.cashedOut, cashOut: cashOutValue(o),
    value: o.closed ? null : optionValue(o, m.spot, m.vol, status.now),
  };
}

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { Address } from "viem";
import { feedAbi, hubAbi } from "./abi.ts";
import { account, config, desk, message, pub, send } from "./chain.ts";
import * as cfg from "./config.ts";
import { hedgeOrder, optionValue, targetPosition, type OpenOption } from "./hedge.ts";
import * as nado from "./nado.ts";
import { roundAt, type Round } from "./rounds.ts";

export interface Market extends cfg.MarketConfig {
  id: number;
  feed: Address;
  /** Set when the feed is a test feed this server writes to. */
  hub: Address | null;
  open: boolean;
  spot: number;
  feedPrice: number;
  feedAt: number;
  vol: number;
  hourly: nado.Candle[];
  target: number;
  sold: number;
  position: number;
  hedgeError: string | null;
}

interface Tracked extends OpenOption {
  closed: boolean;
  openedAt: number | null;
  settlementPrice: number | null;
  payout: number | null;
}

export const markets: Market[] = [];
export const options: Tracked[] = [];
export const status = { now: 0, pricedAt: 0, paused: false, freeReserve: 0n, locked: 0n, usd: "0x" as Address };
let products: Map<number, nado.Product>;

// The contract does not store when an option was bought, so remember when it was first seen.
const openedDir = new URL("../data/", import.meta.url);
const openedFile = new URL(`opened-${config.desk}.json`, openedDir);
let opened: Record<string, number> = {};
try {
  opened = JSON.parse(readFileSync(openedFile, "utf8"));
} catch (e: any) {
  if (e.code !== "ENOENT") throw e;
}

const toRound = (r: readonly [bigint, bigint, bigint, bigint, bigint]): Round => ({ id: r[0], price: r[1], updatedAt: Number(r[3]) });

export async function init() {
  const [chainId, usd, count, info] = await Promise.all([
    pub.getChainId(),
    pub.readContract({ ...desk, functionName: "usd" }),
    pub.readContract({ ...desk, functionName: "marketCount" }),
    nado.products(config.gateway),
  ]);
  if (chainId !== cfg.CHAIN_ID) throw new Error("RPC_URL is not Ink Sepolia");
  status.usd = usd;
  products = info;
  await Promise.all(
    cfg.MARKETS.slice(0, Number(count)).map(async (m, id) => {
      const [feed, , open] = await pub.readContract({ ...desk, functionName: "markets", args: [BigInt(id)] });
      markets[id] = {
        ...m, id, feed, open, hub: await ownHub(feed), spot: 0, feedPrice: 0, feedAt: 0, vol: 0, hourly: [],
        target: 0, sold: 0, position: 0, hedgeError: null,
      };
    }),
  );
  await Promise.all([refreshPrices(), refreshHistory(), refreshDesk()]);
}

async function ownHub(feed: Address): Promise<Address | null> {
  const hub = await pub.readContract({ address: feed, abi: feedAbi, functionName: "hub" }).catch(() => null);
  if (!hub) return null; // a Chainlink feed
  const owner = await pub.readContract({ address: hub, abi: hubAbi, functionName: "owner" });
  return owner === account.address ? hub : null;
}

export async function refreshPrices() {
  const [block, prices, feeds] = await Promise.all([
    pub.getBlock(),
    nado.indexPrices(config.archive, markets.map((m) => m.productId)),
    Promise.all(markets.map((m) => pub.readContract({ address: m.feed, abi: feedAbi, functionName: "latestRoundData" }))),
  ]);
  status.now = Math.max(status.now, Number(block.timestamp));
  markets.forEach((m, i) => {
    m.spot = prices.get(m.productId)!;
    m.feedPrice = Number(feeds[i][1]) / 1e8;
    m.feedAt = Number(feeds[i][3]);
  });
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
  const [count, paused, free, locked] = await Promise.all([
    pub.readContract({ ...desk, functionName: "optionCount" }),
    pub.readContract({ ...desk, functionName: "paused" }),
    pub.readContract({ ...desk, functionName: "freeReserve" }),
    pub.readContract({ ...desk, functionName: "locked" }),
  ]);
  Object.assign(status, { paused, freeReserve: free, locked });
  const unfinished = Array.from({ length: Number(count) }, (_, i) => i).filter((i) => !options[i]?.closed);
  let added = false;
  await Promise.all(
    unfinished.map(async (i) => {
      const o = await pub.readContract({ ...desk, functionName: "getOption", args: [BigInt(i)] });
      let settlementPrice: number | null = null;
      let payout: number | null = null;
      if (o.closed) {
        const price = await pub.readContract({ ...desk, functionName: "settlementPrice", args: [BigInt(o.marketId), BigInt(o.expiry)] });
        if (price > 0n) {
          settlementPrice = Number(price) / 1e8;
          payout = Number(await pub.readContract({ ...desk, functionName: "payoutAt", args: [BigInt(i), price] })) / 1e6;
        } else payout = Number(o.premium) / 1e6;
      } else if (opened[i] === undefined && status.now > 0) {
        opened[i] = status.now;
        added = true;
      }
      options[i] = { ...o, id: BigInt(i), openedAt: opened[i] ?? null, settlementPrice, payout };
    }),
  );
  if (added) {
    mkdirSync(openedDir, { recursive: true });
    writeFileSync(openedFile, JSON.stringify(opened));
  }
}

/** Keeps test feeds close to the market. Chainlink feeds look after themselves. */
export async function publishTestFeeds() {
  const due = markets.filter(
    (m) => m.hub && (Math.abs(m.feedPrice / m.spot - 1) > cfg.PUBLISH_GAP || status.now - m.feedAt >= cfg.PUBLISH_SECONDS),
  );
  for (const hub of new Set(due.map((m) => m.hub!))) {
    const mine = due.filter((m) => m.hub === hub);
    const args = [mine.map((m) => m.feed), mine.map((m) => BigInt(Math.round(m.spot * 1e8)))];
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
  for (const o of options) {
    if (o.closed || o.expiry >= status.now) continue;
    try {
      await settleOne(o);
    } catch (e) {
      console.error(`option ${o.id}: ${message(e)}`);
    }
  }
}

async function settleOne(o: Tracked) {
  const key = [BigInt(o.marketId), BigInt(o.expiry)] as const;
  let price = await pub.readContract({ ...desk, functionName: "settlementPrice", args: key });
  if (price === 0n) {
    if (status.now > o.expiry + 7 * 86400) {
      await send({ ...desk, functionName: "refund", args: [o.id] });
      console.log(`refunded option ${o.id}`);
      return;
    }
    const feed = { address: markets[o.marketId].feed, abi: feedAbi } as const;
    const latest = toRound(await pub.readContract({ ...feed, functionName: "latestRoundData" }));
    const round = await roundAt(o.expiry, latest, async (id) =>
      toRound(await pub.readContract({ ...feed, functionName: "getRoundData", args: [id] })),
    );
    if (!round) return; // the feed has not published since expiry
    await send({ ...desk, functionName: "recordPrice", args: [...key, round.id] });
    price = round.price;
  }
  await send({ ...desk, functionName: "settle", args: [o.id] });
  console.log(`settled option ${o.id} at ${Number(price) / 1e8}`);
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
    id: Number(o.id), buyer: o.buyer, market: m.symbol, up: o.isCall, strike, size, cost, max,
    breakEven: strike + (sign * cost) / size, capPrice: strike + (sign * max) / size,
    expiry: o.expiry, openedAt: o.openedAt, closed: o.closed, settlementPrice: o.settlementPrice, payout: o.payout,
    value: o.closed ? null : optionValue(o, m.spot, m.vol, status.now),
  };
}

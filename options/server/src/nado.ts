import { randomInt } from "node:crypto";
import { concatHex, pad, stringToHex, toHex, type Address, type Hex, type PrivateKeyAccount } from "viem";
import { realizedVol } from "../../engine/src/volatility.ts";
import { CHAIN_ID } from "./config.ts";
import { queue } from "./limits.ts";

/** Plain wording for the refusals that depend on the market rather than on the order. */
const REFUSALS: Record<number, string> = {
  2056: "Nobody on Nado is offering a fair price right now",
  2070: "Nado is not taking new positions in this market",
  2122: "Nado only takes separately funded positions in this market",
};

async function post(url: string, body: unknown): Promise<any> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Nado ${res.status}: ${text.slice(0, 200)}`);
  const json = JSON.parse(text);
  if (json.status === "failure") throw new Error(REFUSALS[json.error_code] ?? `Nado: ${json.error} (${json.error_code})`);
  return json;
}

/** Newest prices, and when Nado last updated each one. One bad market never hides the others. */
export async function indexPrices(archive: string, productIds: number[]): Promise<Map<number, { price: number; at: number }>> {
  const r = await post(archive, { perp_prices: { product_ids: productIds } });
  const out = new Map<number, { price: number; at: number }>();
  for (const id of productIds) {
    const price = Number(r[id]?.index_price_x18) / 1e18;
    const at = Number(r[id]?.update_time);
    if (price > 0 && at > 0) out.set(id, { price, at: Math.min(at, Date.now() / 1000) });
  }
  return out;
}

/** What holding a long position costs per day, as a fraction of its size. */
export async function fundingRates(archive: string, productIds: number[]): Promise<Map<number, number>> {
  const r = await post(archive, { funding_rates: { product_ids: productIds } });
  return new Map(productIds.filter((id) => r[id]).map((id) => [id, Number(r[id].funding_rate_x18) / 1e18]));
}

/** [open time, open, high, low, close], oldest first. */
export type Candle = [number, number, number, number, number];

export async function candles(archive: string, productId: number, granularity: number, limit: number): Promise<Candle[]> {
  const r = await post(archive, { candlesticks: { product_id: productId, granularity, limit } });
  const x = (v: string) => Number(v) / 1e18;
  return r.candlesticks
    .map((c: any): Candle => [Number(c.timestamp), x(c.open_x18), x(c.high_x18), x(c.low_x18), x(c.close_x18)])
    .sort((a: Candle, b: Candle) => a[0] - b[0]);
}

/** Every request for history goes through here, so that visitors opening charts cannot use up our share of Nado. */
export const queued = queue(120, 60);

export const VOL_HOURS = 336;

/**
 * Two weeks of hourly moves, the same estimate the backtest prices with. Hours without trades repeat the last price.
 * `spot` adds the move since the last full hour, so a jump raises prices at once and not on the next hour.
 */
export function recentVol(hourly: Candle[], now: number, spot?: number): number {
  const closes = new Map(hourly.map((c) => [c[0], c[4]]));
  const lastHour = Math.floor(now / 3600) * 3600 - 3600;
  const first = lastHour - VOL_HOURS * 3600;
  let price = hourly.findLast((c) => c[0] <= first)?.[4];
  if (price === undefined) throw new Error("not enough hourly candles to estimate volatility");
  const prices: number[] = [];
  for (let t = first; t <= lastHour; t += 3600) prices.push((price = closes.get(t) ?? price));
  const vol = realizedVol(prices, prices.length - 1, VOL_HOURS, 1, 3600);
  if (!spot) return vol;
  prices.push(spot);
  return Math.max(vol, realizedVol(prices, prices.length - 1, VOL_HOURS, 1, 3600));
}

export const subaccount = (owner: Address, name = "default"): Hex =>
  concatHex([owner, pad(stringToHex(name), { dir: "right", size: 12 })]);

export interface Product {
  sizeIncrement: bigint;
  priceIncrement: bigint;
  minOrderUsd: number;
}

export async function products(gateway: string): Promise<Map<number, Product>> {
  const r = await post(`${gateway}/query`, { type: "symbols" });
  return new Map(
    Object.values<any>(r.data.symbols).map((s) => [
      s.product_id,
      {
        sizeIncrement: BigInt(s.size_increment),
        priceIncrement: BigInt(s.price_increment_x18),
        minOrderUsd: Number(s.min_size) / 1e18,
      },
    ]),
  );
}

/** [price, size], best first. */
export interface Book { bids: [number, number][]; asks: [number, number][] }

export async function book(gateway: string, productId: number, depth: number): Promise<Book> {
  const { data } = await post(`${gateway}/query`, { type: "market_liquidity", product_id: productId, depth });
  const side = (rows: [string, string][]) => rows.slice(0, depth).map(([p, s]): [number, number] => [Number(p) / 1e18, Number(s) / 1e18]);
  return { bids: side(data.bids), asks: side(data.asks) };
}

/** Perp positions by product id, or null when the hedge account has never been funded. */
export async function positions(gateway: string, owner: Address): Promise<Map<number, bigint> | null> {
  const r = await post(`${gateway}/query`, { type: "subaccount_info", subaccount: subaccount(owner) });
  if (!r.data.exists) return null;
  return new Map(r.data.perp_balances.map((b: any) => [b.product_id, BigInt(b.balance.amount)]));
}

const IOC = 1n | (1n << 9n);

export function buildOrder(p: { owner: Address; amount: bigint; limit: number; priceIncrement: bigint; now: number }) {
  const raw = BigInt(Math.round(p.limit * 1e6)) * 10n ** 12n;
  // Round towards the spot price so the slippage limit is never exceeded.
  const down = (raw / p.priceIncrement) * p.priceIncrement;
  const priceX18 = p.amount > 0n || down === raw ? down : down + p.priceIncrement;
  return {
    sender: subaccount(p.owner),
    priceX18,
    amount: p.amount,
    expiration: BigInt(Math.floor(p.now / 1000) + 60),
    nonce: (BigInt(p.now + 10_000) << 20n) + BigInt(randomInt(1 << 20)),
    appendix: IOC,
  };
}

const orderTypes = {
  Order: [
    { name: "sender", type: "bytes32" },
    { name: "priceX18", type: "int128" },
    { name: "amount", type: "int128" },
    { name: "expiration", type: "uint64" },
    { name: "nonce", type: "uint64" },
    { name: "appendix", type: "uint128" },
  ],
} as const;

/** Sends an immediate-or-cancel order. Whatever does not fill at once is dropped. */
export async function placeOrder(
  gateway: string,
  account: PrivateKeyAccount,
  productId: number,
  order: ReturnType<typeof buildOrder>,
): Promise<string> {
  const signature = await account.signTypedData({
    domain: { name: "Nado", version: "0.0.1", chainId: CHAIN_ID, verifyingContract: toHex(productId, { size: 20 }) },
    types: orderTypes,
    primaryType: "Order",
    message: order,
  });
  const r = await post(`${gateway}/execute`, {
    place_order: {
      product_id: productId,
      order: {
        sender: order.sender,
        priceX18: String(order.priceX18),
        amount: String(order.amount),
        expiration: String(order.expiration),
        nonce: String(order.nonce),
        appendix: String(order.appendix),
      },
      signature,
    },
  });
  return r.data.digest;
}

import { mkdirSync, writeFileSync } from "node:fs";
import { MARKETS, STEP_SECONDS, type History, type Market } from "./markets.ts";

const ARCHIVE = "https://archive.prod.nado.xyz/v1";
const GATEWAY = "https://gateway.prod.nado.xyz/v1/query";
const DAYS = 420;
const PAGE = 500;
const DATA = new URL("../data/", import.meta.url);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function request(url: string, body?: unknown): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(20_000),
      ...(body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
    if (res.ok) return res.json();
    const text = await res.text();
    if ((res.status !== 429 && res.status < 500) || attempt >= 6) {
      throw new Error(`${url} ${res.status}: ${text.slice(0, 200)}`);
    }
    await sleep(1000 * 2 ** attempt);
  }
}

async function pool<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

async function candles(productId: number, end: number): Promise<Map<number, number>> {
  const pages = Math.ceil((DAYS * 86400) / (PAGE * STEP_SECONDS));
  const ends = Array.from({ length: pages }, (_, i) => end - i * PAGE * STEP_SECONDS);
  const closes = new Map<number, number>();
  const results = await pool(ends, 4, (max_time) =>
    request(ARCHIVE, { candlesticks: { product_id: productId, granularity: STEP_SECONDS, max_time, limit: PAGE } }),
  );
  for (const r of results) {
    for (const c of r.candlesticks) {
      // A market's very first candle can start off the grid.
      closes.set(Math.floor(Number(c.timestamp) / STEP_SECONDS) * STEP_SECONDS, Number(c.close_x18) / 1e18);
    }
  }
  return closes;
}

async function fundingHistory(productId: number, start: number, end: number): Promise<[number, number][]> {
  const out: [number, number][] = [];
  let from = start;
  for (;;) {
    const r = await request(ARCHIVE, {
      funding_rate_history: { product_id: productId, start_time: from, end_time: end, limit: 1000 },
    });
    for (const f of r.funding_rates) out.push([Number(f.timestamp), Number(f.funding_rate_x18) / 1e18]);
    if (r.funding_rates.length < 1000) return out;
    from = out[out.length - 1][0] + 1;
  }
}

async function dvolHistory(currency: string | null, start: number, end: number): Promise<[number, number][]> {
  if (!currency) return [];
  const res = 43200;
  const out: [number, number][] = [];
  let to = end * 1000;
  for (;;) {
    const url =
      "https://www.deribit.com/api/v2/public/get_volatility_index_data" +
      `?currency=${currency}&start_timestamp=${start * 1000}&end_timestamp=${to}&resolution=${res}`;
    const { result } = await request(url);
    for (const [t, , , , close] of result.data) out.push([t / 1000 + res, close / 100]);
    if (!result.continuation) break;
    to = result.continuation;
  }
  return out.sort((a, b) => a[0] - b[0]);
}

async function load(market: Market): Promise<void> {
  const { productId, deribit } = MARKETS[market];
  const end = Math.floor(Date.now() / 1000 / STEP_SECONDS) * STEP_SECONDS - STEP_SECONDS;
  const start = end - DAYS * 86400;
  const [closes, funding, dvol, book] = await Promise.all([
    candles(productId, end),
    fundingHistory(productId, start, end),
    dvolHistory(deribit, start, end),
    request(GATEWAY, { type: "market_price", product_id: productId }),
  ]);
  if (closes.size === 0) throw new Error(`${market}: no candles returned`);

  const first = Math.min(...closes.keys());
  const times: number[] = [];
  const prices: number[] = [];
  let filled = 0;
  for (let t = first; t <= end; t += STEP_SECONDS) {
    const close = closes.get(t);
    if (close === undefined) filled++;
    times.push(t + STEP_SECONDS);
    prices.push(close ?? prices[prices.length - 1]);
  }
  const bid = Number(book.data.bid_x18) / 1e18;
  const ask = Number(book.data.ask_x18) / 1e18;
  const history: History = { market, times, prices, funding, dvol, filled, halfSpread: (ask - bid) / (ask + bid) };
  mkdirSync(DATA, { recursive: true });
  writeFileSync(new URL(`${market}.json`, DATA), JSON.stringify(history));
  const day = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);
  console.log(
    `${market}: ${prices.length} candles ${day(times[0])} to ${day(times[times.length - 1])}, ` +
      `${filled} without trades, ${funding.length} funding prints, ${dvol.length} vol prints, ` +
      `half-spread ${(history.halfSpread * 1e4).toFixed(2)} bps`,
  );
}

const wanted = process.argv.slice(2) as Market[];
for (const m of wanted) if (!(m in MARKETS)) throw new Error(`unknown market ${m}`);
const results = await Promise.allSettled((wanted.length ? wanted : (Object.keys(MARKETS) as Market[])).map(load));
for (const r of results) {
  if (r.status === "rejected") {
    console.error(r.reason);
    process.exitCode = 1;
  }
}

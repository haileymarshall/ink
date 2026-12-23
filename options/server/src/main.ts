import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { extname } from "node:path";
import { isAddress, type Address } from "viem";
import { buyBackTypes, quoteTypes } from "./abi.ts";
import { account, config, loop, message } from "./chain.ts";
import * as bets from "./challenges.ts";
import * as cfg from "./config.ts";
import * as desk from "./desk.ts";
import * as nado from "./nado.ts";
import { makeTerms } from "./quote.ts";

const allowUnhedged = process.env.ALLOW_UNHEDGED === "1";
const { markets, status } = desk;
const domain = { name: "InkOptionsDesk", version: "1", chainId: cfg.CHAIN_ID, verifyingContract: config.desk } as const;

class Refused extends Error {}

function market(params: URLSearchParams) {
  const m = markets.find((m) => m.symbol === params.get("market"));
  if (!m) throw new Refused("Unknown market");
  return m;
}

async function quote(params: URLSearchParams) {
  const m = market(params);
  const side = params.get("side");
  const budget = Number(params.get("budget"));
  const days = Number(params.get("days"));
  const buyer = params.get("buyer") ?? "";
  if (side !== "up" && side !== "down") throw new Refused("Pick up or down");
  if (!cfg.DAYS.includes(days)) throw new Refused(`Pick ${cfg.DAYS.join(", ")} days`);
  if (!(budget >= cfg.MIN_BUDGET && budget <= cfg.MAX_BUDGET)) {
    throw new Refused(`Spend between $${cfg.MIN_BUDGET} and $${cfg.MAX_BUDGET}`);
  }
  if (!isAddress(buyer)) throw new Refused("Connect a wallet first");
  if (status.paused || !m.open) throw new Refused("Sales are paused");
  if (Date.now() - status.pricedAt > 30_000) throw new Refused("Prices are not up to date, try again shortly");
  if (Math.abs(m.feed.price / m.spot - 1) > cfg.MAX_FEED_GAP) throw new Refused("Price sources disagree right now, try again shortly");
  if (m.hedgeError && !allowUnhedged) throw new Refused("Sales are paused while hedging is down");

  const terms = makeTerms({ isCall: side === "up", spot: m.spot, vol: m.vol, budget, days, now: status.now, strikeStep: m.strikeStep, markup: m.markup });
  if (status.freeReserve + terms.premium < terms.maxPayout) throw new Refused("Sold out for now");
  const { breakEven, capPrice, ...rest } = terms;
  const q = {
    buyer: buyer as Address,
    marketId: BigInt(m.id),
    ...rest,
    deadline: BigInt(status.now + cfg.QUOTE_SECONDS),
    nonce: BigInt(`0x${randomBytes(16).toString("hex")}`),
  };
  const signature = await account.signTypedData({
    domain,
    types: quoteTypes,
    primaryType: "Quote",
    message: q,
  });
  return { quote: q, signature, spot: m.spot, breakEven, capPrice };
}

async function cashOut(params: URLSearchParams) {
  const o = desk.allOptions().find((o) => o.key === params.get("id"));
  if (!o) throw new Refused("Unknown option");
  if (o.closed) throw new Refused("This option is already closed");
  if (status.paused) throw new Refused("Cashing out is paused");
  if (Date.now() - status.pricedAt > 30_000) throw new Refused("Prices are not up to date, try again shortly");
  const value = desk.cashOutValue(o);
  if (value === null) throw new Refused("This one can no longer be cashed out early");
  const offer = { id: o.id, amount: BigInt(Math.round(value * 1e6)), deadline: BigInt(status.now + cfg.CASH_OUT_SECONDS) };
  const signature = await account.signTypedData({ domain, types: buyBackTypes, primaryType: "BuyBack", message: offer });
  return { offer, signature, value };
}

const INTERVALS: Record<string, number> = { "1m": 60, "5m": 300, "15m": 900, "1h": 3600, "4h": 14400, "1d": 86400 };
const cached = new Map<string, { at: number; data: Promise<nado.Candle[]> }>();

function candles(params: URLSearchParams) {
  const m = market(params);
  const interval = params.get("interval") ?? "1h";
  const seconds = Object.hasOwn(INTERVALS, interval) ? INTERVALS[interval] : null;
  if (!seconds) throw new Refused("Unknown interval");
  const key = `${m.symbol}:${interval}`;
  const hit = cached.get(key);
  if (hit && Date.now() - hit.at < 10_000) return hit.data;
  const data = nado.candles(config.archive, m.productId, seconds, 400);
  data.catch(() => cached.delete(key));
  cached.set(key, { at: Date.now(), data });
  return data;
}

function state() {
  const day = Date.now() / 1000 - 86400;
  const options = desk.allOptions();
  const finished = options.filter((o) => o.closed);
  return {
    now: status.now, chainId: cfg.CHAIN_ID, rpcUrl: config.rpcUrl, desk: config.desk, usd: status.usd, paused: status.paused,
    days: cfg.DAYS, minBudget: cfg.MIN_BUDGET, maxBudget: cfg.MAX_BUDGET,
    freeReserve: Number(status.freeReserve) / 1e6, locked: Number(status.locked) / 1e6,
    totals: {
      sold: options.length,
      open: options.length - finished.length,
      spent: options.reduce((a, o) => a + Number(o.premium), 0) / 1e6,
      paidOut: finished.reduce((a, o) => a + (o.payout ?? 0), 0),
    },
    cashOutStop: cfg.CASH_OUT_STOP, challenges: { address: config.challenges, ...bets.terms },
    markets: markets.map((m) => {
      const recent = m.hourly.filter((c) => c[0] + 3600 > day);
      const before = m.hourly.findLast((c) => c[0] + 3600 <= day)?.[4] ?? recent[0]?.[1] ?? m.spot;
      return {
        symbol: m.symbol, name: m.name, group: m.group, testFeed: m.feed.hub !== null, spot: m.spot, vol: m.vol,
        change: m.spot / before - 1,
        high: Math.max(m.spot, ...recent.map((c) => c[2])),
        low: Math.min(m.spot, ...recent.map((c) => c[3])),
        spark: [before, ...recent.map((c) => c[4]).slice(0, -1), m.spot],
        sold: m.sold, target: m.target, position: m.position, hedgeError: m.hedgeError,
      };
    }),
  };
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2",
};
const DIST = new URL("../../web/dist/", import.meta.url);

async function serveFile(path: string, res: ServerResponse) {
  const file = new URL(`.${path === "/" ? "/index.html" : path}`, DIST);
  if (!file.href.startsWith(DIST.href)) return void res.writeHead(404).end();
  try {
    const body = await readFile(file);
    const cache = path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache";
    res.writeHead(200, { "content-type": TYPES[extname(file.pathname)] ?? "application/octet-stream", "cache-control": cache }).end(body);
  } catch {
    res.writeHead(404).end("Not found");
  }
}

const json = (res: ServerResponse, code: number, body: unknown) =>
  res
    .writeHead(code, { "content-type": "application/json", "cache-control": "no-store" })
    .end(JSON.stringify(body, (_, v) => (typeof v === "bigint" ? String(v) : v)));

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method !== "GET") return json(res, 405, { error: "GET only" });
    switch (url.pathname) {
      case "/api/state": return json(res, 200, state());
      case "/api/quote": return json(res, 200, await quote(url.searchParams));
      case "/api/candles": return json(res, 200, await candles(url.searchParams));
      case "/api/cashout": return json(res, 200, await cashOut(url.searchParams));
      case "/api/challenges": return json(res, 200, bets.all.map((c) => bets.describe(c)).reverse().slice(0, 200));
      case "/api/option": {
        const o = desk.allOptions().find((o) => o.key === url.searchParams.get("id"));
        return json(res, 200, { option: o ? desk.describe(o) : null });
      }
      case "/api/trades": return json(res, 200, desk.allOptions().slice(-30).reverse().map(desk.describe));
      case "/api/options": {
        const buyer = (url.searchParams.get("buyer") ?? "").toLowerCase();
        return json(res, 200, desk.allOptions().filter((o) => o.buyer.toLowerCase() === buyer).reverse().map(desk.describe));
      }
      default: return await serveFile(url.pathname, res);
    }
  } catch (e) {
    if (e instanceof Refused) return json(res, 400, { error: e.message });
    console.error(`request: ${message(e)}`);
    return json(res, 500, { error: "Something went wrong" });
  }
});

await desk.init();
await bets.refresh();
await desk.hedge();
loop("prices", 3, desk.refreshPrices);
loop("history", 120, desk.refreshHistory);
loop("desk", 3, desk.refreshDesk);
loop("challenges", 3, bets.refresh);
loop("challenge results", 3, bets.advance);
loop("test feeds", 3, () => desk.publishTestFeeds(bets.all));
loop("hedge", 15, desk.hedge);
loop("settlement", 15, desk.settleExpired);
server.listen(config.port, "127.0.0.1", () => console.log(`listening on http://localhost:${config.port}`));

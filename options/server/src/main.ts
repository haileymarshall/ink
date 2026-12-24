import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname } from "node:path";
import { isAddress, type Address } from "viem";
import { cappedGreeks, YEAR_SECONDS } from "../../engine/src/pricing.ts";
import { buyBackTypes, quoteTypes } from "./abi.ts";
import { expiryFor, reportsBetween } from "./calendar.ts";
import { config, loop, message, quoter } from "./chain.ts";
import * as bets from "./challenges.ts";
import * as cfg from "./config.ts";
import * as desk from "./desk.ts";
import { cache, limiter } from "./limits.ts";
import * as nado from "./nado.ts";
import { makeTerms } from "./quote.ts";
import { chainRows, sellable } from "./strikes.ts";

/** Longest an option may run in the contract, less a margin. */
const MAX_RUN = 12 * 86400 - 3600;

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
  const wait = desk.notReady(m);
  if (wait) throw new Refused(wait);
  if (Math.abs(m.feed.price / m.spot - 1) > cfg.MAX_FEED_GAP) throw new Refused("Price sources disagree right now, try again shortly");
  if (!allowUnhedged && (m.hedgeError || desk.behind(m))) throw new Refused("Sales are paused while the protection on Nado catches up");
  const expiry = expiryFor(status.now, days, m.marketHours);
  if (!expiry || expiry - status.now > MAX_RUN) throw new Refused("The market is closed around then, pick another length");
  if (reportsBetween(m.reports, status.now, expiry)) throw new Refused(`${m.name} may report results before then, so bets on it are paused`);

  const strike = params.has("strike") ? Number(params.get("strike")) : undefined;
  const view = { spot: m.spot, vol: m.vol, now: status.now, expiry };
  if (strike !== undefined && !sellable(side === "up", strike, view)) throw new Refused("The market has moved away from this strike, pick another one");

  const terms = makeTerms({ isCall: side === "up", strike, spot: m.spot, vol: m.vol, budget, expiry, now: status.now, strikeStep: m.strikeStep, markup: m.markup });
  if (Number(terms.maxPayout - terms.premium) / 1e6 > status.riskLeft) throw new Refused("Today's limit has been reached. Try a smaller amount, or come back later");
  if (status.freeReserve + terms.premium < terms.maxPayout) throw new Refused("Sold out for now");
  const { breakEven, capPrice, chance, ...rest } = terms;
  const q = {
    buyer: buyer as Address,
    marketId: BigInt(m.id),
    ...rest,
    deadline: BigInt(status.now + cfg.QUOTE_SECONDS),
    nonce: BigInt(`0x${randomBytes(16).toString("hex")}`),
  };
  const signature = await quoter.signTypedData({
    domain,
    types: quoteTypes,
    primaryType: "Quote",
    message: q,
  });
  const width = Math.abs(capPrice - Number(rest.strike) / 1e8);
  const greeks = cappedGreeks(side === "up" ? "call" : "put", m.spot, Number(rest.strike) / 1e8, width, (expiry - status.now) / YEAR_SECONDS, m.vol);
  return { quote: q, signature, spot: m.spot, vol: m.vol, breakEven, capPrice, chance, markup: m.markup, greeks };
}

/** Every strike on sale in one market, for each length. */
function chain(params: URLSearchParams) {
  const m = market(params);
  const wait = desk.notReady(m);
  if (wait) throw new Refused(wait);
  return cfg.DAYS.map((days) => {
    const expiry = expiryFor(status.now, days, m.marketHours);
    const closed = !expiry || expiry - status.now > MAX_RUN ? "The market is closed around then."
      : reportsBetween(m.reports, status.now, expiry) ? `${m.name} may report results before then, so nothing is sold.` : null;
    return { days, expiry, closed, rows: closed ? [] : chainRows({ spot: m.spot, vol: m.vol, now: status.now, expiry: expiry! }, m) };
  });
}

async function cashOut(params: URLSearchParams) {
  const o = desk.allOptions().find((o) => o.key === params.get("id"));
  if (!o) throw new Refused("Unknown option");
  if (o.closed) throw new Refused("This option is already closed");
  if (status.paused) throw new Refused("Cashing out is paused");
  const wait = desk.notReady(markets[o.marketId]);
  if (wait) throw new Refused(wait);
  const value = desk.cashOutValue(o);
  if (value === null) throw new Refused("This one can no longer be cashed out early");
  if (value - Number(o.premium) / 1e6 > status.buyBackLeft) {
    throw new Refused("Today's limit for cashing out with a profit has been reached. Try again later. It still pays out in full at the end");
  }
  const offer = { id: o.id, amount: BigInt(Math.round(value * 1e6)), deadline: BigInt(status.now + cfg.CASH_OUT_SECONDS) };
  const signature = await quoter.signTypedData({ domain, types: buyBackTypes, primaryType: "BuyBack", message: offer });
  return { offer, signature, value };
}

/** Length in seconds, and how long an answer stays good. */
const INTERVALS: Record<string, [number, number]> = {
  "1m": [60, 10_000], "5m": [300, 20_000], "15m": [900, 30_000], "1h": [3600, 60_000], "4h": [14400, 120_000], "1d": [86400, 300_000],
};
const charts = cache<nado.Candle[]>(15_000, 3600_000);

function candles(params: URLSearchParams) {
  const m = market(params);
  const interval = params.get("interval") ?? "1h";
  const known = Object.hasOwn(INTERVALS, interval) ? INTERVALS[interval] : null;
  if (!known) throw new Refused("Unknown interval");
  if (interval === "1h" && m.hourly.length) return m.hourly; // already loaded for pricing
  return charts(`${m.symbol}:${interval}`, known[1], () => nado.queued(() => nado.candles(config.archive, m.productId, known[0], 400)));
}

const books = cache<nado.Book>(5_000, 30_000);
const book = (params: URLSearchParams) => {
  const m = market(params);
  return books(m.symbol, 2_000, () => nado.book(config.bookSource, m.productId, 20));
};

function state() {
  const day = Date.now() / 1000 - 86400;
  const options = desk.allOptions();
  const finished = options.filter((o) => o.closed);
  return {
    now: status.now, chainId: cfg.CHAIN_ID, rpcUrl: config.publicRpcUrl, desk: config.desk, usd: status.usd, paused: status.paused,
    days: cfg.DAYS, minBudget: cfg.MIN_BUDGET, maxBudget: cfg.MAX_BUDGET,
    freeReserve: Number(status.freeReserve) / 1e6, locked: Number(status.locked) / 1e6,
    totals: {
      sold: options.length,
      open: options.length - finished.length,
      spent: options.reduce((a, o) => a + Number(o.premium), 0) / 1e6,
      paidOut: finished.reduce((a, o) => a + (o.payout ?? 0), 0),
    },
    cashOutStop: cfg.CASH_OUT_STOP, challenges: { address: config.challenges, ...bets.terms },
    markets: markets.filter((m) => m.spot > 0).map((m) => {
      const recent = m.hourly.filter((c) => c[0] + 3600 > day);
      const before = m.hourly.findLast((c) => c[0] + 3600 <= day)?.[4] ?? recent[0]?.[1] ?? m.spot;
      return {
        id: m.id, symbol: m.symbol, name: m.name, open: m.open, betsOpen: m.betsOpen, stale: !desk.fresh(m), group: m.group, testFeed: m.feed.hub !== null, spot: m.spot, vol: m.vol,
        change: m.spot / before - 1,
        high: Math.max(m.spot, ...recent.map((c) => c[2])),
        low: Math.min(m.spot, ...recent.map((c) => c[3])),
        spark: [before, ...recent.map((c) => c[4]).slice(0, -1), m.spot],
        funding: m.funding, sold: m.sold, target: m.target, position: m.position, hedgeError: m.hedgeError,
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

// Behind a proxy every visitor has the proxy's address, so then the last address it added is used.
const trustProxy = process.env.TRUST_PROXY === "1";
const visitor = (req: IncomingMessage) =>
  (trustProxy && String(req.headers["x-forwarded-for"] ?? "").split(",").at(-1)!.trim()) || req.socket.remoteAddress || "unknown";
const requests = limiter(15, 90);
const signatures = limiter(2, 20);
const SIGNED = new Set(["/api/quote", "/api/cashout"]);

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method !== "GET") return json(res, 405, { error: "GET only" });
    if (url.pathname.startsWith("/api/")) {
      const who = visitor(req);
      if (!requests(who) || (SIGNED.has(url.pathname) && !signatures(who))) return json(res, 429, { error: "Too many requests, wait a few seconds" });
      if (!ready) return json(res, 503, { error: "Starting up, try again in a few seconds" });
    }
    switch (url.pathname) {
      case "/api/state": return json(res, 200, state());
      case "/api/quote": return json(res, 200, await quote(url.searchParams));
      case "/api/chain": return json(res, 200, chain(url.searchParams));
      case "/api/book": return json(res, 200, await book(url.searchParams));
      case "/api/candles": return json(res, 200, await candles(url.searchParams));
      case "/api/cashout": return json(res, 200, await cashOut(url.searchParams));
      case "/api/challenges": {
        // The newest ones, and every one this visitor is part of.
        const who = (url.searchParams.get("who") ?? "").toLowerCase();
        const newest = bets.all.length - 200;
        const theirs = (c: bets.Challenge) => who !== "" && [c.maker, c.taker, c.opponent].some((a) => a.toLowerCase() === who);
        return json(res, 200, bets.all.filter((c, i) => i >= newest || theirs(c)).map(bets.describe).reverse());
      }
      case "/api/challenge": {
        const c = bets.all[Number(url.searchParams.get("id") ?? NaN)];
        return json(res, 200, { challenge: c ? bets.describe(c) : null });
      }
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

let ready = false;
server.listen(config.port, "127.0.0.1", () => console.log(`listening on http://localhost:${config.port}`));
while (!ready) {
  try {
    await desk.init();
    await bets.refresh();
    ready = true;
  } catch (e) {
    console.error(`starting: ${message(e)}`);
    await new Promise((r) => setTimeout(r, 5000));
  }
}
// Each of these runs on its own. The first five need only the network: people are paid even if Nado is down.
loop("clock", 3, desk.refreshClock);
loop("desk", 3, desk.refreshDesk);
loop("settlement", 5, desk.settleExpired);
loop("challenges", 3, bets.refresh);
loop("challenge results", 3, bets.advance);
loop("test feeds", 3, () => desk.publishTestFeeds(bets.all));
loop("prices", 3, desk.refreshPrices, true);
loop("history", 120, desk.refreshHistory, true);
loop("funding", 300, desk.refreshFunding, true);
loop("hedge", 15, desk.hedge);

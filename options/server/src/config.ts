import type { REPORTS } from "./calendar.ts";
import { getAddress, isHex, type Address, type Hex } from "viem";

export const CHAIN_ID = 763373;
export const PAYOUT_MULTIPLE = 5;
export const MIN_BUDGET = 10;
export const MAX_BUDGET = 200;
export const DAYS = [1, 2, 3, 4, 5, 7];
export const QUOTE_SECONDS = 45;
/** Refuse to quote when Nado's index and the settlement feed disagree by more than this. */
export const MAX_FEED_GAP = 0.01;
/** Nothing is sold, published, hedged or bought back on a price older than this. */
export const MAX_SPOT_AGE = 15;
/** Nor sold on a volatility older than this. */
export const MAX_VOL_AGE = 1800;
/** No prices are signed while the network's clock is this far behind the real one, because it has stopped. */
export const MAX_CHAIN_LAG = 60;
/** Test feeds are rewritten once they are this far off, or this old. */
export const PUBLISH_GAP = 0.0025;
export const PUBLISH_SECONDS = 3600;
/** The same, for a feed that a running bet between two people depends on. */
export const BET_PUBLISH_GAP = 0.001;
export const BET_PUBLISH_SECONDS = 120;
/** Kept from the model value when a buyer closes early. Covers undoing the hedge and price moves while they confirm. */
export const CASH_OUT_FEE = 0.03;
export const CASH_OUT_SECONDS = 30;
/** The contracts believe that there is no final price only after this long. */
export const REFUND_WAIT = 86400;
/** No early closing this close to the end, when value can jump faster than a wallet can confirm. */
export const CASH_OUT_STOP = 300;
/** Never price below this volatility, however quiet the last two weeks were. */
export const MIN_VOL = 0.2;
/** Sales stop when the hedge is this many dollars further off than the band below allows. */
export const MAX_HEDGE_GAP = 2500;
/** Rebalance once the hedge is off by this share of everything sold. */
export const HEDGE_BAND = 0.2;
export const HEDGE_SLIPPAGE = 0.01;

export interface MarketConfig {
  symbol: string;
  name: string;
  group: "Crypto" | "Stocks" | "Commodities";
  productId: number;
  strikeStep: number;
  /** Added to the model price. Set from what hedging cost in the backtest. */
  markup: number;
  /** Ends only while New York is open, because the price stands still otherwise. */
  marketHours: boolean;
  /** When the company reports results. */
  reports: keyof typeof REPORTS;
}

/** Index in this list is the market id in the contract. Only ever add to the end. */
const LISTED: (Omit<MarketConfig, "marketHours" | "reports"> & Partial<MarketConfig>)[] = [
  { symbol: "BTC", name: "Bitcoin", group: "Crypto", productId: 2, strikeStep: 1, markup: 0.15 },
  { symbol: "ETH", name: "Ethereum", group: "Crypto", productId: 4, strikeStep: 0.1, markup: 0.15 },
  { symbol: "LINK", name: "Chainlink", group: "Crypto", productId: 74, strikeStep: 0.001, markup: 0.15 },
  { symbol: "SOL", name: "Solana", group: "Crypto", productId: 8, strikeStep: 0.01, markup: 0.15 },
  { symbol: "XRP", name: "XRP", group: "Crypto", productId: 10, strikeStep: 0.0001, markup: 0.15 },
  { symbol: "HYPE", name: "Hyperliquid", group: "Crypto", productId: 16, strikeStep: 0.01, markup: 0.15 },
  { symbol: "DOGE", name: "Dogecoin", group: "Crypto", productId: 52, strikeStep: 0.00001, markup: 0.15 },
  { symbol: "GOLD", name: "Gold", group: "Commodities", productId: 28, strikeStep: 0.1, markup: 0.25 },
  { symbol: "SPY", name: "S&P 500", group: "Stocks", productId: 100, strikeStep: 0.01, markup: 0.35 },
  { symbol: "QQQ", name: "Nasdaq 100", group: "Stocks", productId: 98, strikeStep: 0.01, markup: 0.3 },
  { symbol: "NVDA", name: "Nvidia", group: "Stocks", productId: 112, strikeStep: 0.01, markup: 0.35, reports: "nvidia" },
  { symbol: "TSLA", name: "Tesla", group: "Stocks", productId: 114, strikeStep: 0.01, markup: 0.25, reports: "most" },
  { symbol: "AAPL", name: "Apple", group: "Stocks", productId: 102, strikeStep: 0.01, markup: 0.25, reports: "most" },
  { symbol: "GOOGL", name: "Google", group: "Stocks", productId: 106, strikeStep: 0.01, markup: 0.3, reports: "most" },
  { symbol: "META", name: "Meta", group: "Stocks", productId: 108, strikeStep: 0.01, markup: 0.25, reports: "most" },
  { symbol: "AMZN", name: "Amazon", group: "Stocks", productId: 104, strikeStep: 0.01, markup: 0.25, reports: "most" },
  { symbol: "MSFT", name: "Microsoft", group: "Stocks", productId: 110, strikeStep: 0.01, markup: 0.25, reports: "most" },
  { symbol: "AMD", name: "AMD", group: "Stocks", productId: 126, strikeStep: 0.01, markup: 0.3, reports: "most" },
];
export const MARKETS: MarketConfig[] = LISTED.map((m) => ({ marketHours: m.group !== "Crypto", reports: "none", ...m }));

export interface Config {
  rpcUrl: string;
  /** What browsers use. Never the private one above, which may contain a key. */
  publicRpcUrl: string;
  desk: Address;
  challenges: Address;
  /** A replaced contract that still has open options to hedge and pay out. */
  oldDesk: Address | null;
  /** Pays network fees and settles. Cannot sign prices or move the reserve if the two below and the owner are separate. */
  key: Hex;
  /** Signs prices. */
  quoterKey: Hex;
  /** Holds the account on Nado. */
  hedgeKey: Hex;
  /** Orders go here. Test network. */
  gateway: string;
  /** Prices and history are read from here. Public mainnet data. */
  archive: string;
  /** The live order book is read from here. Public mainnet data. */
  bookSource: string;
  port: number;
}

const PUBLIC_RPC = "https://rpc-gel-sepolia.inkonchain.com";

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const need = (name: string) => {
    const v = env[name];
    if (!v) throw new Error(`${name} is not set, see .env.example`);
    return v;
  };
  const secret = (name: string, fallback?: Hex): Hex => {
    const v = fallback ? env[name] || fallback : need(name);
    if (!isHex(v) || v.length !== 66) throw new Error(`${name} must be a 32-byte hex key`);
    return v;
  };
  const key = secret("OPERATOR_KEY");
  return {
    rpcUrl: env.RPC_URL || PUBLIC_RPC,
    publicRpcUrl: env.PUBLIC_RPC_URL || PUBLIC_RPC,
    desk: getAddress(need("DESK_ADDRESS")),
    challenges: getAddress(need("CHALLENGES_ADDRESS")),
    oldDesk: env.OLD_DESK_ADDRESS ? getAddress(env.OLD_DESK_ADDRESS) : null,
    key,
    quoterKey: secret("QUOTER_KEY", key),
    hedgeKey: secret("HEDGE_KEY", key),
    gateway: env.NADO_GATEWAY || "https://gateway.test.nado.xyz/v1",
    archive: env.NADO_ARCHIVE || "https://archive.prod.nado.xyz/v1",
    bookSource: env.NADO_BOOK || "https://gateway.prod.nado.xyz/v1",
    port: Number(env.PORT || 8787),
  };
}

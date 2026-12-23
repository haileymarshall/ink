import { getAddress, isHex, type Address, type Hex } from "viem";

export const CHAIN_ID = 763373;
export const PAYOUT_MULTIPLE = 5;
export const MIN_BUDGET = 10;
export const MAX_BUDGET = 200;
export const DAYS = [1, 3, 7];
export const QUOTE_SECONDS = 45;
/** Refuse to quote when Nado's index and the settlement feed disagree by more than this. */
export const MAX_FEED_GAP = 0.01;
/** Test feeds are rewritten once they are this far off, or this old. */
export const PUBLISH_GAP = 0.0025;
export const PUBLISH_SECONDS = 120;
/** Never price below this volatility, however quiet the last two weeks were. */
export const MIN_VOL = 0.2;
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
}

/** Index in this list is the market id in the contract. Only ever add to the end. */
export const MARKETS: MarketConfig[] = [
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
  { symbol: "NVDA", name: "Nvidia", group: "Stocks", productId: 112, strikeStep: 0.01, markup: 0.35 },
  { symbol: "TSLA", name: "Tesla", group: "Stocks", productId: 114, strikeStep: 0.01, markup: 0.25 },
];

export interface Config {
  rpcUrl: string;
  desk: Address;
  key: Hex;
  /** Orders go here. Test network. */
  gateway: string;
  /** Prices and history are read from here. Public mainnet data. */
  archive: string;
  port: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const need = (name: string) => {
    const v = env[name];
    if (!v) throw new Error(`${name} is not set, see .env.example`);
    return v;
  };
  const key = need("OPERATOR_KEY");
  if (!isHex(key) || key.length !== 66) throw new Error("OPERATOR_KEY must be a 32-byte hex key");
  return {
    rpcUrl: env.RPC_URL || "https://rpc-gel-sepolia.inkonchain.com",
    desk: getAddress(need("DESK_ADDRESS")),
    key,
    gateway: env.NADO_GATEWAY || "https://gateway.test.nado.xyz/v1",
    archive: env.NADO_ARCHIVE || "https://archive.prod.nado.xyz/v1",
    port: Number(env.PORT || 8787),
  };
}

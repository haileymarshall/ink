export const MARKETS = {
  BTC: { productId: 2, sizeIncrement: 0.00005, deribit: "BTC" },
  ETH: { productId: 4, sizeIncrement: 0.001, deribit: "ETH" },
  SOL: { productId: 8, sizeIncrement: 0.1, deribit: null },
  XRP: { productId: 10, sizeIncrement: 5, deribit: null },
  HYPE: { productId: 16, sizeIncrement: 0.1, deribit: null },
  LINK: { productId: 74, sizeIncrement: 0.1, deribit: null },
  DOGE: { productId: 52, sizeIncrement: 10, deribit: null },
  GOLD: { productId: 28, sizeIncrement: 0.001, deribit: null },
  SPY: { productId: 100, sizeIncrement: 0.002, deribit: null },
  QQQ: { productId: 98, sizeIncrement: 0.002, deribit: null },
  NVDA: { productId: 112, sizeIncrement: 0.01, deribit: null },
  TSLA: { productId: 114, sizeIncrement: 0.005, deribit: null },
  AAPL: { productId: 102, sizeIncrement: 0.005, deribit: null },
  GOOGL: { productId: 106, sizeIncrement: 0.005, deribit: null },
  META: { productId: 108, sizeIncrement: 0.002, deribit: null },
  AMZN: { productId: 104, sizeIncrement: 0.005, deribit: null },
  MSFT: { productId: 110, sizeIncrement: 0.005, deribit: null },
  AMD: { productId: 126, sizeIncrement: 0.002, deribit: null },
} as const;

export type Market = keyof typeof MARKETS;

export const STEP_SECONDS = 900;
export const TAKER_FEE = 0.00035;
export const MIN_ORDER_USD = 100;

export interface History {
  market: Market;
  /** Close time of each candle, unix seconds. */
  times: number[];
  prices: number[];
  /** Hourly funding prints: [unix seconds, rate]. */
  funding: [number, number][];
  /** Deribit implied volatility index: [time known, annualised vol]. */
  dvol: [number, number][];
  /** Candles with no trades, filled with the previous price. */
  filled: number;
  /** Current half-spread on Nado, as a fraction of price. */
  halfSpread: number;
}

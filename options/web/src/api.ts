import { useEffect, useRef, useState } from "preact/hooks";

export interface Market {
  id: number; open: boolean; betsOpen: boolean; stale: boolean;
  symbol: string; name: string; group: string; testFeed: boolean; spot: number; vol: number;
  change: number; high: number; low: number; spark: number[];
  /** What a long position on Nado pays per day, as a fraction. */
  funding: number | null;
  sold: number; target: number; position: number; hedgeError: string | null;
}
export interface State {
  now: number; chainId: number; rpcUrl: string; desk: `0x${string}`; usd: `0x${string}`; paused: boolean;
  days: number[]; minBudget: number; maxBudget: number; freeReserve: number; locked: number;
  cashOutStop: number; challenges: { address: `0x${string}`; minStake: number; maxStake: number; feeBps: number; paused: boolean };
  totals: { sold: number; open: number; spent: number; paidOut: number };
  markets: Market[];
}
export interface Greeks { delta: number; gamma: number; theta: number; vega: number }
/** One strike, one direction. Prices are for one unit of the market. */
export interface ChainSide extends Greeks { ask: number | null; bid: number; mark: number; breakEven: number; capPrice: number }
export interface Expiry { days: number; expiry: number | null; closed: string | null; rows: { strike: number; call: ChainSide | null; put: ChainSide | null }[] }
export interface Option {
  id: string; buyer: string; market: string; up: boolean; strike: number; size: number; cost: number; max: number;
  breakEven: number; capPrice: number; expiry: number; openedAt: number | null; closed: boolean;
  settlementPrice: number | null; payout: number | null; value: number | null;
  cashedOut: boolean; cashOut: number | null;
  /** For one unit. Null once it has ended. */
  greeks: Greeks | null;
}
export interface Challenge {
  id: number; market: string; makerUp: boolean; status: "open" | "starting" | "live" | "won" | "refunded"; stake: number; pot: number;
  maker: string; taker: string | null; opponent: string | null; winner: string | null;
  duration: number; joinBy: number; acceptedAt: number | null; startedAt: number | null; endsAt: number | null; startPrice: number | null; endPrice: number | null;
}
export interface Quote {
  quote: { isCall: boolean; strike: string; size: string; expiry: string; premium: string; maxPayout: string; [k: string]: unknown };
  signature: `0x${string}`; spot: number; breakEven: number; capPrice: number; chance: number; markup: number; vol: number; greeks: Greeks;
}

/** [price, size], best first. */
export interface Book { bids: [number, number][]; asks: [number, number][] }

/** An error whose message is written for the person using the site. */
export class Plain extends Error {}

export async function api<T>(path: string): Promise<T> {
  const res = await fetch(`/api/${path}`, { signal: AbortSignal.timeout(20_000) });
  const body = await res.json().catch(() => null);
  if (!res.ok || body === null) throw new Plain(body?.error ?? "The app is not answering. Trying again.");
  return body;
}

/** Fetches `path` now and every `seconds`, keeping the last good answer while it reloads. Null pauses it. */
export function usePoll<T>(path: string | null, seconds: number) {
  const [data, setData] = useState<{ path: string; value: T } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useRef(() => {});
  useEffect(() => {
    if (!path) return;
    let live = true;
    let turn = 0;
    let answered = 0;
    let waiting = 0;
    setError(null);
    const run = async () => {
      const mine = ++turn;
      waiting++;
      try {
        const value = await api<T>(path);
        // Take every answer that is newer than the last one, so a slow connection still loads.
        if (live && mine > answered) {
          answered = mine;
          setData({ path, value });
          setError(null);
        }
      } catch (e) {
        if (live && mine > answered) {
          answered = mine;
          setError((e as Error).name === "TimeoutError" ? "The app is slow to answer. Trying again." : e instanceof Plain ? e.message : "The app is not answering. Trying again.");
        }
      }
      waiting--;
    };
    refresh.current = run;
    void run();
    const timer = setInterval(() => { if (!document.hidden && waiting < 3) void run(); }, seconds * 1000);
    return () => { live = false; clearInterval(timer); };
  }, [path, seconds]);
  return { data: data && path ? data.value : null, stale: data?.path !== path, error, refresh: () => refresh.current() };
}

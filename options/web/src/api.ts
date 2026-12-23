import { useEffect, useRef, useState } from "preact/hooks";

export interface Market {
  symbol: string; name: string; group: string; testFeed: boolean; spot: number; vol: number;
  change: number; high: number; low: number; spark: number[];
  sold: number; target: number; position: number; hedgeError: string | null;
}
export interface State {
  now: number; chainId: number; rpcUrl: string; desk: `0x${string}`; usd: `0x${string}`; paused: boolean;
  days: number[]; minBudget: number; maxBudget: number; freeReserve: number; locked: number;
  totals: { sold: number; open: number; spent: number; paidOut: number };
  markets: Market[];
}
export interface Option {
  id: number; buyer: string; market: string; up: boolean; strike: number; size: number; cost: number; max: number;
  breakEven: number; capPrice: number; expiry: number; openedAt: number | null; closed: boolean;
  settlementPrice: number | null; payout: number | null; value: number | null;
}
export interface Quote {
  quote: { isCall: boolean; strike: string; size: string; expiry: string; premium: string; maxPayout: string; [k: string]: unknown };
  signature: `0x${string}`; spot: number; breakEven: number; capPrice: number;
}

export async function api<T>(path: string): Promise<T> {
  const res = await fetch(`/api/${path}`);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error);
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
    const run = async () => {
      const mine = ++turn;
      try {
        const value = await api<T>(path);
        if (live && mine === turn) {
          setData({ path, value });
          setError(null);
        }
      } catch (e) {
        if (live && mine === turn) setError((e as Error).message);
      }
    };
    refresh.current = run;
    void run();
    const timer = setInterval(() => { if (!document.hidden) void run(); }, seconds * 1000);
    return () => { live = false; clearInterval(timer); };
  }, [path, seconds]);
  return { data: data && path ? data.value : null, stale: data?.path !== path, error, refresh: () => refresh.current() };
}

import type { Address } from "viem";
import type { Challenge } from "./challenges.ts";
import * as cfg from "./config.ts";

export interface Feed {
  address: Address;
  /** Set when it is a test feed this server writes to. */
  hub: Address | null;
  round: bigint;
  price: number;
  at: number;
}

/** Whether a test feed needs a new price now. Each one costs network fees, so only when something depends on it. */
export function feedDue(feed: Feed, spot: number, now: number, forOptions: boolean, optionEnds: number[], bets: Challenge[]): boolean {
  if (feed.round === 0n) return true;
  const gap = Math.abs(feed.price / spot - 1);
  const age = now - feed.at;
  if (forOptions && (gap > cfg.PUBLISH_GAP || age >= cfg.PUBLISH_SECONDS)) return true;
  // Payouts and starting prices need a price published after a set moment.
  if (optionEnds.some((end) => end < now && feed.at <= end)) return true;
  return bets.some((b) => {
    if (b.status === "starting") return feed.at <= b.acceptedAt;
    if (b.status !== "live") return false;
    return b.endsAt < now ? feed.at <= b.endsAt : gap > cfg.BET_PUBLISH_GAP || age >= cfg.BET_PUBLISH_SECONDS;
  });
}

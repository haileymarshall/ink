import type { Address } from "viem";
import type { Challenge } from "./challenges.ts";
import * as cfg from "./config.ts";

/** A bet between two people starts on the first price published this long after accepting. Set in the contract. */
export const START_MARGIN = 30;

export interface Feed {
  address: Address;
  /** Set when it is a test feed this server writes to. */
  hub: Address | null;
  round: bigint;
  price: number;
  at: number;
}

/**
 * Whether a test feed needs a new price now. Each one costs network fees, so only when something depends on it.
 * `optionEnds` are options on the replaced contract, which wait for a price published after they end.
 */
export function feedDue(feed: Feed, spot: number, now: number, forOptions: boolean, optionEnds: number[], bets: Challenge[]): boolean {
  if (feed.round === 0n) return true;
  const gap = Math.abs(feed.price / spot - 1);
  const age = now - feed.at;
  if (forOptions && (gap > cfg.PUBLISH_GAP || age >= cfg.PUBLISH_SECONDS)) return true;
  if (optionEnds.some((end) => end < now && feed.at <= end)) return true;
  return bets.some((b) => {
    if (b.status === "starting") return now > b.acceptedAt + START_MARGIN && feed.at <= b.acceptedAt + START_MARGIN;
    if (b.status !== "live" || b.endsAt! < now) return false;
    return gap > cfg.BET_PUBLISH_GAP || age >= cfg.BET_PUBLISH_SECONDS;
  });
}

import type { Address } from "viem";
import { challengesAbi } from "./abi.ts";
import { config, message, pub, send } from "./chain.ts";
import { markets, reader, status as chain } from "./desk.ts";
import { REFUND_WAIT } from "./config.ts";
import { START_MARGIN } from "./feeds.ts";
import { inForce, priceProof } from "./rounds.ts";

export const challenges = { address: config.challenges, abi: challengesAbi } as const;

const STATUS = ["open", "starting", "live", "won", "refunded"] as const;
/** Set in the contract: with no price this long after accepting, a bet never starts. */
const START_WINDOW = 75 * 60;

export interface Challenge {
  id: bigint;
  maker: Address;
  taker: Address;
  opponent: Address;
  marketId: number;
  makerUp: boolean;
  status: (typeof STATUS)[number];
  stake: number;
  feeBps: number;
  duration: number;
  joinBy: number;
  acceptedAt: number;
  phase: number;
  /** When the starting price was published. The bet runs its full length from there. */
  startedAt: number;
  endsAt: number | null;
  startPrice: number;
  endPrice: number;
  winner: Address;
}

/** Every bet between two people, oldest first. */
export const all: Challenge[] = [];
export const terms = { minStake: 0, maxStake: 0, feeBps: 0, paused: false };

const finished = (c?: Challenge) => c?.status === "won" || c?.status === "refunded";

export async function refresh() {
  const [count, min, max, feeBps, paused] = await Promise.all([
    pub.readContract({ ...challenges, functionName: "challengeCount" }),
    pub.readContract({ ...challenges, functionName: "minStake" }),
    pub.readContract({ ...challenges, functionName: "maxStake" }),
    pub.readContract({ ...challenges, functionName: "feeBps" }),
    pub.readContract({ ...challenges, functionName: "paused" }),
  ]);
  Object.assign(terms, { minStake: Number(min) / 1e6, maxStake: Number(max) / 1e6, feeBps, paused });
  const ids = Array.from({ length: Number(count) }, (_, i) => i).filter((i) => !finished(all[i]));
  const read = await Promise.all(ids.map((i) => pub.readContract({ ...challenges, functionName: "getChallenge", args: [BigInt(i)] })));
  read.forEach((c, k) => {
    all[ids[k]] = {
      ...c, id: BigInt(ids[k]), status: STATUS[c.status], stake: Number(c.stake) / 1e6, endsAt: c.startedAt ? c.startedAt + c.duration : null,
      startPrice: Number(c.startPrice) / 1e8, endPrice: Number(c.endPrice) / 1e8,
    };
  });
}

/** Locks in starting prices, pays winners and returns stakes. Anyone could do this, we just do it first. */
export async function advance() {
  for (const c of all) {
    if (finished(c)) continue;
    try {
      await step(c);
    } catch (e) {
      console.error(`challenge ${c.id}: ${message(e)}`);
    }
  }
}

async function step(c: Challenge) {
  const call = async (functionName: "cancel" | "refund" | "start" | "finish", ...args: unknown[]) => {
    await send({ ...challenges, functionName, args: [c.id, ...args] });
    console.log(`challenge ${c.id}: ${functionName}`);
  };
  if (c.status === "open") return c.joinBy < chain.now ? call("cancel") : undefined;
  if (c.status === "live" && c.endsAt! >= chain.now) return;

  const m = markets[c.marketId];
  const feed = reader(m.betFeed.address);
  const latest = await feed.latest();
  if (c.status === "starting") {
    const before = await inForce(c.phase, c.acceptedAt + START_MARGIN, latest, feed.get);
    const first = await feed.get(before + 1n);
    if (first.updatedAt && first.updatedAt <= c.acceptedAt + START_WINDOW && first.observedAt > c.acceptedAt) return call("start", first.id);
    return chain.now > c.acceptedAt + START_WINDOW ? call("refund", [before]) : undefined;
  }
  const { rounds, price } = await priceProof(c.phase, c.endsAt!, m.betMaxAge, latest, feed.get);
  if (price === null && chain.now <= c.endsAt! + REFUND_WAIT) return;
  return call(price === null ? "refund" : "finish", rounds);
}

const nobody = (a: Address) => (/^0x0+$/.test(a) ? null : a);

export function describe(c: Challenge) {
  const m = markets[c.marketId];
  return {
    id: Number(c.id), market: m.symbol, makerUp: c.makerUp, status: c.status, stake: c.stake, pot: c.stake * 2 * (1 - c.feeBps / 10_000),
    maker: c.maker, taker: nobody(c.taker), opponent: nobody(c.opponent), winner: nobody(c.winner),
    duration: c.duration, joinBy: c.joinBy, acceptedAt: c.acceptedAt || null, startedAt: c.startedAt || null, endsAt: c.endsAt,
    startPrice: c.startPrice || null, endPrice: c.endPrice || null,
  };
}

export interface Round {
  id: bigint;
  price: bigint;
  /** When the feed looked at the market. */
  observedAt: number;
  updatedAt: number;
}

type Get = (id: bigint) => Promise<Round>;

export const phaseOf = (id: bigint) => Number(id >> 64n);
const COUNT = (1n << 64n) - 1n;

/**
 * The last round of `phase` published at or before `time`, as the contracts define it. `phase << 64` when
 * nothing had been published yet. Final once `time` has passed, because rounds carry the block time.
 */
export async function inForce(phase: number, time: number, latest: Round, get: Get): Promise<bigint> {
  const base = BigInt(phase) << 64n;
  const current = phaseOf(latest.id) === phase;
  if (current && latest.updatedAt <= time) return latest.id;
  const before = async (n: bigint) => {
    const r = await get(base + n);
    return r.updatedAt !== 0 && r.updatedAt <= time;
  };
  let lo = 0n; // published in time, or nothing at all
  let hi: bigint; // published later, or missing
  if (current) {
    hi = latest.id & COUNT;
    for (let step = 1n; hi - lo > 1n; step *= 2n) {
      const n = hi - step > 0n ? hi - step : 0n;
      if (n === 0n) break;
      if (await before(n)) { lo = n; break; }
      hi = n;
    }
  } else {
    hi = 1n;
    while (await before(hi)) { lo = hi; hi *= 2n; }
  }
  while (hi - lo > 1n) {
    const n = (hi + lo) / 2n;
    if (await before(n)) lo = n;
    else hi = n;
  }
  return base + lo;
}

/** What the contracts need to settle at `time`: the price that counts, or proof that there is none. */
export async function priceProof(phase: number, time: number, maxAge: number, latest: Round, get: Get): Promise<{ rounds: bigint[]; price: bigint | null }> {
  const rounds: bigint[] = [];
  for (let p = phase; p <= phaseOf(latest.id); p++) {
    const id = await inForce(p, time, latest, get);
    rounds.push(id);
    if ((id & COUNT) === 0n) continue;
    const r = await get(id);
    if (r.price > 0n && r.updatedAt + maxAge >= time) return { rounds, price: r.price };
  }
  return { rounds, price: null };
}

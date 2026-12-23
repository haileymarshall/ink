export interface Round {
  id: bigint;
  price: bigint;
  updatedAt: number;
}

const PHASE = (id: bigint) => id >> 64n;

/**
 * Finds the feed round in force at `time`: the last one published at or before it.
 * Returns null while no later round exists, because the contract needs one as proof.
 */
export async function roundAt(time: number, latest: Round, get: (id: bigint) => Promise<Round>): Promise<Round | null> {
  if (latest.updatedAt <= time) return null;
  const first = (PHASE(latest.id) << 64n) + 1n;
  let hi = latest.id; // always published after `time`
  let lo: Round | null = null;
  for (let step = 1n; lo === null; step *= 2n) {
    const id = latest.id - step < first ? first : latest.id - step;
    const r = await get(id);
    if (r.updatedAt === 0) throw new Error(`feed round ${id} is missing`);
    if (r.updatedAt <= time) lo = r;
    else if (id === first) return null;
    else hi = id;
  }
  while (hi - lo.id > 1n) {
    const r = await get((hi + lo.id) / 2n);
    if (r.updatedAt === 0) throw new Error(`feed round ${r.id} is missing`);
    if (r.updatedAt <= time) lo = r;
    else hi = r.id;
  }
  return lo;
}

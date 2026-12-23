/** Allows `burst` calls at once and `perSecond` after that, for each visitor. */
export function limiter(perSecond: number, burst: number, clock = Date.now) {
  const seen = new Map<string, { left: number; at: number }>();
  return (who: string): boolean => {
    const now = clock();
    if (seen.size > 5000) for (const [k, v] of seen) if (now - v.at > (burst / perSecond) * 1000) seen.delete(k);
    const v = seen.get(who) ?? { left: burst, at: now };
    v.left = Math.min(burst, v.left + ((now - v.at) / 1000) * perSecond);
    v.at = now;
    seen.set(who, v);
    if (v.left < 1) return false;
    v.left--;
    return true;
  };
}

/** Runs jobs one after another with a pause between them, and turns new ones away once too many wait. */
export function queue(pauseMs: number, most: number) {
  let tail: Promise<unknown> = Promise.resolve();
  let waiting = 0;
  return <T>(job: () => Promise<T>): Promise<T> => {
    if (waiting >= most) return Promise.reject(new Error("too many chart requests at once"));
    waiting++;
    const run = tail.then(job).finally(() => { waiting--; });
    tail = run.catch(() => {}).then(() => new Promise((r) => setTimeout(r, pauseMs)));
    return run;
  };
}

/**
 * Remembers answers for `freshMs`. While a source is failing it keeps giving the last good answer, up to
 * `keepMs` old, and asks again only every `retryMs`.
 */
export function cache<T>(retryMs: number, keepMs: number, clock = Date.now) {
  const held = new Map<string, { value?: T; at: number; triedAt: number; error?: unknown; asking?: Promise<T> }>();
  return async (key: string, freshMs: number, load: () => Promise<T>): Promise<T> => {
    const h = held.get(key) ?? { at: -Infinity, triedAt: -Infinity };
    held.set(key, h);
    const usable = h.value !== undefined && clock() - h.at < keepMs;
    if (h.value !== undefined && clock() - h.at < freshMs) return h.value;
    if (!h.asking && h.error !== undefined && clock() - h.triedAt < retryMs) {
      if (usable) return h.value!;
      throw h.error;
    }
    h.asking ??= load().then(
      (value) => { Object.assign(h, { value, at: clock(), error: undefined }); return value; },
      (error) => { Object.assign(h, { error, triedAt: clock() }); throw error; },
    ).finally(() => { h.asking = undefined; });
    return h.asking.catch((e) => { if (usable) return h.value!; throw e; });
  };
}

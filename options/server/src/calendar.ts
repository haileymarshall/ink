/** Days without a full New York session: holidays, and half days, which we skip too. */
const CLOSED = new Set([
  "2026-12-24", "2026-12-25",
  "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-11-26", "2027-12-24",
]);
/** The list above ends here. Past it nothing that follows market hours is sold, until someone extends it. */
export const CALENDAR_ENDS = Date.UTC(2028, 0, 1) / 1000;

/**
 * Weeks in which companies report results, as [month, day] pairs, with room on both sides. A stock can jump
 * far more on that night than its recent moves suggest, so options that would run through one are not sold.
 */
type Window = [[number, number], [number, number]];
const MOST: Window[] = [[[1, 18], [2, 12]], [[4, 16], [5, 12]], [[7, 16], [8, 12]], [[10, 16], [11, 12]]];
const NVIDIA: Window[] = [[[2, 14], [3, 4]], [[5, 14], [6, 3]], [[8, 18], [9, 4]], [[11, 14], [11, 30]]];
export const REPORTS = { none: [], most: MOST, nvidia: NVIDIA } as const satisfies Record<string, Window[]>;

const DAY = 86400;
/** 20:00 UTC is inside the New York session all year. The contract accepts 15:00 to 20:00. */
const LAST_HOUR = 20 * 3600;

const isOpen = (midnight: number) => {
  const d = new Date(midnight * 1000);
  return d.getUTCDay() % 6 !== 0 && !CLOSED.has(d.toISOString().slice(0, 10));
};

/** When an option bought now for `days` ends. Null when the calendar does not reach that far. */
export function expiryFor(now: number, days: number, marketHours: boolean): number | null {
  const target = now + days * DAY;
  if (!marketHours) return Math.ceil(target / 3600) * 3600;
  // The first close that is no more than four hours early.
  let midnight = Math.floor(target / DAY) * DAY;
  while (midnight + LAST_HOUR < target - 4 * 3600 || !isOpen(midnight)) midnight += DAY;
  return midnight + LAST_HOUR < CALENDAR_ENDS ? midnight + LAST_HOUR : null;
}

/** Whether a stock may report results between two moments. */
export function reportsBetween(kind: keyof typeof REPORTS, from: number, to: number): boolean {
  const year = new Date(from * 1000).getUTCFullYear();
  return [year, year + 1].some((y) =>
    REPORTS[kind].some(([[m1, d1], [m2, d2]]) => from < Date.UTC(y, m2 - 1, d2 + 1) / 1000 && to > Date.UTC(y, m1 - 1, d1) / 1000),
  );
}

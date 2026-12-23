export const usd = (n: number, digits = 2) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits });

/** Prices keep about five significant digits, whatever the market. */
export const priceDigits = (n: number) => (n >= 10_000 ? 0 : n >= 10 ? 2 : n >= 0.1 ? 4 : 5);
export const price = (n: number, like = n) => usd(n, priceDigits(like));

export const percent = (n: number, digits = 2) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n * 100).toFixed(digits)}%`;
export const signed = (n: number) => `${n > 0.004 ? "+" : n < -0.004 ? "−" : ""}${usd(Math.abs(n))}`;
export const amount = (n: number) => n.toLocaleString("en-US", { maximumSignificantDigits: 4 });
export const short = (address: string) => `${address.slice(0, 6)}...${address.slice(-4)}`;

export const date = (t: number) =>
  new Date(t * 1000).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** A countdown that ticks: 2d 4h, 3h 12m, 04:59. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return s >= 3600 ? span(s) : `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

export function span(seconds: number): string {
  if (seconds < 60) return "under a minute";
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

/** What one unit of an option costs: always enough digits to tell two strikes apart. */
export const unitPrice = (n: number) => usd(n, n >= 1000 ? 0 : n >= 1 ? 2 : Math.min(8, 2 - Math.floor(Math.log10(n || 1))));
export const strikePrice = (n: number) => n.toLocaleString("en-US", { maximumSignificantDigits: 7 });

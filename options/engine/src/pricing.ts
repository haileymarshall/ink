export type Side = "call" | "put";

export const YEAR_SECONDS = 365 * 24 * 3600;

/** Standard normal CDF (Hart / West double-precision approximation). */
export function normCdf(x: number): number {
  const z = Math.abs(x);
  if (z > 37) return x > 0 ? 1 : 0;
  const e = Math.exp((-z * z) / 2);
  let p: number;
  if (z < 7.07106781186547) {
    let n = 3.52624965998911e-2 * z + 0.700383064443688;
    n = n * z + 6.37396220353165;
    n = n * z + 33.912866078383;
    n = n * z + 112.079291497871;
    n = n * z + 221.213596169931;
    n = n * z + 220.206867912376;
    let d = 8.83883476483184e-2 * z + 1.75566716318264;
    d = d * z + 16.064177579207;
    d = d * z + 86.7807322029461;
    d = d * z + 296.564248779674;
    d = d * z + 637.333633378831;
    d = d * z + 793.826512519948;
    d = d * z + 440.413735824752;
    p = (e * n) / d;
  } else {
    p = e / (z + 1 / (z + 2 / (z + 3 / (z + 4 / (z + 0.65))))) / 2.506628274631;
  }
  return x > 0 ? 1 - p : p;
}

export function payoff(side: Side, spot: number, strike: number): number {
  return Math.max(side === "call" ? spot - strike : strike - spot, 0);
}

/** Black-Scholes price of one unit, zero interest rate. `years` is time to expiry. */
export function price(side: Side, spot: number, strike: number, years: number, vol: number): number {
  if (years <= 0 || vol <= 0) return payoff(side, spot, strike);
  const s = vol * Math.sqrt(years);
  const d1 = Math.log(spot / strike) / s + s / 2;
  const d2 = d1 - s;
  return side === "call"
    ? spot * normCdf(d1) - strike * normCdf(d2)
    : strike * normCdf(-d2) - spot * normCdf(-d1);
}

/** Units of the underlying that replicate one option. */
export function delta(side: Side, spot: number, strike: number, years: number, vol: number): number {
  if (years <= 0 || vol <= 0) {
    if (side === "call") return spot > strike ? 1 : 0;
    return spot < strike ? -1 : 0;
  }
  const s = vol * Math.sqrt(years);
  const d1 = Math.log(spot / strike) / s + s / 2;
  return side === "call" ? normCdf(d1) : normCdf(d1) - 1;
}

/** A capped option is a plain one minus the same option struck where the cap is reached. */
export function capStrike(side: Side, strike: number, width: number): number {
  return side === "call" ? strike + width : strike - width;
}

export function cappedPrice(side: Side, spot: number, strike: number, width: number, years: number, vol: number): number {
  const far = capStrike(side, strike, width);
  return price(side, spot, strike, years, vol) - (far > 0 && far < Infinity ? price(side, spot, far, years, vol) : 0);
}

export function cappedDelta(side: Side, spot: number, strike: number, width: number, years: number, vol: number): number {
  const far = capStrike(side, strike, width);
  return delta(side, spot, strike, years, vol) - (far > 0 && far < Infinity ? delta(side, spot, far, years, vol) : 0);
}

/** Price move at which an at-the-money option worth `u` per unit has paid `multiple` times its charge. */
export function capWidth(side: Side, spot: number, strike: number, years: number, vol: number, chargeMultiple: number): number {
  let unit = price(side, spot, strike, years, vol);
  for (let i = 0; i < 50; i++) unit = cappedPrice(side, spot, strike, chargeMultiple * unit, years, vol);
  return chargeMultiple * unit;
}

export interface Greeks {
  /** Dollars gained per dollar the market rises. */
  delta: number;
  /** Change in delta per dollar the market rises. */
  gamma: number;
  /** Dollars lost per day that passes. */
  theta: number;
  /** Dollars gained per point of volatility. */
  vega: number;
}

/** How the value of one capped option reacts to the market. */
export function cappedGreeks(side: Side, spot: number, strike: number, width: number, years: number, vol: number): Greeks {
  const curve = (k: number) => {
    if (!(k > 0) || k === Infinity || years <= 0 || vol <= 0) return 0;
    const s = vol * Math.sqrt(years);
    const d1 = Math.log(spot / k) / s + s / 2;
    return Math.exp((-d1 * d1) / 2) / Math.sqrt(2 * Math.PI) / (spot * s);
  };
  const gamma = curve(strike) - curve(capStrike(side, strike, width));
  const dollars = gamma * spot * spot * vol;
  return { delta: cappedDelta(side, spot, strike, width, years, vol), gamma, theta: (-dollars * vol) / 2 / 365, vega: (dollars * years) / 100 };
}

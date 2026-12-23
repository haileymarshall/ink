import type { ComponentChildren } from "preact";
import { useEffect } from "preact/hooks";
import { usePoll, type ChainSide, type Expiry, type Market, type Option, type Quote, type State } from "./api.ts";
import type { Payoff } from "./charts.tsx";
import { amount, date, percent, price, signed, span, strikePrice, unitPrice, usd } from "./format.ts";

export const Nado = ({ children }: { children: ComponentChildren }) => <a class="nado" href="https://nado.xyz" target="_blank" rel="noopener">{children}</a>;

const day = (t: number) => new Date(t * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
/** The way options are written elsewhere: BTC 26 Dec 48,000 Call. */
export const contractName = (symbol: string, expiry: number, strike: number, up: boolean) => `${symbol} ${day(expiry)} ${strikePrice(strike)} ${up ? "Call" : "Put"}`;

/** Two digits after the first that matters, with a real minus sign. */
const small = (n: number) => `${n < 0 ? "−" : ""}${Math.abs(n) >= 1000 ? Math.round(Math.abs(n)).toLocaleString("en-US") : Math.abs(n).toLocaleString("en-US", { maximumSignificantDigits: 3 })}`;
const dollars = (n: number) => `${n < 0 ? "−" : ""}${usd(Math.abs(n))}`;
const signedUnits = (n: number, symbol: string) => `${n > 0 ? "+" : ""}${small(n)} ${symbol}`;

export interface Pick { up: boolean; strike: number }

interface ChainProps { market: Market; now: number; days: number; setDays: (d: number) => void; up: boolean; picked: Pick | null; pick: (p: Pick) => void }

/** Every strike on sale: calls on the left, puts on the right. */
export function Chain({ market, now, days, setDays, up, picked, pick }: ChainProps) {
  const { data, stale, error } = usePoll<Expiry[]>(`chain?market=${market.symbol}`, 4);
  const all = stale ? null : data;
  const shown = all?.find((e) => e.days === days);
  // Around holidays two lengths can end on the same day, which is then listed once.
  const expiries = (all ?? []).filter((e, i, list) => e.expiry && list.findIndex((x) => x.expiry === e.expiry) === i);
  // Start on the strike closest to the market.
  const sold = (shown?.rows ?? []).filter((r) => (up ? r.call : r.put));
  const nearest = sold.length ? sold.reduce((a, r) => (Math.abs(r.strike - market.spot) < Math.abs(a.strike - market.spot) ? r : a)).strike : null;
  useEffect(() => { if (!picked && nearest !== null) pick({ up, strike: nearest }); }, [picked === null, nearest, up]);
  // The line for the market price goes above the first strike that is higher.
  const above = shown?.rows.findIndex((r) => r.strike > market.spot) ?? -1;
  const cells = (side: ChainSide | null, up: boolean, strike: number) => {
    const on = picked?.up === up && picked.strike === strike;
    const cell = (kind: string, text: ComponentChildren) => <td class={`${up ? "call" : "put"} ${kind}${on ? " on" : ""}`}>{text}</td>;
    if (!side) return [cell("delta", ""), cell("bid", ""), cell("ask", "")];
    const list = [
      cell("delta", side.delta.toFixed(2).replace("-", "−")),
      cell("bid", unitPrice(side.bid)),
      cell("ask", <button type="button" aria-pressed={on} aria-label={`${strikePrice(strike)} ${up ? "call" : "put"}, buy at ${unitPrice(side.ask)}`} onClick={() => pick({ up, strike })}>{unitPrice(side.ask)}</button>),
    ];
    return list;
  };
  return (
    <section class="chain paper">
      <div class="chain-bar">
        <h2>Option chain</h2>
        <div class="tabs" role="group" aria-label="Expiry">
          {expiries.map((e) => (
            <button key={e.days} type="button" aria-pressed={e.expiry === shown?.expiry} onClick={() => setDays(e.days)}>{day(e.expiry!)} <small>{span(e.expiry! - now)}</small></button>
          ))}
        </div>
      </div>
      {!shown ? <p class="empty">{error ?? "Loading strikes."}</p> : shown.closed ? <p class="empty">{shown.closed}</p> : (
        <table>
          <thead>
            <tr><th colSpan={3}>Calls</th><th /><th colSpan={3}>Puts</th></tr>
            <tr><th class="delta">Delta</th><th class="bid">Bid</th><th>Ask</th><th>Strike</th><th>Ask</th><th class="bid">Bid</th><th class="delta">Delta</th></tr>
          </thead>
          <tbody>
            {shown.rows.flatMap((r, i) => [
              i === above && <tr key="spot" class="spot"><td colSpan={7}><span>{market.symbol} {price(market.spot)}</span></td></tr>,
              <tr key={r.strike}>{cells(r.call, true, r.strike)}<th scope="row">{strikePrice(r.strike)}</th>{cells(r.put, false, r.strike).reverse()}</tr>,
            ])}
          </tbody>
        </table>
      )}
      <p class="fine">Prices are for 1 {market.symbol}. Ask is what you pay, with our fee in it. Bid is what we pay to take it back early. Strikes already well past the market price are not sold.</p>
    </section>
  );
}

/** What Nado has to do with this market, in numbers. */
export function NadoStrip({ market: m, status }: { market: Market; status: ComponentChildren }) {
  return (
    <section class="nado-strip black">
      <h2><Nado>Nado</Nado></h2>
      <dl>
        <div><dt>Index price</dt><dd>{price(m.spot)}</dd></div>
        <div><dt>Perp funding, a day</dt><dd>{m.funding === null ? "–" : percent(m.funding, 3)}</dd></div>
        <div><dt>Hedge wanted</dt><dd>{m.sold ? `${amount(m.target)} ${m.symbol}` : "–"}</dd></div>
        <div><dt>Hedge held</dt><dd>{m.position ? `${amount(m.position)} ${m.symbol}` : "–"}</dd></div>
        <div><dt>Status</dt><dd>{status}</dd></div>
      </dl>
    </section>
  );
}

/** The full terms of the option about to be bought. */
export function Terms({ q, option: o, market }: { q: Quote; option: Payoff; market: Market }) {
  const row = (label: string, value: ComponentChildren) => <div><dt>{label}</dt><dd>{value}</dd></div>;
  const g = q.greeks;
  return (
    <>
      <dl class="summary">
        {row("Price for 1 " + market.symbol, unitPrice(o.cost / o.size))}
        {row("Size", `${small(o.size)} ${market.symbol}`)}
        {row("Strike", price(o.strike))}
        {row("Breakeven", price(o.breakEven, o.strike))}
        {row("Payout stops growing at", price(o.capPrice, o.strike))}
        {row("Most you can make", usd(o.max - o.cost))}
        {row("Most you can lose", usd(o.cost))}
        {row("Chance of a profit", `about ${Math.round(q.chance * 100)}%`)}
        {row("Fee, included", usd(o.cost * (1 - 1 / (1 + q.markup))))}
        {row("Expires", date(Number(q.quote.expiry)))}
      </dl>
      <dl class="greeks">
        {row("Delta", signedUnits(g.delta * o.size, market.symbol))}
        {row("Gamma", small(g.gamma * o.size))}
        {row("Theta, a day", dollars(g.theta * o.size))}
        {row("Vega, a point", dollars(g.vega * o.size))}
        {row("Volatility used", `${(q.vol * 100).toFixed(1)}%`)}
      </dl>
      <p class="fine">{o.up ? "Call" : "Put"} with a capped payout (a {o.up ? "call" : "put"} spread). European: it settles once, in dollars, at expiry. Settled by {market.testFeed ? "this app's test price feed" : "Chainlink"}. The full payout is set aside in the contract when you buy.</p>
    </>
  );
}

/** Open options with the numbers a trader looks for. */
export function Positions({ options, now }: { options: Option[]; now: number }) {
  const heads = ["Contract", "Size", "Paid", "Mark", "Gain or loss", "Delta", "Theta", "Expires in", ""];
  const total = (f: (o: Option) => number) => options.reduce((a, o) => a + f(o), 0);
  const cells = (o: Option): ComponentChildren[] => {
    const gain = o.value! - o.cost;
    return [
      <b>{contractName(o.market, o.expiry, o.strike, o.up)}</b>, small(o.size), unitPrice(o.cost / o.size), unitPrice(o.value! / o.size),
      <span class={gain >= 0 ? "up" : "down"}>{signed(gain)}</span>,
      o.greeks ? signedUnits(o.greeks.delta * o.size, o.market) : "–", o.greeks ? dollars(o.greeks.theta * o.size) : "–",
      o.expiry > now ? span(o.expiry - now) : "Settling", <a class="quiet watch" href={`#/bet/${o.id}`}>{o.cashOut === null ? "View" : "Close"}</a>,
    ];
  };
  return (
    <>
      <div class="table pro-table">
        <table>
          <thead><tr>{heads.map((h) => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>{options.map((o) => <tr key={o.id}>{cells(o).map((c, i) => <td key={i} data-label={heads[i]}>{c}</td>)}</tr>)}</tbody>
        </table>
      </div>
      <p class="fine totals">Theta is what a day of waiting costs. {options.length} open, worth {usd(total((o) => o.value!))}. You paid {usd(total((o) => o.cost))}. Theta in all: <span class="whole">{dollars(total((o) => (o.greeks ? o.greeks.theta * o.size : 0)))}</span>.</p>
    </>
  );
}

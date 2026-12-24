import type { ComponentChildren } from "preact";
import type { Market, Option } from "./api.ts";
import { amount, percent, price, signed, span, strikePrice, unitPrice, usd } from "./format.ts";
import { Move, Protection } from "./ui.tsx";

export const day = (t: number) => new Date(t * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
/** The way options are written elsewhere: BTC 26 Dec 48,000 Call. */
export const contractName = (symbol: string, expiry: number, strike: number, up: boolean) => `${symbol} ${day(expiry)} ${strikePrice(strike)} ${up ? "Call" : "Put"}`;

/** Three digits that matter, with a real minus sign. */
export const small = (n: number) => `${n < 0 ? "−" : ""}${Math.abs(n) >= 1000 ? Math.round(Math.abs(n)).toLocaleString("en-US") : Math.abs(n).toLocaleString("en-US", { maximumSignificantDigits: Math.abs(n) < 0.001 ? 2 : 3 })}`;
export const dollars = (n: number) => `${n < 0 ? "−" : ""}${usd(Math.abs(n))}`;

function Table({ heads, rows, foot, empty }: { heads: string[]; rows: { key: string; cells: ComponentChildren[] }[] | null; foot?: ComponentChildren[]; empty: string }) {
  if (!rows) return <p class="empty">Loading.</p>;
  if (!rows.length) return <p class="empty">{empty}</p>;
  return (
    <div class="table">
      <table>
        <thead><tr>{heads.map((h) => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r) => <tr key={r.key}>{r.cells.map((c, i) => <td key={i} data-label={heads[i]}>{c}</td>)}</tr>)}</tbody>
        {foot && <tfoot><tr>{foot.map((c, i) => <td key={i} data-label={heads[i]}>{c}</td>)}</tr></tfoot>}
      </table>
    </div>
  );
}

const Contract = ({ o }: { o: Option }) => <a class={`contract-link ${o.up ? "call" : "put"}`} href={`#/bet/${o.id}`}>{contractName(o.market, o.expiry, o.strike, o.up)}</a>;
const Gain = ({ value }: { value: number }) => <span class={value >= 0 ? "up" : "down"}>{signed(value)}</span>;

export function Positions({ options, now }: { options: Option[] | null; now: number }) {
  const heads = ["Contract", "Size", "Paid", "Mark", "Value", "Profit", "Breakeven", "Expires in", ""];
  return <Table heads={heads} empty="No open positions. Pick a price in the chain to buy your first option." rows={options && options.map((o) => ({ key: o.id, cells: [
    <Contract o={o} />, small(o.size), unitPrice(o.cost / o.size), unitPrice(o.value! / o.size), usd(o.value!), <Gain value={o.value! - o.cost} />, price(o.breakEven, o.strike),
    o.expiry > now ? span(o.expiry - now) : "Settling", <a class="quiet tiny" href={`#/bet/${o.id}`}>{o.cashOut === null ? "View" : "Close"}</a>,
  ] }))} />;
}

/** What moves the value of everything held, one line each and added up. */
export function GreekTable({ options }: { options: Option[] | null }) {
  const live = options?.filter((o) => o.greeks) ?? null;
  const sum = (f: (o: Option) => number) => live!.reduce((a, o) => a + f(o) * o.size, 0);
  return <Table heads={["Contract", "Delta", "Gamma", "Theta, a day", "Vega, a point"]} empty="The Greeks of your open options show up here."
    rows={live && live.map((o) => ({ key: o.id, cells: [<Contract o={o} />, small(o.greeks!.delta * o.size), small(o.greeks!.gamma * o.size), dollars(o.greeks!.theta * o.size), dollars(o.greeks!.vega * o.size)] }))}
    foot={live?.length ? ["All of them", "", "", dollars(sum((o) => o.greeks!.theta)), dollars(sum((o) => o.greeks!.vega))] : undefined} />;
}

const ended = (o: Option) => (o.cashedOut ? "Closed early" : o.settlementPrice === null ? "Refunded" : price(o.settlementPrice, o.strike));

export const Finished = ({ options }: { options: Option[] | null }) => (
  <Table heads={["Contract", "Settled at", "Paid", "Got back", "Profit"]} empty="Options appear here once they end."
    rows={options && options.map((o) => ({ key: o.id, cells: [<Contract o={o} />, ended(o), usd(o.cost), usd(o.payout!), <Gain value={o.payout! - o.cost} />] }))} />
);

export const Everyone = ({ options, now }: { options: Option[] | null; now: number }) => (
  <Table heads={["Contract", "Bought", "Paid", "Result"]} empty="Nothing sold yet. Buy the first one."
    rows={options && options.map((o) => ({ key: o.id, cells: [<Contract o={o} />, o.openedAt ? `${span(now - o.openedAt)} ago` : "–", usd(o.cost), o.closed ? <Gain value={o.payout! - o.cost} /> : o.expiry > now ? `Ends in ${span(o.expiry - now)}` : "Settling"] }))} />
);

export const Hedges = ({ markets }: { markets: Market[] }) => (
  <Table heads={["Market", "Options cover", "Hedge wanted", "Hedge held", "Funding, a day", "Status"]} empty="No markets yet."
    rows={markets.map((m) => ({ key: m.symbol, cells: [<b>{m.symbol}</b>, m.sold ? usd(m.sold, 0) : "–", m.sold ? amount(m.target) : "–", m.position ? amount(m.position) : "–", m.funding === null ? "–" : percent(m.funding, 3), <Protection market={m} />] }))} />
);

export const MarketTable = ({ markets }: { markets: Market[] }) => (
  <Table heads={["Market", "Price", "24 hours", "High", "Low", "Volatility", "Funding, a day", ""]} empty="No markets yet."
    rows={markets.map((m) => ({ key: m.symbol, cells: [<span><b>{m.symbol}</b> <small>{m.name}</small></span>, price(m.spot), <Move value={m.change} />, price(m.high, m.spot), price(m.low, m.spot), `${(m.vol * 100).toFixed(1)}%`, m.funding === null ? "–" : percent(m.funding, 3), <a class="quiet tiny" href={`#/trade/${m.symbol}`}>Trade</a>] }))} />
);

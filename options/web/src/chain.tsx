import type { ComponentChildren } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { usePoll, type Book as BookData, type ChainSide, type Expiry, type Market } from "./api.ts";
import { price, priceDigits, strikePrice, unitPrice } from "./format.ts";
import { small } from "./tables.tsx";
import { Nado } from "./ui.tsx";

/** A strike the person chose, or how far away they want one. */
export type Aim = "safe" | "near" | "bold" | number;

/** The strike to use: a chosen one while it is still sold, otherwise the best match. */
export function strikeFor(shown: Expiry | undefined, up: boolean, aim: Aim, spot: number): number | null {
  const sold = (shown?.rows ?? []).filter((r) => (up ? r.call : r.put)?.ask).map((r) => r.strike);
  if (!sold.length) return null;
  if (typeof aim === "number" && sold.includes(aim)) return aim;
  if (aim === "safe" || aim === "bold") return (aim === "safe") === up ? sold[0] : sold[sold.length - 1];
  return sold.reduce((a, k) => (Math.abs(k - spot) < Math.abs(a - spot) ? k : a));
}

const COLUMNS: [string, string, (s: ChainSide, m: Market) => string][] = [
  ["vega", "Vega", (s) => small(s.vega)],
  ["theta", "Theta", (s) => small(s.theta)],
  ["gamma", "Gamma", (s) => small(s.gamma)],
  ["iv", "IV", (_, m) => `${(m.vol * 100).toFixed(1)}%`],
  ["delta", "Delta", (s) => s.delta.toFixed(2).replace("-", "−")],
];

interface ChainProps { market: Market; shown: Expiry | undefined; error: string | null; up: boolean; strike: number | null; pick: (up: boolean, strike: number) => void }

/** Every strike on sale: calls on the left, puts on the right. */
export function Chain({ market, shown, error, up, strike, pick }: ChainProps) {
  const box = useRef<HTMLDivElement>(null);
  // The line for the market price goes above the first strike that is higher.
  const above = shown?.rows.findIndex((r) => r.strike > market.spot) ?? -1;
  const ready = !!shown?.rows.length;
  useEffect(() => {
    // Open with the market price in the middle.
    const line = box.current?.querySelector<HTMLElement>(".spot");
    if (line) box.current!.scrollTop = line.offsetTop - box.current!.clientHeight / 2;
  }, [ready, market.symbol, shown?.expiry]);
  if (!shown) return <p class="empty">{error ?? "Loading strikes."}</p>;
  if (shown.closed) return <p class="empty">{shown.closed}</p>;

  const cells = (side: ChainSide | null, isCall: boolean, k: number) => {
    const on = up === isCall && strike === k;
    const kind = isCall ? "call" : "put";
    const td = (name: string, text: ComponentChildren) => <td key={`${kind}${name}`} class={`${kind} ${name}`}>{text}</td>;
    const about = COLUMNS.map(([id, , f]) => td(id, side ? f(side, market) : ""));
    const prices = [
      td("bid", side ? <span class="cell">{unitPrice(side.bid)}</span> : <span class="none">–</span>),
      td("mark", side ? unitPrice(side.mark) : ""),
      td("ask", side?.ask ? <button class="cell" type="button" aria-pressed={on} aria-label={`${strikePrice(k)} ${kind}, buy at ${unitPrice(side.ask)}`} onClick={() => pick(isCall, k)}>{unitPrice(side.ask)}</button> : <span class="none">–</span>),
    ];
    return isCall ? [...about, ...prices] : [...prices, ...about.reverse()];
  };
  const heads = (isCall: boolean) => {
    const about = COLUMNS.map(([id, label]) => <th key={id} class={id}>{label}</th>);
    const prices = [["bid", "Bid"], ["mark", "Mark"], ["ask", "Ask"]].map(([id, label]) => <th key={id} class={id}>{label}</th>);
    return isCall ? [...about, ...prices] : [...prices, ...about.reverse()];
  };
  return (
    <div class="chain" ref={box}>
      <table>
        <thead><tr>{heads(true)}<th class="strike">Strike</th>{heads(false)}</tr></thead>
        <tbody>
          {shown.rows.flatMap((r, i) => [
            i === above && <tr key="spot" class="spot"><td colSpan={17}><span>{market.symbol} {price(market.spot)}</span></td></tr>,
            <tr key={r.strike}>{cells(r.call, true, r.strike)}<th scope="row" class="strike">{strikePrice(r.strike)}</th>{cells(r.put, false, r.strike)}</tr>,
          ])}
        </tbody>
      </table>
    </div>
  );
}

/** The live order book of the exchange we hedge on. */
export function Book({ market }: { market: Market }) {
  const { data, stale, error } = usePoll<BookData>(`book?market=${market.symbol}`, 3);
  if (!data || stale) return <p class="empty">{error ?? "Loading Nado's order book."}</p>;
  const digits = priceDigits(market.spot);
  const total = (rows: [number, number][]) => rows.slice(0, 7).reduce<[number, number, number][]>((a, [p, s]) => [...a, [p, s, (a.at(-1)?.[2] ?? 0) + s]], []);
  const [bids, asks] = [total(data.bids), total(data.asks)];
  if (!bids.length || !asks.length) return <p class="empty">Nobody is quoting this market on Nado right now.</p>;
  const most = Math.max(bids.at(-1)![2], asks.at(-1)![2]);
  const row = (kind: "bid" | "ask") => ([p, s, sum]: [number, number, number]) => (
    <li key={p} class={kind} style={{ "--depth": `${(sum / most) * 100}%` }}><b>{p.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}</b><span>{small(s)}</span><span>{small(sum)}</span></li>
  );
  return (
    <div class="book">
      <p class="book-head"><span>Price</span><span>Size ({market.symbol})</span><span>Total</span></p>
      <ul>{[...asks].reverse().map(row("ask"))}</ul>
      <p class="book-spot">{price(market.spot)} <small>Spread {price(asks[0][0] - bids[0][0], market.spot)}</small></p>
      <ul>{bids.map(row("bid"))}</ul>
      <p class="fine">{market.symbol} perpetual on <Nado>Nado</Nado>, where we hedge what we sell.</p>
    </div>
  );
}

import { usePoll, type Expiry, type State } from "./api.ts";
import { useSize } from "./brush.tsx";
import { Chain, strikeFor } from "./chain.tsx";
import { price } from "./format.ts";
import { Icon, type IconName } from "./icons.tsx";
import { network } from "./network.ts";
import { Ridge, type Peak } from "./ridge.tsx";
import { Move, Nado, Seal } from "./ui.tsx";

/** Hills drawn from fixed points, so that the page looks the same before any price has loaded. */
const HILLS = [
  [0.62, 0.5, 0.58, 0.4, 0.52, 0.34, 0.46, 0.3, 0.44, 0.38, 0.5],
  [0.78, 0.7, 0.74, 0.6, 0.66, 0.52, 0.62, 0.5, 0.56, 0.42, 0.5],
];
const FRONT = [0.92, 0.84, 0.88, 0.76, 0.82, 0.7, 0.74, 0.6, 0.68, 0.54, 0.6];

function Mountains() {
  const [box, { w, h }] = useSize<HTMLDivElement>({ w: 1200, h: 520 });
  const line = (ys: number[], to = w): Peak[] => ys.map((y, i) => [(i / (ys.length - 1)) * to, y * h]);
  return <div class="mountains" ref={box} aria-hidden="true"><Ridge id="hero" peaks={line(FRONT, w * 1.12)} behind={HILLS.map((l) => line(l))} width={w} height={h} birds /></div>;
}

const POINTS: [IconName, string, string][] = [
  ["trade", "A full option chain", "Every strike with its bid, mark, ask, volatility and Greeks. Simple mode asks three questions instead."],
  ["reserve", "Payouts locked up front", "The contract sets aside your top payout when you buy, and sends it to your wallet at expiry."],
  ["markets", "Hedged on Nado", "Live prices and the order book come from Nado, the exchange on Ink where we hedge what we sell."],
  ["challenges", "Bet against a friend", "Pick a market, a side and when it ends, then share the link. The winner takes both stakes."],
];

export function Landing({ state }: { state: State | null }) {
  const top = state?.markets[0];
  const { data } = usePoll<Expiry[]>(top ? `chain?market=${top.symbol}` : null, 6);
  const shown = data?.find((e) => e.days === 3 && e.rows.length) ?? data?.find((e) => e.rows.length);
  return (
    <div class="landing">
      <header>
        <a class="brand" href="#/"><Seal size={30} class="filled" />Ink Duets</a>
        <nav aria-label="Main"><a href="#/markets">Markets</a><a href="#/challenges">Challenges</a><a href="#/how">How it works</a></nav>
        <a class="solid" href="#/trade">Launch app</a>
      </header>
      <section class="hero">
        <Mountains />
        <h1>Options on Ink,<br />hedged on Nado.</h1>
        <p class="lead">Buy calls and puts on Bitcoin, Ethereum, stocks and gold. You always know the most you can lose before you buy.</p>
        <div class="hero-links"><a class="solid large" href="#/trade">Launch app</a><a class="quiet large" href="#/how">How it works</a></div>
        {state && <p class="fine">{network(state).label}</p>}
      </section>
      {state && top && (
        <section class="preview" aria-label="The live option chain">
          <div class="preview-bar"><b>{top.symbol}</b><span>{price(top.spot)}</span><Move value={top.change} /><i>Live</i></div>
          <div inert><Chain market={top} shown={shown} error={null} up strike={strikeFor(shown, true, "near", top.spot)} pick={() => {}} /></div>
        </section>
      )}
      <section class="points">{POINTS.map(([icon, title, text]) => <article key={title}><Icon name={icon} size={22} /><h2>{title}</h2><p>{text}</p></article>)}</section>
      {state && (
        <section class="ticker" aria-label="Markets">
          {state.markets.map((m) => <a key={m.symbol} href={`#/trade/${m.symbol}`}><b>{m.symbol}</b><span>{price(m.spot)}</span><Move value={m.change} /></a>)}
        </section>
      )}
      <section class="last"><h2>Your first option takes a minute.</h2><a class="solid large" href="#/trade">Launch app</a></section>
      <footer><span>Priced and hedged on <Nado>Nado</Nado>. Settled on Ink.</span>{state && <a href={`${network(state).explorer}/address/${state.desk}`} target="_blank" rel="noopener">Contract</a>}</footer>
    </div>
  );
}

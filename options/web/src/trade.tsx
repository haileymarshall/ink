import { useEffect, useMemo, useState } from "preact/hooks";
import { usePoll, type Expiry, type Market, type Option, type Quote, type State } from "./api.ts";
import { Book, Chain, strikeFor, type Aim } from "./chain.tsx";
import { PayoffChart, PriceChart, type Payoff } from "./charts.tsx";
import { date, percent, price, span, strikePrice, unitPrice, usd } from "./format.ts";
import { Icon } from "./icons.tsx";
import { network } from "./network.ts";
import { contractName, day, dollars, Everyone, Finished, GreekTable, Hedges, Positions, small } from "./tables.tsx";
import { Move, Nado, Panel, Protection, Tabs } from "./ui.tsx";
import { explain, type Account } from "./wallet.ts";

const NOBODY = "0x0000000000000000000000000000000000000001";
/** The lengths offered in Simple. Pro lists every expiry above the chain. */
const EASY = [1, 3, 7];

interface TradeProps { state: State; market: Market; account: Account; mine: Option[] | null; bought: () => void; connect: () => void }

export function Trade({ state, market, account, mine, bought, connect }: TradeProps) {
  const [pro, setPro] = useState(() => localStorage.getItem("ink-view") === "pro");
  const [view, setView] = useState<"chain" | "chart">("chain");
  const [up, setUp] = useState(true);
  const [days, setDays] = useState(3);
  const [aim, setAim] = useState<Aim>("near");
  const [budget, setBudget] = useState("25");
  useEffect(() => setAim("near"), [market.symbol]);

  const chain = usePoll<Expiry[]>(`chain?market=${market.symbol}`, 4);
  // Around holidays two lengths can end on the same day, which is then listed once.
  const expiries = (chain.stale ? [] : chain.data ?? []).filter((e, i, all) => e.expiry && all.findIndex((x) => x.expiry === e.expiry) === i);
  const wanted = chain.stale ? undefined : chain.data?.find((e) => e.days === days);
  const shown = expiries.find((e) => e.expiry === wanted?.expiry) ?? expiries[0];
  const strike = strikeFor(shown, up, aim, market.spot);

  const spend = Number(budget);
  const valid = spend >= state.minBudget && spend <= state.maxBudget;
  const query = `market=${market.symbol}&side=${up ? "up" : "down"}&days=${shown?.days}&budget=${spend}&strike=${strike}`;
  const quote = usePoll<Quote>(valid && strike !== null ? `quote?${query}&buyer=${account.address ?? NOBODY}` : null, 6);
  // Never show the terms of one option next to the choices of another.
  const q = valid && !quote.stale && !quote.error ? quote.data : null;
  const option: Payoff | null = q && {
    up, strike: Number(q.quote.strike) / 1e8, size: Number(q.quote.size) / 1e18, cost: Number(q.quote.premium) / 1e6,
    max: Number(q.quote.maxPayout) / 1e6, breakEven: q.breakEven, capPrice: q.capPrice,
  };
  const levels = useMemo(
    () => (option ? [{ price: option.breakEven, label: "Breakeven" }, { price: option.strike, label: "Strike" }, { price: option.capPrice, label: "Top payout" }] : []),
    [option?.breakEven, option?.capPrice, option?.strike],
  );
  const choose = (isCall: boolean, k: number) => { setUp(isCall); setAim(k); };

  return (
    <main class="trade">
      <Panel class="market-bar">
        <h1>{market.symbol}<small>{market.name}</small></h1>
        <p class="spot-price">{price(market.spot)}</p>
        <dl>
          <div><dt>24 hours</dt><dd><Move value={market.change} /></dd></div>
          <div><dt>High</dt><dd>{price(market.high, market.spot)}</dd></div>
          <div><dt>Low</dt><dd>{price(market.low, market.spot)}</dd></div>
          <div><dt>Volatility</dt><dd>{(market.vol * 100).toFixed(1)}%</dd></div>
          <div><dt>Nado funding, a day</dt><dd>{market.funding === null ? "–" : percent(market.funding, 3)}</dd></div>
          <div><dt>Nado hedge</dt><dd><Protection market={market} brief /></dd></div>
        </dl>
      </Panel>
      <Panel class="desk">
        <div class="bar">
          <Tabs label="Expiry" class="tabs line" value={shown?.days ?? 0} set={setDays} items={expiries.map((e) => [e.days, day(e.expiry!)] as const)} />
          <Tabs label="Show" class="switch" value={view} set={setView} items={[["chain", "Chain"], ["chart", "Chart"]]} />
        </div>
        {view === "chain" ? (
          <>
            <p class="sides-head"><b>Calls</b><span>{shown && <><b>{date(shown.expiry!)}</b> {span(shown.expiry! - state.now)}</>}</span><b>Puts</b></p>
            <Chain {...{ market, shown, up, strike }} error={chain.error} pick={choose} />
          </>
        ) : <PriceChart market={market} levels={levels} first="candles" />}
      </Panel>
      <Activity {...{ state, account, mine, connect }} />
      <Ticket {...{ state, market, account, connect, bought, pro, up, setUp, aim, setAim, expiries, shown, setDays, strike, budget, setBudget, valid, query, q, option }}
        setPro={(v) => { localStorage.setItem("ink-view", v ? "pro" : "simple"); setPro(v); }} error={quote.error ?? shown?.closed ?? chain.error} />
    </main>
  );
}

function Activity({ state, account, mine, connect }: { state: State; account: Account; mine: Option[] | null; connect: () => void }) {
  const [tab, setTab] = useState<"positions" | "greeks" | "history" | "all" | "hedge">("positions");
  const trades = usePoll<Option[]>(tab === "all" ? "trades" : null, 5);
  const open = mine?.filter((o) => !o.closed) ?? null;
  const personal = tab === "positions" || tab === "greeks" || tab === "history";
  return (
    <Panel class="activity">
      <div class="bar">
        <Tabs label="Show" class="tabs line" value={tab} set={setTab} items={[
          ["positions", `Positions${open?.length ? ` (${open.length})` : ""}`], ["greeks", "Greeks"], ["history", "History"], ["all", "All trades"], ["hedge", "Nado hedge"],
        ]} />
      </div>
      <div class="scroll">
        {personal && !account.address ? (
          <div class="blank"><Icon name="wallet" size={26} /><p>Wallet not connected</p><button class="quiet" type="button" onClick={connect}>Connect wallet</button></div>
        ) : tab === "positions" ? <Positions options={open} now={state.now} />
          : tab === "greeks" ? <GreekTable options={open} />
          : tab === "history" ? <Finished options={mine?.filter((o) => o.closed) ?? null} />
          : tab === "all" ? <Everyone options={trades.data} now={state.now} />
          : <Hedges markets={state.markets} />}
      </div>
    </Panel>
  );
}

interface TicketProps {
  state: State; market: Market; account: Account; connect: () => void; bought: () => void; pro: boolean; setPro: (v: boolean) => void;
  up: boolean; setUp: (v: boolean) => void; aim: Aim; setAim: (a: Aim) => void; expiries: Expiry[]; shown: Expiry | undefined; setDays: (d: number) => void; strike: number | null;
  budget: string; setBudget: (v: string) => void; valid: boolean; query: string; q: Quote | null; option: Payoff | null; error: string | null;
}

function Ticket(t: TicketProps) {
  const { state, market, account, option, q, pro, shown } = t;
  const net = network(state);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const [tab, setTab] = useState<"payoff" | "book" | "terms">("payoff");
  useEffect(() => setNote(null), [market.symbol]);
  const spend = Number(t.budget);
  const needsMoney = account.balance !== null && account.balance < spend;
  const refused = t.valid ? t.error : null;
  const usual = q ? market.vol * Math.sqrt(Math.max(0, Number(q.quote.expiry) - state.now) / 31_536_000) : 0;
  const strikes = (shown?.rows ?? []).filter((r) => (t.up ? r.call : r.put)?.ask).map((r) => r.strike);

  const act = async (fn: () => Promise<void>, done: string) => {
    setBusy(true);
    setNote({ text: "Confirm in your wallet" });
    try {
      await fn();
      setNote({ text: done });
    } catch (e) {
      setNote({ text: explain(e), bad: true });
    }
    setBusy(false);
  };
  const submit = (e: Event) => {
    e.preventDefault();
    if (!account.address) return t.connect();
    if (needsMoney) return net.getMoney ? void window.open(net.getMoney, "_blank", "noopener") : void act(account.mint, "You now have $1,000 more of test money.");
    void act(async () => {
      const id = await account.buy(t.query, spend, { up: t.up, breakEven: option!.breakEven }, (text) => setNote({ text }));
      t.bought();
      location.hash = `#/bet/${id}`;
    }, "Bought. It pays out by itself when it ends.");
  };
  const label = !account.address ? "Connect wallet" : needsMoney ? (net.getMoney ? `Get ${net.dollars}` : "Get $1,000 of test money") : `Buy ${t.up ? "call" : "put"} for ${usd(t.valid ? spend : 0, spend % 1 ? 2 : 0)}`;
  const greek = (name: string, value: string | undefined, about: string) => <div><dt title={about}>{name}</dt><dd>{value ?? "–"}</dd></div>;

  return (
    <form class="ticket panel" onSubmit={submit}>
      <div class="bar">
        <h2 class="contract">{option && q ? contractName(market.symbol, Number(q.quote.expiry), option.strike, option.up) : market.name}</h2>
        <Tabs label="View" class="switch" value={pro ? 1 : 0} set={(v) => t.setPro(v === 1)} items={[[0, "Simple"], [1, "Pro"]]} />
      </div>
      <div class="ticket-body">
        {!pro && <p class="ask">What's your market outlook?</p>}
        <div class="sides" role="radiogroup" aria-label="Direction">
          {[true, false].map((v) => (
            <label key={String(v)} class={v ? "up" : "down"}>
              <input type="radio" name="side" checked={t.up === v} onChange={() => { t.setUp(v); if (typeof t.aim === "number") t.setAim("near"); }} />
              <span><Icon name={v ? "up" : "down"} size={16} />{pro ? (v ? "Call" : "Put") : v ? "Bullish" : "Bearish"}</span>
            </label>
          ))}
        </div>
        {pro ? (
          <label class="pair">Strike
            <select value={String(t.strike)} onChange={(e) => t.setAim(Number(e.currentTarget.value))}>{strikes.map((k) => <option key={k} value={String(k)}>${strikePrice(k)}</option>)}</select>
          </label>
        ) : (
          <>
            <fieldset><legend>How far will it go?</legend>
              <Tabs label="How far" class="choices" value={typeof t.aim === "number" ? "" : t.aim} set={(a) => t.setAim(a as Aim)} items={[["safe", "A little"], ["near", "Some"], ["bold", "A lot"]]} />
            </fieldset>
            <fieldset><legend>By when?</legend>
              <Tabs label="Ends in" class="choices" value={shown?.days ?? 0} set={t.setDays} items={t.expiries.filter((e) => EASY.includes(e.days)).map((e) => [e.days, e.days === 1 ? "1 day" : `${e.days} days`] as const)} />
            </fieldset>
          </>
        )}
        <fieldset class="spend">
          <legend><label for="budget">{pro ? "Premium to pay" : "You spend"}</label></legend>
          <div class="money"><span>$</span><input id="budget" type="number" inputMode="decimal" min={state.minBudget} max={state.maxBudget} step="any" required value={t.budget} onInput={(e) => t.setBudget(e.currentTarget.value)} /></div>
          <div class="choices small">
            {[10, 25, 50, 100, 200].filter((v) => v >= state.minBudget && v <= state.maxBudget).map((v) => <button key={v} type="button" aria-pressed={spend === v} onClick={() => t.setBudget(String(v))}>${v}</button>)}
          </div>
        </fieldset>
        <dl class="limits">
          <div><dt>Max loss</dt><dd class="down">{option ? usd(option.cost) : "–"}</dd></div>
          <div><dt>Breakeven</dt><dd>{option ? price(option.breakEven, option.strike) : "–"}</dd></div>
          <div><dt>Max profit</dt><dd class="up">{option ? usd(option.max - option.cost) : "–"}</dd></div>
        </dl>
        <div class="stage">
          {tab === "book" ? <Book market={market} /> : !option || !q ? (
            <p class="empty">{!t.valid ? `Enter an amount between $${state.minBudget} and $${state.maxBudget}.` : refused ?? "Getting a price."}</p>
          ) : tab === "payoff" ? <PayoffChart option={option} spot={q.spot} symbol={market.symbol} usual={usual} /> : (
            <dl class="summary">
              <div><dt>Price for 1 {market.symbol}</dt><dd>{unitPrice(option.cost / option.size)}</dd></div>
              <div><dt>Size</dt><dd>{small(option.size)} {market.symbol}</dd></div>
              <div><dt>Payout stops growing at</dt><dd>{price(option.capPrice, option.strike)}</dd></div>
              <div><dt>Chance of a profit</dt><dd>about {Math.round(q.chance * 100)}%</dd></div>
              <div><dt>Volatility used</dt><dd>{(q.vol * 100).toFixed(1)}%</dd></div>
              <div><dt>Our fee, included</dt><dd>{usd(option.cost * (1 - 1 / (1 + q.markup)))}</dd></div>
              <div><dt>Expires</dt><dd>{date(Number(q.quote.expiry))}</dd></div>
              <div><dt>Settled by</dt><dd>{market.testFeed ? "Test price feed" : "Chainlink"}, in dollars</dd></div>
            </dl>
          )}
        </div>
      </div>
      <dl class="greeks">
        {greek("Delta", option && q ? small(q.greeks.delta * option.size) : undefined, `Dollars gained when ${market.symbol} rises by $1`)}
        {greek("Gamma", option && q ? small(q.greeks.gamma * option.size) : undefined, `How fast delta changes when ${market.symbol} rises by $1`)}
        {greek("Vega", option && q ? dollars(q.greeks.vega * option.size) : undefined, "Dollars gained when volatility rises by one point")}
        {greek("Theta", option && q ? dollars(q.greeks.theta * option.size) : undefined, "What one day of waiting costs")}
      </dl>
      <Tabs label="Details" class="tabs foot" value={tab} set={setTab} items={[["payoff", "Payoff"], ["terms", "Terms"], ["book", "Nado book"]]} />
      <div class="ticket-end">
        <button class="buy" type="submit" disabled={busy || state.paused || (!!account.address && !needsMoney && (!option || !!refused))}>{label}</button>
        {note ? <p class={`note${note.bad ? " bad" : ""}`} role="status">{note.text}</p>
          : account.address && account.gas === 0n ? <p class="note">You need a little ETH on {net.name} for fees. <a href={net.getGas} target="_blank" rel="noopener">Get some</a>.</p>
          : <p class="note">Hedged on <Nado>Nado</Nado>. Your payout is held by the contract.</p>}
      </div>
    </form>
  );
}

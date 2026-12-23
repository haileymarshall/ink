import "@fontsource/shippori-mincho-b1/latin-800.css";
import "@fontsource/zen-kaku-gothic-new/latin-400.css";
import "@fontsource/zen-kaku-gothic-new/latin-700.css";
import "./style.css";
import { Component, render, type ComponentChildren } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { usePoll, type Market, type Option, type Quote, type State } from "./api.ts";
import { BetPage } from "./bet.tsx";
import { ChallengePage, Challenges } from "./challenges.tsx";
import { PayoffChart, PriceChart, Spark, type Payoff } from "./charts.tsx";
import { amount, date, percent, price, short, signed, span, usd } from "./format.ts";
import { Chain, contractName, Nado, NadoStrip, Positions, Terms, type Pick } from "./pro.tsx";
import { Page, Seal } from "./ui.tsx";
import { explain, useAccount, type Account, type Wallet } from "./wallet.ts";

const FAUCET = "https://inkonchain.com/faucet";
const EXPLORER = "https://explorer-sepolia.inkonchain.com/address/";
const PAGES = [["trade", "Trade"], ["challenges", "Challenges"], ["portfolio", "Portfolio"], ["reserve", "Reserve"], ["how", "How it works"]] as const;

function useRoute(): [string, string | undefined] {
  const read = () => location.hash.replace(/^#\/?/, "").split("/");
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const changed = () => { setRoute(read()); scrollTo(0, 0); };
    addEventListener("hashchange", changed);
    return () => removeEventListener("hashchange", changed);
  }, []);
  return [route[0] || "trade", route[1]];
}

const Move = ({ value }: { value: number }) => <span class={value >= 0 ? "up" : "down"}>{percent(value)}</span>;
const Side = ({ up }: { up: boolean }) => <span class={`side ${up ? "up" : "down"}`}>{up ? "Up" : "Down"}</span>;

function Tile({ label, value, note }: { label: string; value: ComponentChildren; note?: ComponentChildren }) {
  return <div class="tile"><span>{label}</span><b>{value}</b>{note && <small>{note}</small>}</div>;
}

/** Shows a way back when a page breaks, instead of nothing at all. */
class Safe extends Component<{ children: ComponentChildren }, { broken: boolean }> {
  state = { broken: false };
  componentDidCatch(e: unknown) {
    console.error(e);
    this.setState({ broken: true });
  }
  render() {
    if (!this.state.broken) return this.props.children;
    return (
      <main class="bet over">
        <div><h1>This page broke</h1><p class="lead">Your money and your bets are safe: they are held by the contract, not by this page.</p>
          <button class="solid" type="button" onClick={() => location.reload()}>Load it again</button></div>
      </main>
    );
  }
}

/** Basic asks up or down. Pro shows strikes, the chain and the Greeks. Remembered on this device. */
function usePro(): [boolean, (v: boolean) => void] {
  const [pro, setPro] = useState(() => localStorage.getItem("ink-view") === "pro");
  return [pro, (v) => { localStorage.setItem("ink-view", v ? "pro" : "basic"); setPro(v); }];
}

function App() {
  const [pro, setPro] = usePro();
  const [page, param] = useRoute();
  const { data: state, error } = usePoll<State>("state", 3);
  const account = useAccount(state);
  const mine = usePoll<Option[]>(account.address ? `options?buyer=${account.address}` : null, 4);
  const [choosing, setChoosing] = useState(false);
  const market = state?.markets.find((m) => m.symbol === param) ?? state?.markets[0];

  useEffect(() => {
    document.title = page === "trade" && market ? `${market.symbol} ${price(market.spot)} · Ink Duets` : "Ink Duets";
  }, [page, market?.symbol, market?.spot]);

  return (
    <>
      <header>
        <a class="brand" href="#/trade"><Seal size={34} class="filled" />Ink Duets</a>
        <nav aria-label="Main">
          {PAGES.map(([id, label]) => <a key={id} href={`#/${id}`} aria-current={page === id ? "page" : undefined}>{label}</a>)}
        </nav>
        <span class="network">Test network, fake money</span>
        <div class="views" role="group" aria-label="View">
          {[false, true].map((v) => <button key={String(v)} type="button" aria-pressed={pro === v} onClick={() => setPro(v)}>{v ? "Pro" : "Basic"}</button>)}
        </div>
        {account.address ? (
          <button class="quiet wallet" type="button" onClick={() => setChoosing(true)}>
            {account.balance !== null && <b>{usd(account.balance)}</b>}{short(account.address)}
          </button>
        ) : (
          <button class="solid" type="button" onClick={() => setChoosing(true)}>Connect wallet</button>
        )}
      </header>
      {error && <p class="alert" role="alert">The server is not answering, so prices may be old. Trying again.</p>}
      {state?.paused && <p class="alert" role="status">New bets and cashing out are paused right now. Everything already running still ends and pays out as normal.</p>}
      {account.kept > 0 && <KeptMoney account={account} />}
      <Safe key={`${page}/${param ?? ""}`}>
      {!state || !market ? (
        <main class="bet"><p class="empty">{error ? "Waiting for the server." : "Loading markets."}</p></main>
      ) : page === "bet" && param ? (
        <BetPage key={param} id={param} state={state} account={account} />
      ) : page === "challenge" && param ? (
        <ChallengePage key={param} id={Number(param)} state={state} account={account} connect={() => setChoosing(true)} />
      ) : page === "challenges" ? (
        <Challenges state={state} account={account} connect={() => setChoosing(true)} />
      ) : page === "portfolio" ? (
        <Portfolio pro={pro} account={account} options={mine.data} state={state} connect={() => setChoosing(true)} />
      ) : page === "reserve" ? (
        <Reserve state={state} />
      ) : page === "how" ? (
        <HowItWorks state={state} />
      ) : (
        <Trade pro={pro} state={state} market={market} account={account} mine={mine.data} bought={mine.refresh} connect={() => setChoosing(true)} />
      )}
      </Safe>
      {state && (
        <footer class="black">
          <p><b>Priced and hedged on <Nado>Nado</Nado>.</b> Settled and paid by a contract on Ink.</p>
          <p><a href={EXPLORER + state.desk} target="_blank" rel="noopener">Contract {short(state.desk)}</a></p>
        </footer>
      )}
      {choosing && <WalletDialog account={account} close={() => setChoosing(false)} />}
    </>
  );
}

/** A payout the dollar token would not deliver waits in the contract until its owner collects it. */
function KeptMoney({ account }: { account: Account }) {
  const [note, setNote] = useState("");
  const collect = () => account.collect().then(() => setNote(""), (e) => setNote(explain(e)));
  return <p class="alert" role="status">{usd(account.kept)} of yours could not be delivered and is waiting. <button class="text" type="button" onClick={() => void collect()}>Collect it</button> {note}</p>;
}

function WalletDialog({ account, close }: { account: Account; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [note, setNote] = useState("");
  useEffect(() => ref.current!.showModal(), []);
  const pick = async (w: Wallet) => {
    setNote(`Open ${w.name} to continue`);
    try {
      await account.connect(w);
      close();
    } catch (e) {
      setNote(explain(e));
    }
  };
  return (
    <dialog ref={ref} onClose={close} onClick={(e) => { if (e.target === ref.current) close(); }}>
      <div class="dialog">
        <h2>{account.address ? "Your wallet" : "Connect a wallet"}</h2>
        {account.address ? (
          <>
            <p class="mono">{account.address}</p>
            <p>{account.balance === null ? "Reading balance." : `${usd(account.balance)} of test money`}</p>
            <button class="quiet" type="button" onClick={() => { account.disconnect(); close(); }}>Disconnect</button>
          </>
        ) : account.wallets.length ? (
          account.wallets.map((w) => (
            <button key={w.id} class="quiet row" type="button" onClick={() => void pick(w)}>
              {w.icon && <img src={w.icon} alt="" width="24" height="24" />}{w.name}
            </button>
          ))
        ) : (
          <p>No wallet was found in this browser. Install one, such as <a href="https://metamask.io/download" target="_blank" rel="noopener">MetaMask</a>, then reload this page.</p>
        )}
        {note && <p role="status">{note}</p>}
        <button class="text" type="button" onClick={close}>Close</button>
      </div>
    </dialog>
  );
}

function MarketList({ markets, current }: { markets: Market[]; current: string }) {
  const list = useRef<HTMLElement>(null);
  const groups = [...new Set(markets.map((m) => m.group))];
  useEffect(() => {
    // On small screens the list is a strip that scrolls sideways.
    const [box, chosen] = [list.current!, list.current!.querySelector<HTMLElement>("[aria-current]")];
    if (chosen) box.scrollLeft = chosen.offsetLeft - box.offsetLeft - (box.clientWidth - chosen.offsetWidth) / 2;
  }, [current]);
  return (
    <nav class="markets wash" aria-label="Markets" ref={list}>
      {groups.map((g) => (
        <section key={g}>
          <h2>{g}</h2>
          {markets.filter((m) => m.group === g).map((m) => (
            <a key={m.symbol} href={`#/trade/${m.symbol}`} aria-current={m.symbol === current ? "true" : undefined}>
              <span><b>{m.symbol}</b><small>{m.name}</small></span>
              <Spark points={m.spark} up={m.change >= 0} />
              <span class="right"><b>{price(m.spot)}</b><small><Move value={m.change} /></small></span>
            </a>
          ))}
        </section>
      ))}
    </nav>
  );
}

interface TradeProps { pro: boolean; state: State; market: Market; account: Account; mine: Option[] | null; bought: () => void; connect: () => void }

function Trade({ pro, state, market, account, mine, bought, connect }: TradeProps) {
  const [up, setUp] = useState(true);
  const [days, setDays] = useState(state.days[1] ?? state.days[0]);
  const [budget, setBudget] = useState("25");
  const [tab, setTab] = useState<"mine" | "all">("mine");
  const [strike, setStrike] = useState<number | null>(null);
  useEffect(() => setStrike(null), [market.symbol, days, pro]);
  const trades = usePoll<Option[]>("trades", 5);
  const spend = Number(budget);
  const valid = spend >= state.minBudget && spend <= state.maxBudget;
  const query = `market=${market.symbol}&side=${up ? "up" : "down"}&days=${days}&budget=${spend}${strike === null ? "" : `&strike=${strike}`}`;
  const quote = usePoll<Quote>(valid && (!pro || strike !== null) ? `quote?${query}&buyer=${account.address ?? "0x0000000000000000000000000000000000000001"}` : null, 6);
  // Never show the terms of one bet next to the choices of another.
  const q = valid && !quote.stale && !quote.error ? quote.data : null;
  const option: Payoff | null = q && {
    up, strike: Number(q.quote.strike) / 1e8, size: Number(q.quote.size) / 1e18, cost: Number(q.quote.premium) / 1e6,
    max: Number(q.quote.maxPayout) / 1e6, breakEven: q.breakEven, capPrice: q.capPrice,
  };
  const levels = useMemo(
    () => (option ? [{ price: option.breakEven, label: pro ? "Breakeven" : "Profit from" }, ...(pro ? [{ price: option.strike, label: "Strike" }] : []), { price: option.capPrice, label: "Top payout" }] : []),
    [option?.breakEven, option?.capPrice, option?.strike, pro],
  );
  const open = mine?.filter((o) => !o.closed) ?? null;

  return (
    <main class={`trade${pro ? " pro" : ""}`}>
      <MarketList markets={state.markets} current={market.symbol} />
      <div class="centre">
        <section class="market-head">
          <h1>{market.name} <small>{market.symbol}</small></h1>
          <p class="big">{price(market.spot)}</p>
          <p class="source"><i />Live from <Nado>Nado</Nado></p>
          <dl>
            <div><dt>24 hours</dt><dd>{percent(market.change)}</dd></div>
            <div><dt>High</dt><dd>{price(market.high, market.spot)}</dd></div>
            <div><dt>Low</dt><dd>{price(market.low, market.spot)}</dd></div>
            {pro ? <div><dt>Volatility</dt><dd>{(market.vol * 100).toFixed(1)}%</dd></div> : <div><dt>Usual daily move</dt><dd>±{(market.vol / Math.sqrt(365) * 100).toFixed(1)}%</dd></div>}
          </dl>
        </section>
        <PriceChart key={String(pro)} market={market} levels={levels} first={pro ? "candles" : "ink"} />
        {pro && <Chain {...{ market, days, setDays, up }} now={state.now} picked={strike === null ? null : { up, strike }} pick={(p: Pick) => { setUp(p.up); setStrike(p.strike); }} />}
        {pro && <NadoStrip market={market} status={<Protection market={market} />} />}
        <section class="activity paper">
          <div class="tabs" role="group" aria-label="Show">
            <button type="button" aria-pressed={tab === "mine"} onClick={() => setTab("mine")}>Your open options{open?.length ? ` (${open.length})` : ""}</button>
            <button type="button" aria-pressed={tab === "all"} onClick={() => setTab("all")}>Everyone's options</button>
          </div>
          {tab === "all" ? (
            <OptionTable options={trades.data} now={state.now} everyone empty="Nothing sold yet. Buy the first one." />
          ) : account.address ? (
            pro && open?.length ? <Positions options={open} now={state.now} /> : <OptionTable options={open} now={state.now} empty="You have no open options. Buy one and it will show up here." />
          ) : (
            <p class="empty">Connect a wallet to see your options.</p>
          )}
        </section>
      </div>
      <Ticket {...{ pro, state, market, account, connect, up, setUp: (v: boolean) => { setUp(v); setStrike(null); }, days, setDays, budget, setBudget, valid, query, q, option, bought }} error={quote.error} />
    </main>
  );
}

/** Says "protected" only when the position held is close to the one wanted. */
function Protection({ market: m }: { market: Market }) {
  if (!m.sold && !m.position) return <>Nothing sold</>;
  if (m.hedgeError) return <span class="down">⚠ {m.hedgeError}</span>;
  if (m.sold && !m.position) return <span class="down">Not protected yet</span>;
  return <>{Math.abs(m.target - m.position) <= 0.25 * Math.abs(m.target) ? "✓ Protected" : "Partly protected"}</>;
}

interface TicketProps {
  pro: boolean;
  state: State; market: Market; account: Account; connect: () => void; bought: () => void;
  up: boolean; setUp: (v: boolean) => void; days: number; setDays: (v: number) => void; budget: string; setBudget: (v: string) => void;
  valid: boolean; query: string; q: Quote | null; option: Payoff | null; error: string | null;
}

function Ticket(t: TicketProps) {
  const { state, market, account, option, q } = t;
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  useEffect(() => setNote(null), [market.symbol]);
  const spend = Number(t.budget);
  const needsMoney = account.balance !== null && account.balance < spend;
  const noGas = account.gas === 0n;
  const refused = t.valid ? t.error : null;
  const usual = q ? market.vol * Math.sqrt(Math.max(0, Number(q.quote.expiry) - state.now) / 31_536_000) : 0;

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
    if (needsMoney) return void act(account.mint, "You now have $1,000 more of test money.");
    void act(async () => {
      const id = await account.buy(t.query, spend, { up: t.up, breakEven: option!.breakEven }, (text) => setNote({ text }));
      t.bought();
      location.hash = `#/bet/${id}`;
    }, "Bought. It pays out by itself when it ends.");
  };
  const label = !account.address ? "Connect wallet" : needsMoney ? "Get $1,000 of test money" : `Buy ${t.up ? "call" : "put"} for ${usd(t.valid ? spend : 0, spend % 1 ? 2 : 0)}`;

  return (
    <form class="ticket black" onSubmit={submit}>
      <div class="sides" role="radiogroup" aria-label="Direction">
        {[true, false].map((v) => (
          <label key={String(v)} class={v ? "up" : "down"}>
            <input type="radio" name="side" value={v ? "up" : "down"} checked={t.up === v} onChange={() => t.setUp(v)} />
            <span>{t.pro ? (v ? "Call" : "Put") : v ? "Up" : "Down"}{!t.pro && <small>{v ? "Call option" : "Put option"}</small>}</span>
          </label>
        ))}
      </div>
      {!t.pro && <fieldset>
        <legend>Ends in</legend>
        <div class="choices">
          {state.days.map((d) => (
            <label key={d}><input type="radio" name="days" value={d} checked={t.days === d} onChange={() => t.setDays(d)} /><span>{d === 1 ? "1 day" : `${d} days`}</span></label>
          ))}
        </div>
      </fieldset>}
      <fieldset>
        <legend><label for="budget">{t.pro ? "Premium to pay" : "You spend"}</label></legend>
        <div class="money"><span>$</span><input id="budget" type="number" inputMode="decimal" min={state.minBudget} max={state.maxBudget} step="any" required value={t.budget} onInput={(e) => t.setBudget(e.currentTarget.value)} /></div>
        <div class="choices small">
          {[10, 25, 50, 100, 200].filter((v) => v >= state.minBudget && v <= state.maxBudget).map((v) => (
            <button key={v} type="button" aria-pressed={spend === v} onClick={() => t.setBudget(String(v))}>${v}</button>
          ))}
        </div>
      </fieldset>
      {option && q ? (
        <>
          {t.pro && <h2 class="contract">{contractName(market.symbol, Number(q.quote.expiry), option.strike, option.up)}</h2>}
          <PayoffChart option={option} spot={q.spot} symbol={market.symbol} usual={usual} />
          {t.pro ? <Terms q={q} option={option} market={market} /> : <dl class="summary">
            <div><dt>Chance of a profit</dt><dd>about {Math.round(q.chance * 100)}%</dd></div>
            <div><dt>You profit {t.up ? "above" : "below"}</dt><dd>{price(option.breakEven, option.strike)}</dd></div>
            <div><dt>Most you can get back</dt><dd>{usd(option.max)}</dd></div>
            <div><dt>Most you can lose</dt><dd>{usd(option.cost)}</dd></div>
            <div><dt>Our fee, included</dt><dd>{usd(option.cost * (1 - 1 / (1 + q.markup)))}</dd></div>
            <div><dt>Ends</dt><dd>{date(Number(q.quote.expiry))}</dd></div>
          </dl>}
        </>
      ) : (
        <p class="placeholder">{!t.valid ? `Enter an amount between $${state.minBudget} and $${state.maxBudget}.` : refused ?? (t.pro ? "Pick a strike from the chain." : "Getting a price.")}</p>
      )}
      {account.address && noGas && <p class="hint">You need a little test ETH for network fees. <a href={FAUCET} target="_blank" rel="noopener">Get some free</a>.</p>}
      <button class="buy" type="submit" disabled={busy || state.paused || (!!account.address && !needsMoney && (!option || !!refused))}>{label}</button>
      <p class={`note${note?.bad ? " bad" : ""}`} role="status">{note?.text}</p>
      <p class="hint">We hedge what we sell on <Nado>Nado</Nado>. Your payout is held by the contract on Ink.</p>
    </form>
  );
}

function OptionTable({ options, now, everyone, finished, empty }: { options: Option[] | null; now: number; everyone?: boolean; finished?: boolean; empty: string }) {
  if (!options) return <p class="empty">Loading.</p>;
  if (options.length === 0) return <p class="empty">{empty}</p>;
  const columns = everyone
    ? ["Market", "Direction", "Bought", "Started at", "Spent", "Result"]
    : finished ? ["Market", "Direction", "Started at", "Ended at", "Spent", "Got back", "Result"]
      : ["Market", "Direction", "Started at", "Profit from", "Spent", "Worth now", "Top payout", "Ends in", ""];
  const cells = (o: Option): ComponentChildren[] => {
    const result = o.closed ? <span class={o.payout! >= o.cost ? "up" : "down"}>{signed(o.payout! - o.cost)}</span> : null;
    const ended = o.cashedOut ? "Cashed out" : o.settlementPrice === null ? "Refunded" : price(o.settlementPrice, o.strike);
    const left = o.expiry > now ? span(o.expiry - now) : "Paying out";
    const head = [<b>{o.market}</b>, <Side up={o.up} />];
    if (everyone) return [...head, o.openedAt ? `${span(now - o.openedAt)} ago` : "–", price(o.strike), usd(o.cost), result ?? `Ends in ${left}`];
    if (finished) return [...head, price(o.strike), ended, usd(o.cost), usd(o.payout!), result];
    return [...head, price(o.strike), price(o.breakEven, o.strike), usd(o.cost), <span class={o.value! >= o.cost ? "up" : "down"}>{usd(o.value!)}</span>, usd(o.max), left,
      <a class="quiet watch" href={`#/bet/${o.id}`}>{o.cashOut === null ? "Watch live" : `Cash out`}</a>];
  };
  return (
    <div class="table">
      <table>
        <thead><tr>{columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>{options.map((o) => <tr key={o.id}>{cells(o).map((c, i) => <td key={i} data-label={columns[i]}>{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

function Portfolio({ pro, account, options, state, connect }: { pro: boolean; account: Account; options: Option[] | null; state: State; connect: () => void }) {
  if (!account.address) {
    return (
      <Page title="Portfolio">
        <div class="blank"><p>Connect a wallet to see what you own and how your options did.</p><button class="solid" type="button" onClick={connect}>Connect wallet</button></div>
      </Page>
    );
  }
  const open = options?.filter((o) => !o.closed) ?? [];
  const done = options?.filter((o) => o.closed) ?? [];
  const sum = (list: Option[], f: (o: Option) => number) => list.reduce((a, o) => a + f(o), 0);
  const worth = sum(open, (o) => o.value!);
  const result = sum(done, (o) => o.payout! - o.cost);
  return (
    <Page title="Portfolio">
      <div class="tiles">
        <Tile label="Test dollars" value={account.balance === null ? "–" : usd(account.balance)} />
        <Tile label="Open options are worth" value={usd(worth)} note={open.length ? `You spent ${usd(sum(open, (o) => o.cost))}` : "None open"} />
        <Tile label="Finished options" value={done.length ? <span class={result >= 0 ? "up" : "down"}>{signed(result)}</span> : "–"} note={done.length ? `${done.filter((o) => o.payout! > o.cost).length} of ${done.length} made a profit` : "None finished yet"} />
      </div>
      <h2>Open</h2>
      {pro && open.length ? <Positions options={open} now={state.now} /> : <OptionTable options={options && open} now={state.now} empty="Nothing open right now." />}
      <p class="fine">"Worth now" is an estimate. Cashing out early pays 3% less than that, to cover the cost of closing it.</p>
      <h2>Finished</h2>
      <OptionTable options={options && done} now={state.now} finished empty="Options appear here once they end." />
    </Page>
  );
}

function Reserve({ state }: { state: State }) {
  const total = state.freeReserve + state.locked;
  const used = total ? state.locked / total : 0;
  return (
    <Page title="Reserve" lead="This is the money that pays winners. When someone bets, their top payout is set aside here and nobody can withdraw it until the bet ends.">
      <div class="tiles">
        <Tile label="Total in the contract" value={usd(total, 0)} />
        <Tile label="Set aside for open options" value={usd(state.locked, 0)} note={`${(used * 100).toFixed(1)}% of the total`} />
        <Tile label="Options sold" value={state.totals.sold.toLocaleString("en-US")} note={`${state.totals.open} open`} />
        <Tile label="Paid to buyers" value={usd(state.totals.paidOut)} note={`They spent ${usd(state.totals.spent)}`} />
      </div>
      <div class="meter" role="img" aria-label={`${(used * 100).toFixed(1)}% of the reserve is set aside`}><i style={{ width: `${used * 100}%` }} /></div>
      <h2>Protection on Nado</h2>
      <p class="fine">For each market, the app aims to hold a position on the Nado exchange that gains when buyers win. Small gaps are normal: it only trades when the gap is worth the fee. If Nado refuses a trade, buyers are still paid from the money set aside.</p>
      <div class="table">
        <table>
          <thead><tr>{["Market", "Options cover", "Position wanted", "Position held", "Status"].map((c) => <th key={c}>{c}</th>)}</tr></thead>
          <tbody>
            {state.markets.map((m) => (
              <tr key={m.symbol}>
                <td data-label="Market"><b>{m.symbol}</b></td>
                <td data-label="Options cover">{m.sold ? usd(m.sold, 0) : "–"}</td>
                <td data-label="Position wanted">{m.sold ? amount(m.target) : "–"}</td>
                <td data-label="Position held">{m.position ? amount(m.position) : "–"}</td>
                <td data-label="Status"><Protection market={m} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p class="fine">Contract: <a href={EXPLORER + state.desk} target="_blank" rel="noopener">{short(state.desk)}</a></p>
    </Page>
  );
}

function HowItWorks({ state }: { state: State }) {
  const test = state.markets.filter((m) => m.testFeed).map((m) => m.symbol);
  return (
    <Page title="How it works" class="prose">
      <ol>
        <li><h2>You pick a direction</h2><p>Choose a market, say whether its price will go up or down, and pick when it ends: in {state.days.slice(0, -1).join(", ")} or {state.days.at(-1)} days. Stocks and gold always end while New York is trading, so those can run a few days longer over a weekend.</p></li>
        <li><h2>You choose what to spend</h2><p>That amount is the most you can lose. You see the price you need and what you could get back before you buy.</p></li>
        <li><h2>Your payout is set aside</h2><p>The contract puts your top payout, up to five times what you spent, to one side. The app also tries to take a matching position on the Nado exchange, which earns money when you win and covers the cost of paying you.</p></li>
        <li><h2>It ends and pays you</h2><p>At the end, the contract reads the last published price and sends any winnings to your wallet. You do not have to claim anything.</p></li>
      </ol>
      <h2>Good to know</h2>
      <dl>
        <dt>Is this a real options app?</dt><dd>Yes. "Up" is a call option and "Down" is a put option. The payout is capped, which traders call a spread, and each one settles once, in dollars, when it ends. Pro shows the strikes, the prices to buy and sell back, and the Greeks.</dd>
        <dt>What does Nado do?</dt><dd>Nado is an exchange on Ink. Our live prices, charts and volatility come from its data, and we trade there to cover what we sell. While this app is on a test network, those trades go to Nado's test exchange.</dd>
        <dt>Can I lose more than I spend?</dt><dd>No.</dd>
        <dt>If I pick the right direction, do I always make money?</dt><dd>No. The price has to end past your "profit from" price. A smaller move your way gives back only part of what you spent.</dd>
        <dt>Can I cash out early?</dt><dd>Yes, until {state.cashOutStop / 60} minutes before the end. You get what it is worth at that moment, less 3%.</dd>
        <dt>What are challenges?</dt><dd>Bets between two people. You both put in the same amount, and whoever is right about the direction takes it all. The app's own money is not involved. The clock starts at the first price published at least 30 seconds after someone joins. If the price ends exactly where it started, or no price is published, you both get your money back.</dd>
        <dt>What does it cost?</dt><dd>The price includes a markup of 15% to 35%, which pays for running the protection. It is higher for stocks because they jump more. You see the exact amount before you buy. Challenges cost {state.challenges.feeBps ? `${state.challenges.feeBps / 100}% of the winnings` : "nothing but the network fee"}.</dd>
        <dt>Why can I not always bet on a stock?</dt><dd>Stocks can jump a lot on the night a company reports its results. Bets that would run through those weeks are paused.</dd>
        <dt>Where do final prices come from?</dt><dd>For bets against the app: Chainlink, for {state.markets.filter((m) => !m.testFeed).map((m) => m.symbol).join(", ")}. {test.length > 0 && `On this test network, ${test.join(", ")} use prices this app copies from Nado.`} On this test network, every challenge uses prices this app copies from Nado.</dd>
        <dt>Is this real money?</dt><dd>No. It runs on a test network with fake money, and the contract has not been audited.</dd>
      </dl>
    </Page>
  );
}

render(<App />, document.getElementById("app")!);

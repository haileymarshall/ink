import "@fontsource/shippori-mincho-b1/latin-800.css";
import "@fontsource/zen-kaku-gothic-new/latin-400.css";
import "@fontsource/zen-kaku-gothic-new/latin-700.css";
import "./style.css";
import { render, type ComponentChildren } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { usePoll, type Challenge, type Market, type Option, type Quote, type State } from "./api.ts";
import { BetPage, CashOut, standing } from "./bet.tsx";
import { ChallengePage, Challenges, List } from "./challenges.tsx";
import { BrushChart, PayoffChart, PriceChart, type Payoff } from "./charts.tsx";
import { amount, date, percent, price, short, signed, span, usd } from "./format.ts";
import { Glide } from "./live.tsx";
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

function App() {
  const [page, param] = useRoute();
  const { data: state, error } = usePoll<State>("state", 3);
  const account = useAccount(state);
  const mine = usePoll<Option[]>(account.address ? `options?buyer=${account.address}` : null, 4);
  const [choosing, setChoosing] = useState(false);
  const market = state?.markets.find((m) => m.symbol === param) ?? state?.markets[0];

  useEffect(() => {
    document.title = page === "trade" && market ? `${market.symbol} ${price(market.spot)} · Ink` : "Ink";
  }, [page, market?.symbol, market?.spot]);

  return (
    <>
      <header>
        <a class="brand" href="#/trade"><Seal size={40} class="filled" />Ink</a>
        <nav aria-label="Main">
          {PAGES.map(([id, label]) => <a key={id} href={`#/${id}`} aria-current={page === id ? "page" : undefined}>{label}</a>)}
        </nav>
        <span class="network">Test network, fake money</span>
        {account.address ? (
          <button class="quiet wallet" type="button" onClick={() => setChoosing(true)}>
            {account.balance !== null && <b>{usd(account.balance)}</b>}{short(account.address)}
          </button>
        ) : (
          <button class="solid" type="button" onClick={() => setChoosing(true)}>Connect wallet</button>
        )}
      </header>
      {error && <p class="alert" role="alert">The server is not answering, so prices may be old. Trying again.</p>}
      {!state || !market ? (
        <main class="bet"><p class="empty">{error ? "Waiting for the server." : "Loading markets."}</p></main>
      ) : page === "bet" && param ? (
        <BetPage key={param} id={param} state={state} account={account} />
      ) : page === "challenge" && param ? (
        <ChallengePage key={param} id={Number(param)} state={state} account={account} connect={() => setChoosing(true)} />
      ) : page === "challenges" ? (
        <Challenges state={state} account={account} connect={() => setChoosing(true)} />
      ) : page === "portfolio" ? (
        <Portfolio account={account} options={mine.data} state={state} connect={() => setChoosing(true)} />
      ) : page === "reserve" ? (
        <Reserve state={state} />
      ) : page === "how" ? (
        <HowItWorks state={state} />
      ) : (
        <Trade state={state} market={market} account={account} mine={mine.data} bought={mine.refresh} connect={() => setChoosing(true)} />
      )}
      {choosing && <WalletDialog account={account} close={() => setChoosing(false)} />}
    </>
  );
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
  const strip = useRef<HTMLElement>(null);
  useEffect(() => {
    const [box, chosen] = [strip.current!, strip.current!.querySelector<HTMLElement>("[aria-current]")];
    if (chosen) box.scrollLeft = chosen.offsetLeft - box.offsetLeft - (box.clientWidth - chosen.offsetWidth) / 2;
  }, [current]);
  return (
    <nav class="markets" aria-label="Markets" ref={strip}>
      {markets.map((m) => (
        <a key={m.symbol} href={`#/trade/${m.symbol}`} aria-current={m.symbol === current ? "true" : undefined}>
          <b>{m.name}</b><small>{price(m.spot)} <Move value={m.change} /></small>
        </a>
      ))}
    </nav>
  );
}

interface TradeProps { state: State; market: Market; account: Account; mine: Option[] | null; bought: () => void; connect: () => void }

function Trade({ state, market, account, mine, bought, connect }: TradeProps) {
  const [up, setUp] = useState(true);
  const [days, setDays] = useState(state.days[1] ?? state.days[0]);
  const [budget, setBudget] = useState("25");
  const [tab, setTab] = useState<"mine" | "all">("mine");
  const trades = usePoll<Option[]>("trades", 5);
  const spend = Number(budget);
  const valid = spend >= state.minBudget && spend <= state.maxBudget;
  const query = `market=${market.symbol}&side=${up ? "up" : "down"}&days=${days}&budget=${spend}`;
  const quote = usePoll<Quote>(valid ? `quote?${query}&buyer=${account.address ?? "0x0000000000000000000000000000000000000001"}` : null, 6);
  // Hold the last quote for this market and side while a new one loads, so nothing jumps.
  const held = useRef<{ key: string; quote: Quote } | null>(null);
  const key = `${market.symbol}${up}`;
  if (quote.data) held.current = { key, quote: quote.data };
  const q = valid && held.current?.key === key ? held.current.quote : null;
  const option: Payoff | null = q && {
    up, strike: Number(q.quote.strike) / 1e8, size: Number(q.quote.size) / 1e18, cost: Number(q.quote.premium) / 1e6,
    max: Number(q.quote.maxPayout) / 1e6, breakEven: q.breakEven, capPrice: q.capPrice,
  };
  const levels = useMemo(
    () => (option ? [{ price: option.breakEven, label: "Profit from" }, { price: option.capPrice, label: "Top payout" }] : []),
    [option?.breakEven, option?.capPrice],
  );
  const open = mine?.filter((o) => !o.closed) ?? null;
  const bet = open?.find((o) => o.market === market.symbol) ?? open?.[0];

  return (
    <main class="trade">
      <MarketList markets={state.markets} current={market.symbol} />
      <section class="hero">
        <h1>One stroke.<br />Up or down.</h1>
        <div class="now">
          <b>{market.name}</b>
          <strong>{price(market.spot)}</strong>
          <b>{percent(market.change)} today</b>
        </div>
      </section>
      <BrushChart market={market} />
      <div class="panels">
        <Ticket {...{ state, market, account, connect, up, setUp, days, setDays, budget, setBudget, valid, query, q, option, bought }} error={quote.error} />
        <section class="panel white">
          {bet ? <YourBet key={bet.id} option={bet} state={state} account={account} done={bought} /> : (
            <>
              <h2>What you could make</h2>
              {option && q ? <PayoffChart option={option} spot={q.spot} symbol={market.name} /> : <p class="hint">Pick a side to see it.</p>}
              <p class="hint">Slide along the line to try a final price.</p>
              <Seal size={64} class="stamp low" />
            </>
          )}
        </section>
        <OpenChallenges state={state} account={account} />
      </div>
      <div class="paper">
        <PriceChart market={market} levels={levels} />
        <section class="activity">
          <div class="tabs" role="group" aria-label="Show">
            <button type="button" aria-pressed={tab === "mine"} onClick={() => setTab("mine")}>Your open bets{open?.length ? ` (${open.length})` : ""}</button>
            <button type="button" aria-pressed={tab === "all"} onClick={() => setTab("all")}>Everyone's bets</button>
          </div>
          {tab === "all" ? (
            <OptionTable options={trades.data} now={state.now} everyone empty="No bets yet. Make the first one." />
          ) : account.address ? (
            <OptionTable options={open} now={state.now} empty="You have no open bets. Make one and it will show up here." />
          ) : (
            <p class="empty">Connect a wallet to see your bets.</p>
          )}
        </section>
      </div>
    </main>
  );
}

function YourBet({ option: o, state, account, done }: { option: Option; state: State; account: Account; done: () => void }) {
  const market = state.markets.find((m) => m.symbol === o.market)!;
  const ended = o.expiry <= state.now;
  return (
    <>
      <h2 class="plain">Your bet: {market.name} {o.up ? "up" : "down"}, {usd(o.cost, 0)}</h2>
      <b class="big-number"><Glide value={o.value!} format={usd} /></b>
      <p>{standing(o, market.spot, ended)}{!ended && ` Ends in ${span(o.expiry - state.now)}.`}</p>
      <a href={`#/bet/${o.id}`}>Watch it live</a>
      <PayoffChart option={o} spot={market.spot} symbol={market.name} />
      <CashOut option={o} account={account} done={done} />
      <Seal size={64} class="stamp" />
    </>
  );
}

/** Says "protected" only when the position held is close to the one wanted. */
function Protection({ market: m }: { market: Market }) {
  if (!m.sold && !m.position) return <>Nothing sold</>;
  if (m.hedgeError) return <span class="down">⚠ {m.hedgeError}</span>;
  if (m.sold && !m.position) return <span class="down">Not protected yet</span>;
  return <>{Math.abs(m.target - m.position) <= 0.25 * Math.abs(m.target) ? "✓ Protected" : "Partly protected"}</>;
}

function OpenChallenges({ state, account }: { state: State; account: Account }) {
  const { data } = usePoll<Challenge[]>("challenges", 5);
  const me = account.address?.toLowerCase();
  const open = data?.filter((c) => c.status === "open" && c.joinBy > state.now && c.maker.toLowerCase() !== me && (!c.opponent || c.opponent.toLowerCase() === me)) ?? null;
  return (
    <section class="panel wash">
      <h2>Open challenges</h2>
      <List items={open && open.slice(0, 3)} state={state} me={account.address} empty="Nobody is waiting right now." />
      <a class="quiet" href="#/challenges">Challenge someone</a>
    </section>
  );
}

interface TicketProps {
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
      const id = await account.buy(t.query, spend, (text) => setNote({ text }));
      t.bought();
      location.hash = `#/bet/${id}`;
    }, "Bought. It pays out by itself when it ends.");
  };
  const label = !account.address ? "Connect wallet" : needsMoney ? "Get $1,000 of test money" : `Make your mark for ${usd(t.valid ? spend : 0, spend % 1 ? 2 : 0)}`;

  return (
    <form class="ticket panel black" onSubmit={submit}>
      <div class="sides" role="radiogroup" aria-label="Direction">
        {[true, false].map((v) => (
          <label key={String(v)} class={v ? "up" : "down"}>
            <input type="radio" name="side" value={v ? "up" : "down"} checked={t.up === v} onChange={() => t.setUp(v)} />
            <span>{v ? "Up" : "Down"}</span>
          </label>
        ))}
      </div>
      <fieldset>
        <legend>Ends in</legend>
        <div class="choices">
          {state.days.map((d) => (
            <label key={d}><input type="radio" name="days" value={d} checked={t.days === d} onChange={() => t.setDays(d)} /><span>{d === 1 ? "1 day" : `${d} days`}</span></label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend><label for="budget">You spend</label></legend>
        <div class="money"><span>$</span><input id="budget" type="number" inputMode="decimal" min={state.minBudget} max={state.maxBudget} step="any" required value={t.budget} onInput={(e) => t.setBudget(e.currentTarget.value)} /></div>
        <div class="choices small">
          {[10, 25, 50, 100, 200].filter((v) => v >= state.minBudget && v <= state.maxBudget).map((v) => (
            <button key={v} type="button" aria-pressed={spend === v} onClick={() => t.setBudget(String(v))}>${v}</button>
          ))}
        </div>
      </fieldset>
      {option && q ? (
        <>
          <dl class="summary">
            <div><dt>You profit {t.up ? "above" : "below"}</dt><dd>{price(option.breakEven, option.strike)}</dd></div>
            <div><dt>Most you can get back</dt><dd>{usd(option.max)}</dd></div>
            <div><dt>Most you can lose</dt><dd>{usd(option.cost)}</dd></div>
            <div><dt>Ends</dt><dd>{date(Number(q.quote.expiry))}</dd></div>
          </dl>
        </>
      ) : (
        <p class="placeholder">{!t.valid ? `Enter an amount between $${state.minBudget} and $${state.maxBudget}.` : refused ?? "Getting a price."}</p>
      )}
      {account.address && noGas && <p class="hint">You need a little test ETH for network fees. <a href={FAUCET} target="_blank" rel="noopener">Get some free</a>.</p>}
      <button class="buy" type="submit" disabled={busy || (!!account.address && !needsMoney && (!option || !!refused))}>{label}</button>
      <p class={`note${note?.bad ? " bad" : ""}`} role="status">{note?.text}</p>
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
      <a class="quiet watch" href={`#/bet/${o.id}`}>{o.cashOut === null ? "Watch live" : `Watch or cash out`}</a>];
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

function Portfolio({ account, options, state, connect }: { account: Account; options: Option[] | null; state: State; connect: () => void }) {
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
      <OptionTable options={options && open} now={state.now} empty="Nothing open right now." />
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
        <li><h2>You pick a direction</h2><p>Choose a market, say whether its price will go up or down, and pick when it ends: in {state.days.slice(0, -1).join(", ")} or {state.days.at(-1)} days.</p></li>
        <li><h2>You choose what to spend</h2><p>That amount is the most you can lose. You see the price you need and what you could get back before you buy.</p></li>
        <li><h2>Your payout is set aside</h2><p>The contract puts your top payout, five times what you spent, to one side. The app also tries to take a matching position on the Nado exchange, which earns money when you win and covers the cost of paying you.</p></li>
        <li><h2>It ends and pays you</h2><p>At the end, the contract reads the market price and sends any winnings to your wallet. You do not have to claim anything.</p></li>
      </ol>
      <h2>Good to know</h2>
      <dl>
        <dt>Can I lose more than I spend?</dt><dd>No.</dd>
        <dt>If I pick the right direction, do I always make money?</dt><dd>No. The price has to end past your "profit from" price. A smaller move your way gives back only part of what you spent.</dd>
        <dt>Can I cash out early?</dt><dd>Yes, until {state.cashOutStop / 60} minutes before the end. You get what it is worth at that moment, less 3%.</dd>
        <dt>What are challenges?</dt><dd>Bets between two people. You both put in the same amount, and whoever is right about the direction takes it all. The app's own money is not involved. If the price ends exactly where it started, you both get your money back.</dd>
        <dt>What does it cost?</dt><dd>The price includes a markup of 15% to 35%, which pays for running the protection. It is higher for stocks because they jump more.</dd>
        <dt>Where do final prices come from?</dt><dd>Chainlink, for {state.markets.filter((m) => !m.testFeed).map((m) => m.symbol).join(", ")}. {test.length > 0 && `On this test network, ${test.join(", ")} use prices this app copies from Nado.`}</dd>
        <dt>Is this real money?</dt><dd>No. It runs on a test network with fake money, and the contract has not been audited.</dd>
      </dl>
    </Page>
  );
}

render(<App />, document.getElementById("app")!);

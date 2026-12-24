import "@fontsource-variable/geist";
import "@fontsource/shippori-mincho-b1/latin-800.css";
import "./style.css";
import { Component, render, type ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { usePoll, type Option, type State } from "./api.ts";
import { BetPage } from "./bet.tsx";
import { ChallengePage, Challenges } from "./challenges.tsx";
import { price, short, usd } from "./format.ts";
import { Icon, type IconName } from "./icons.tsx";
import { Landing } from "./landing.tsx";
import { network } from "./network.ts";
import { History, HowItWorks, Markets, Portfolio, Reserve } from "./pages.tsx";
import { Trade } from "./trade.tsx";
import { Move, Seal } from "./ui.tsx";
import { explain, useAccount, type Account, type Wallet } from "./wallet.ts";

const PAGES: [IconName, string][] = [["trade", "Trade"], ["challenges", "Challenges"], ["portfolio", "Portfolio"], ["history", "History"], ["markets", "Markets"], ["reserve", "Reserve"], ["how", "How it works"]];
/** Pages that belong to one in the menu. */
const PARENT: Record<string, string> = { bet: "portfolio", challenge: "challenges" };

function useRoute(): [string, string | undefined] {
  const read = () => location.hash.replace(/^#\/?/, "").split("/");
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const changed = () => { setRoute(read()); scrollTo(0, 0); };
    addEventListener("hashchange", changed);
    return () => removeEventListener("hashchange", changed);
  }, []);
  return [route[0], route[1]];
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
        <div><h1>This page broke</h1><p class="lead">Your money and your options are safe: they are held by the contract, not by this page.</p>
          <button class="solid" type="button" onClick={() => location.reload()}>Load it again</button></div>
      </main>
    );
  }
}

function App() {
  const [page, param] = useRoute();
  const { data: state, error } = usePoll<State>("state", 3);
  const account = useAccount(state);
  const mine = usePoll<Option[]>(account.address ? `options?buyer=${account.address}` : null, 4);
  const [choosing, setChoosing] = useState(false);
  const market = state?.markets.find((m) => m.symbol === param) ?? state?.markets[0];
  const connect = () => setChoosing(true);
  const strip = useRef<HTMLElement>(null);

  useEffect(() => {
    document.title = page === "trade" && market ? `${market.symbol} ${price(market.spot)} · Ink Duets` : "Ink Duets";
  }, [page, market?.symbol, market?.spot]);
  useEffect(() => {
    const chosen = strip.current?.querySelector<HTMLElement>("[aria-current]");
    if (chosen) strip.current!.scrollLeft = chosen.offsetLeft - strip.current!.clientWidth / 2;
  }, [market?.symbol, page]);

  if (!page) return <Landing state={state} />;
  const own = { account, options: mine.data, state: state!, connect };
  return (
    <div class="shell">
      <aside>
        <a class="brand" href="#/"><Seal size={26} class="filled" /><span>Ink Duets</span></a>
        <nav aria-label="Main">
          {PAGES.map(([id, label]) => <a key={id} href={`#/${id}`} title={label} aria-current={(PARENT[page] ?? page) === id ? "page" : undefined}><Icon name={id} /><span>{label}</span></a>)}
        </nav>
        <nav class="outside" aria-label="Elsewhere">
          <a href="https://nado.xyz" target="_blank" rel="noopener" title="Nado"><Icon name="out" /><span>Hedged on Nado</span></a>
          {state && <a href={`${network(state).explorer}/address/${state.desk}`} target="_blank" rel="noopener" title="Contract"><Icon name="contract" /><span>Contract</span></a>}
        </nav>
      </aside>
      <div class="content">
        <header>
          <a class="brand small-only" href="#/"><Seal size={26} class="filled" /></a>
          <nav class="strip" aria-label="Markets" ref={strip}>
            {state?.markets.map((m) => <a key={m.symbol} href={`#/trade/${m.symbol}`} aria-current={page === "trade" && m.symbol === market?.symbol ? "true" : undefined}><b>{m.symbol}</b><Move value={m.change} digits={1} /></a>)}
          </nav>
          {state && <span class="network">{network(state).label}</span>}
          {account.address ? (
            <button class="quiet wallet" type="button" onClick={connect}>{account.balance !== null && <b>{usd(account.balance)}</b>}<span>{short(account.address)}</span></button>
          ) : <button class="solid" type="button" onClick={connect}>Connect<i> wallet</i></button>}
        </header>
        {error && <p class="alert" role="alert">The server is not answering, so prices may be old. Trying again.</p>}
        {state?.paused && <p class="alert" role="status">New trades and closing early are paused right now. Everything already running still ends and pays out as normal.</p>}
        {account.kept > 0 && <KeptMoney account={account} />}
        <Safe key={`${page}/${param ?? ""}`}>
          {!state || !market ? <main class="page"><p class="empty">{error ? "Waiting for the server." : "Loading markets."}</p></main>
            : page === "bet" && param ? <BetPage key={param} id={param} state={state} account={account} />
            : page === "challenge" && param ? <ChallengePage key={param} id={Number(param)} state={state} account={account} connect={connect} />
            : page === "challenges" ? <Challenges state={state} account={account} connect={connect} />
            : page === "portfolio" ? <Portfolio {...own} />
            : page === "history" ? <History {...own} />
            : page === "markets" ? <Markets state={state} />
            : page === "reserve" ? <Reserve state={state} />
            : page === "how" ? <HowItWorks state={state} />
            : <Trade state={state} market={market} account={account} mine={mine.data} bought={mine.refresh} connect={connect} />}
        </Safe>
      </div>
      {choosing && state && <WalletDialog state={state} account={account} close={() => setChoosing(false)} />}
    </div>
  );
}

/** A payout the dollar token would not deliver waits in the contract until its owner collects it. */
function KeptMoney({ account }: { account: Account }) {
  const [note, setNote] = useState("");
  const collect = () => account.collect().then(() => setNote(""), (e) => setNote(explain(e)));
  return <p class="alert" role="status">{usd(account.kept)} of yours could not be delivered and is waiting. <button class="text" type="button" onClick={() => void collect()}>Collect it</button> {note}</p>;
}

function WalletDialog({ state, account, close }: { state: State; account: Account; close: () => void }) {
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
            <p>{account.address}</p>
            <p>{account.balance === null ? "Reading balance." : `${usd(account.balance)} in ${network(state).dollars}`}</p>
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
        <button class="text" type="button" onClick={close}>Cancel</button>
      </div>
    </dialog>
  );
}

render(<App />, document.getElementById("app")!);

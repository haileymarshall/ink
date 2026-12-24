import { useState } from "preact/hooks";
import { usePoll, type Option, type State } from "./api.ts";
import { short, signed, usd } from "./format.ts";
import { network } from "./network.ts";
import { Everyone, Finished, GreekTable, Hedges, MarketTable, Positions } from "./tables.tsx";
import { Page, Panel, Tabs, Tile } from "./ui.tsx";
import type { Account } from "./wallet.ts";

interface Mine { account: Account; options: Option[] | null; state: State; connect: () => void }

const NoWallet = ({ connect, children }: { connect: () => void; children: string }) => (
  <Panel class="blank"><p>{children}</p><button class="solid" type="button" onClick={connect}>Connect wallet</button></Panel>
);

export function Portfolio({ account, options, state, connect }: Mine) {
  if (!account.address) return <Page title="Portfolio"><NoWallet connect={connect}>Connect a wallet to see what you own.</NoWallet></Page>;
  const open = options?.filter((o) => !o.closed) ?? [];
  const done = options?.filter((o) => o.closed) ?? [];
  const sum = (list: Option[], f: (o: Option) => number) => list.reduce((a, o) => a + f(o), 0);
  const [worth, paid, result] = [sum(open, (o) => o.value!), sum(open, (o) => o.cost), sum(done, (o) => o.payout! - o.cost)];
  const tone = (n: number) => <span class={n >= 0 ? "up" : "down"}>{signed(n)}</span>;
  return (
    <Page title="Portfolio">
      <div class="tiles">
        <Tile label={network(state).dollars} value={account.balance === null ? "–" : usd(account.balance)} />
        <Tile label="Open options are worth" value={usd(worth)} note={open.length ? `You paid ${usd(paid)}` : "None open"} />
        <Tile label="Open profit" value={open.length ? tone(worth - paid) : "–"} />
        <Tile label="Finished profit" value={done.length ? tone(result) : "–"} note={done.length ? `${done.filter((o) => o.payout! > o.cost).length} of ${done.length} made money` : "None finished yet"} />
      </div>
      <Panel><h2>Positions</h2><Positions options={options && open} now={state.now} /></Panel>
      <Panel><h2>Greeks</h2><GreekTable options={options && open} /></Panel>
      <p class="fine">Value is an estimate. Closing early pays 3% less than that.</p>
    </Page>
  );
}

export function History({ account, options, state, connect }: Mine) {
  const [chosen, setWho] = useState<"me" | "all" | null>(null);
  const who = chosen ?? (account.address ? "me" : "all");
  const trades = usePoll<Option[]>("trades", 5);
  return (
    <Page title="History">
      <Tabs label="Whose" class="switch" value={who} set={setWho} items={[["me", "Yours"], ["all", "Everyone's"]]} />
      {who === "all" ? <Panel><Everyone options={trades.data} now={state.now} /></Panel>
        : account.address ? <Panel><Finished options={options?.filter((o) => o.closed) ?? null} /></Panel>
        : <NoWallet connect={connect}>Connect a wallet to see how your options did.</NoWallet>}
    </Page>
  );
}

export function Markets({ state }: { state: State }) {
  return (
    <Page title="Markets">
      {[...new Set(state.markets.map((m) => m.group))].map((g) => <Panel key={g}><h2>{g}</h2><MarketTable markets={state.markets.filter((m) => m.group === g)} /></Panel>)}
    </Page>
  );
}

export function Reserve({ state }: { state: State }) {
  const total = state.freeReserve + state.locked;
  const used = total ? state.locked / total : 0;
  return (
    <Page title="Reserve" lead="The money that pays winners. When someone buys, their top payout is locked here and nobody can withdraw it until the option ends.">
      <div class="tiles">
        <Tile label="In the contract" value={usd(total, 0)} />
        <Tile label="Locked for open options" value={usd(state.locked, 0)} note={`${(used * 100).toFixed(1)}% of the total`} />
        <Tile label="Options sold" value={state.totals.sold.toLocaleString("en-US")} note={`${state.totals.open} open`} />
        <Tile label="Paid to buyers" value={usd(state.totals.paidOut)} note={`They paid ${usd(state.totals.spent)}`} />
      </div>
      <div class="meter" role="img" aria-label={`${(used * 100).toFixed(1)}% of the reserve is locked`}><i style={{ width: `${used * 100}%` }} /></div>
      <Panel><h2>Hedge on Nado</h2><Hedges markets={state.markets} /></Panel>
      <p class="fine">For each market, the app aims to hold a position on Nado that gains when buyers win. It only trades when the gap is worth the fee. If Nado refuses a trade, buyers are still paid from the money locked here.</p>
      <p class="fine">Contract: <a href={`${network(state).explorer}/address/${state.desk}`} target="_blank" rel="noopener">{short(state.desk)}</a></p>
    </Page>
  );
}

export function HowItWorks({ state }: { state: State }) {
  const net = network(state);
  const test = state.markets.filter((m) => m.testFeed).map((m) => m.symbol);
  const linked = state.markets.filter((m) => !m.testFeed).map((m) => m.symbol).join(", ");
  return (
    <Page title="How it works" class="prose">
      <Panel>
        <dl>
          <dt>What am I buying?</dt><dd>A call pays when the price ends above your strike. A put pays when it ends below. The payout is capped at five times what you paid, which traders call a spread. Each option settles once, in dollars, when it expires.</dd>
          <dt>Can I lose more than I pay?</dt><dd>No. What you pay is the most you can lose.</dd>
          <dt>If I pick the right direction, do I always make money?</dt><dd>No. The price has to end past your breakeven. A smaller move your way gives back only part of what you paid.</dd>
          <dt>How do I get paid?</dt><dd>When you buy, the contract locks your top payout. At expiry it reads the last published price and sends any winnings to your wallet. You do not have to claim.</dd>
          <dt>Can I close early?</dt><dd>Yes, until {state.cashOutStop / 60} minutes before the end. You get the bid: what it is worth at that moment, less 3%.</dd>
          <dt>What does Nado do?</dt><dd>Nado is an exchange on Ink. Our live prices, charts and volatility come from its data, and we trade there to cover what we sell.{!net.real && " While this app is on a test network, those trades go to Nado's test exchange."}</dd>
          <dt>What does it cost?</dt><dd>The ask includes a fee of 15% to 35% over the model price. It is higher for stocks because they jump more. You see the exact amount before you buy.</dd>
          <dt>What do delta, gamma, vega and theta mean?</dt><dd>Delta is what you gain when the market rises by a dollar. Gamma is how fast delta changes. Vega is what you gain when volatility rises by a point. Theta is what a day of waiting costs.</dd>
          <dt>What are challenges?</dt><dd>Bets between two people. You both put in the same amount, and whoever is right about the direction takes it all{state.challenges.feeBps ? `, less ${state.challenges.feeBps / 100}% of the pot` : ""}. The clock starts at the first price published at least 30 seconds after someone joins. If the price ends where it started, or no price is published, you both get your money back.</dd>
          <dt>Why can I not always trade a stock?</dt><dd>Stock options always end while New York is trading. They are also paused around the nights when a company reports its results.</dd>
          <dt>Where do final prices come from?</dt><dd>Chainlink, for {linked}. {test.length > 0 && `On this test network, ${test.join(", ")} and all challenges use prices this app copies from Nado.`}</dd>
          <dt>Is this real money?</dt><dd>{net.real ? "Yes. " : "No. It runs on a test network with fake money. "}The contracts were checked three times by IMD's audit service. No check can promise that there are no mistakes left.</dd>
        </dl>
      </Panel>
    </Page>
  );
}

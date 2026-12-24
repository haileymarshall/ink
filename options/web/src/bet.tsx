import { useEffect, useState } from "preact/hooks";
import { usePoll, type Option, type State } from "./api.ts";
import { WinCard } from "./card.tsx";
import { contractName, dollars, small } from "./tables.tsx";
import { clock, price, signed, usd } from "./format.ts";
import { Glide, LiveChart, useNow } from "./live.tsx";
import { explain, type Account } from "./wallet.ts";

/** The button that closes an option at once for what it is worth. */
function CashOut({ option: o, account, done }: { option: Option; account: Account; done: () => void }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const mine = account.address?.toLowerCase() === o.buyer.toLowerCase();
  const click = async () => {
    setBusy(true);
    setNote({ text: "Confirm in your wallet" });
    try {
      const paid = await account.cashOut(o.id, o.cashOut!, (text) => setNote({ text }));
      setNote({ text: `Done. ${usd(paid)} is in your wallet.` });
      done();
    } catch (e) {
      setNote({ text: explain(e), bad: true });
    }
    setBusy(false);
  };
  if (o.cashOut === null || !mine) {
    return <p class="hint">{mine ? "This one runs to the end and pays out by itself." : "Only the person who bought this can cash it out."}</p>;
  }
  return (
    <div class="cash-out">
      <button class="take" type="button" disabled={busy} onClick={() => void click()}>Take <Glide value={o.cashOut} format={usd} /> now</button>
      <p class={`note${note?.bad ? " bad" : ""}`} role="status">{note?.text}</p>
    </div>
  );
}

/** How an open option is doing, in words. */
function standing(o: Option, spot: number, ended: boolean): string {
  if (ended) return "Time is up. Getting the final price.";
  const ahead = (spot - o.breakEven) * (o.up ? 1 : -1);
  const gap = price(Math.abs(ahead), o.strike);
  return ahead > 0 ? `Past your breakeven by ${gap}.` : `${gap} to go to your breakeven.`;
}

/** True once something has been missing for long enough that it is not just new. */
export function useMissing(missing: boolean): boolean {
  const [gone, setGone] = useState(false);
  useEffect(() => {
    setGone(false);
    if (!missing) return;
    const timer = setTimeout(() => setGone(true), 20_000);
    return () => clearTimeout(timer);
  }, [missing]);
  return gone;
}

export const Gone = ({ what, back }: { what: string; back: string }) => (
  <main class="bet over"><div><h1>Not found</h1><p class="lead">There is no {what} with this link. Check that you copied all of it.</p><a class="solid" href={back}>Go back</a></div></main>
);

/** One option, live: where the price is, what it is worth, and a button to take the money. */
export function BetPage({ id, state, account }: { id: string; state: State; account: Account }) {
  const { data, refresh } = usePoll<{ option: Option | null }>(`option?id=${encodeURIComponent(id)}`, 3);
  const now = useNow(state);
  const o = data?.option;
  const gone = useMissing(!!data && !o);
  if (gone) return <Gone what="bet" back="#/trade" />;
  if (!o) return <main class="bet"><p class="empty">{data ? "Looking for this option. A new one can take a few seconds to show up." : "Loading."}</p></main>;

  const market = state.markets.find((m) => m.symbol === o.market);
  if (!market) return <main class="bet"><p class="empty">Waiting for a price for {o.market}.</p></main>;
  const title = <h1>{contractName(o.market, o.expiry, o.strike, o.up)}</h1>;

  if (o.closed) {
    const profit = o.payout! - o.cost;
    const how = o.cashedOut ? "Cashed out early" : o.settlementPrice === null ? "Refunded" : `Ended at ${price(o.settlementPrice, o.strike)}`;
    return (
      <main class="bet over">
        <div>
          {title}
          <p class="lead">{how}. You spent {usd(o.cost)} and got back {usd(o.payout!)}.</p>
          {profit <= 0 && <><p class="big-number">{signed(profit)}</p><a class="solid" href={`#/trade/${o.market}`}>Try {market.name} again</a></>}
        </div>
        {profit > 0 && (
          <WinCard win={{
            profit: signed(profit), bet: `${market.name} ${o.up ? "up" : "down"}`, result: `${usd(o.cost)} became ${usd(o.payout!)}`, link: location.href,
          }} />
        )}
      </main>
    );
  }

  const ended = o.expiry <= now;
  return (
    <main class="bet">
      <div class="bet-head">
        <div>{title}<p class="lead">{standing(o, market.spot, ended)}</p></div>
        <div class="count"><span>{ended ? "Paying out" : "Ends in"}</span><b>{ended ? "…" : clock(o.expiry - now)}</b></div>
      </div>
      <LiveChart
        market={market} since={o.openedAt ?? now - 3600} end={o.expiry} now={Math.min(now, o.expiry)} up={o.up} target={o.breakEven}
        lines={[{ price: o.strike, label: "Strike" }, { price: o.breakEven, label: "Breakeven", tone: "win" }, { price: o.capPrice, label: "Top payout", tone: "win" }]}
      />
      <div class="bet-foot panel">
        <div><span>Worth now</span><b class="big-number"><Glide value={o.value!} format={usd} /></b></div>
        <dl>
          <div><dt>Paid</dt><dd>{usd(o.cost)}</dd></div>
          <div><dt>Max payout</dt><dd>{usd(o.max)}</dd></div>
          {o.greeks && <>
            <div><dt>Delta</dt><dd>{small(o.greeks.delta * o.size)}</dd></div>
            <div><dt>Gamma</dt><dd>{small(o.greeks.gamma * o.size)}</dd></div>
            <div><dt>Vega</dt><dd>{dollars(o.greeks.vega * o.size)}</dd></div>
            <div><dt>Theta</dt><dd>{dollars(o.greeks.theta * o.size)}</dd></div>
          </>}
        </dl>
        <CashOut option={o} account={account} done={refresh} />
      </div>
    </main>
  );
}

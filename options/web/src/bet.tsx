import { useState } from "preact/hooks";
import { usePoll, type Option, type State } from "./api.ts";
import { WinCard } from "./card.tsx";
import { clock, price, signed, usd } from "./format.ts";
import { Glide, LiveChart, useNow } from "./live.tsx";
import { explain, type Account } from "./wallet.ts";

/** One option, live: where the price is, what it is worth, and a button to take the money. */
export function BetPage({ id, state, account }: { id: string; state: State; account: Account }) {
  const { data, refresh } = usePoll<{ option: Option | null }>(`option?id=${encodeURIComponent(id)}`, 3);
  const now = useNow(state);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const o = data?.option;
  if (!o) return <main class="page"><p class="empty">{data ? "Looking for this option. A new one can take a few seconds to show up." : "Loading."}</p></main>;

  const market = state.markets.find((m) => m.symbol === o.market)!;
  const mine = account.address?.toLowerCase() === o.buyer.toLowerCase();
  const title = <h1>{market.name} {o.up ? "up" : "down"}</h1>;

  if (o.closed) {
    const profit = o.payout! - o.cost;
    const how = o.cashedOut ? "Cashed out early" : o.settlementPrice === null ? "Refunded" : `Ended at ${price(o.settlementPrice, o.strike)}`;
    return (
      <main class="page bet">
        {title}
        <p class="lead">{how}. You spent {usd(o.cost)} and got back {usd(o.payout!)}.</p>
        {profit > 0 ? (
          <WinCard win={{
            profit: signed(profit), headline: o.cashedOut ? "Got out at the right time." : "Called it.",
            bet: `${market.name} ${o.up ? "up" : "down"}`, result: `${usd(o.cost)} became ${usd(o.payout!)}`, link: location.href,
          }} />
        ) : (
          <><p class="big-number down">{signed(profit)}</p><a class="solid button" href={`#/trade/${o.market}`}>Try {market.name} again</a></>
        )}
      </main>
    );
  }

  const ended = o.expiry <= now;
  const ahead = (market.spot - o.breakEven) * (o.up ? 1 : -1);
  const gap = price(Math.abs(ahead), o.strike);
  const cashOut = async () => {
    setBusy(true);
    setNote({ text: "Confirm in your wallet" });
    try {
      await account.cashOut(o.id, o.cashOut!);
      setNote({ text: "Done. The money is in your wallet." });
      refresh();
    } catch (e) {
      setNote({ text: explain(e), bad: true });
    }
    setBusy(false);
  };
  return (
    <main class="page bet">
      <div class="bet-head">
        <div>
          {title}
          <p class="lead">{ended ? "Time is up. Getting the final price." : ahead > 0 ? `You are winning, ${gap} past your line.` : `${gap} to go before you profit.`}</p>
        </div>
        <div class="count"><span>{ended ? "Paying out" : "Ends in"}</span><b>{ended ? "…" : clock(o.expiry - now)}</b></div>
      </div>
      <LiveChart
        market={market} since={o.openedAt ?? now - 3600} end={o.expiry} now={Math.min(now, o.expiry)} up={o.up} target={o.breakEven}
        lines={[{ price: o.strike, label: "Started" }, { price: o.breakEven, label: "Profit from", tone: "win" }, { price: o.capPrice, label: "Top payout", tone: "win" }]}
      />
      <div class="bet-foot">
        <div><span>Worth now</span><b class={`big-number ${o.value! >= o.cost ? "up" : "down"}`}><Glide value={o.value!} format={usd} /></b></div>
        <dl>
          <div><dt>You spent</dt><dd>{usd(o.cost)}</dd></div>
          <div><dt>Most you can get</dt><dd>{usd(o.max)}</dd></div>
        </dl>
        {o.cashOut !== null && mine ? (
          <button class="buy take" type="button" disabled={busy} onClick={() => void cashOut()}>Take <Glide value={o.cashOut} format={usd} /> now</button>
        ) : (
          <p class="hint">{mine ? "This one runs to the end and pays out by itself." : "Only the person who bought this can cash it out."}</p>
        )}
      </div>
      <p class={`note${note?.bad ? " bad" : ""}`} role="status">{note?.text}</p>
    </main>
  );
}

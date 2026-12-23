import { useState } from "preact/hooks";
import { usePoll, type Challenge, type State } from "./api.ts";
import { WinCard } from "./card.tsx";
import { clock, price, short, span, usd } from "./format.ts";
import { LiveChart, useNow } from "./live.tsx";
import { explain, type Account } from "./wallet.ts";

const UNITS = { minutes: 60, hours: 3600, days: 86400 };
const QUICK: [string, number, keyof typeof UNITS][] = [["15 min", 15, "minutes"], ["1 hour", 1, "hours"], ["4 hours", 4, "hours"], ["1 day", 1, "days"]];
const same = (a: string | null, b: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const word = (up: boolean) => (up ? "up" : "down");
const length = (seconds: number) => {
  const [n, unit] = seconds % 86400 === 0 ? [seconds / 86400, "day"] : seconds % 3600 === 0 ? [seconds / 3600, "hour"] : [Math.round(seconds / 60), "minute"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
};

function useAction() {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const run = async (fn: (step: (text: string) => void) => Promise<unknown>, done = "") => {
    setBusy(true);
    setNote({ text: "Confirm in your wallet" });
    try {
      await fn((text) => setNote({ text }));
      setNote({ text: done });
    } catch (e) {
      setNote({ text: explain(e), bad: true });
    }
    setBusy(false);
  };
  return { busy, run, line: <p class={`note${note?.bad ? " bad" : ""}`} role="status">{note?.text}</p> };
}

export function Challenges({ state, account, connect }: { state: State; account: Account; connect: () => void }) {
  const { data } = usePoll<Challenge[]>("challenges", 3);
  const mine = data?.filter((c) => same(c.maker, account.address) || same(c.taker, account.address)) ?? [];
  const open = data?.filter((c) => c.status === "open" && c.joinBy > state.now && (!c.opponent || same(c.opponent, account.address)) && !same(c.maker, account.address)) ?? [];
  const running = data?.filter((c) => (c.status === "live" || c.status === "starting") && !mine.includes(c)) ?? [];
  return (
    <main class="page">
      <h1>Challenges</h1>
      <p class="lead">Bet against a friend or a stranger. You both put in the same amount, and whoever is right takes it all.</p>
      <div class="duel">
        <NewChallenge state={state} account={account} connect={connect} />
        <div>
          <h2>Waiting for someone</h2>
          <List items={data && open} state={state} me={account.address} empty="No open bets right now. Make the first one." />
          {mine.length > 0 && <><h2>Yours</h2><List items={mine} state={state} me={account.address} empty="" /></>}
          {running.length > 0 && <><h2>Happening now</h2><List items={running} state={state} me={account.address} empty="" /></>}
        </div>
      </div>
    </main>
  );
}

function List({ items, state, me, empty }: { items: Challenge[] | null; state: State; me: string | null; empty: string }) {
  if (!items) return <p class="empty">Loading.</p>;
  if (items.length === 0) return <p class="empty">{empty}</p>;
  return (
    <ul class="bets">
      {items.map((c) => {
        const name = state.markets.find((m) => m.symbol === c.market)!.name;
        const about = {
          open: `${usd(c.stake, 0)} each, runs for ${length(c.duration)}`,
          starting: "Locking in the starting price",
          live: `${usd(c.pot, 2)} pot, ends in ${span(c.endsAt! - state.now)}`,
          won: same(c.winner, me) ? `You won ${usd(c.pot)}` : `${same(c.maker, me) || same(c.taker, me) ? "You lost" : "Won by"} ${same(c.maker, me) || same(c.taker, me) ? usd(c.stake) : short(c.winner!)}`,
          refunded: "Stakes returned",
        }[c.status];
        return (
          <li key={c.id}>
            <span><b>{name} {word(c.makerUp)}</b><small>{about}</small></span>
            <a class="quiet" href={`#/challenge/${c.id}`}>{c.status === "open" && !same(c.maker, me) ? `Bet ${word(!c.makerUp)}` : "Open"}</a>
          </li>
        );
      })}
    </ul>
  );
}

function NewChallenge({ state, account, connect }: { state: State; account: Account; connect: () => void }) {
  const [symbol, setSymbol] = useState(state.markets[0].symbol);
  const [up, setUp] = useState(true);
  const [stake, setStake] = useState("20");
  const [count, setCount] = useState("1");
  const [unit, setUnit] = useState<keyof typeof UNITS>("hours");
  const [friend, setFriend] = useState("");
  const { busy, run, line } = useAction();
  const { minStake, maxStake, feeBps, paused } = state.challenges;
  const amount = Number(stake);
  const duration = Math.round(Number(count) * UNITS[unit]);
  const problem = paused ? "New bets are paused."
    : !(amount >= minStake && amount <= maxStake) ? `Put in between $${minStake} and $${maxStake}.`
    : !(duration >= 300 && duration <= 691_200) ? "Pick an end between 5 minutes and 8 days away."
    : friend && !/^0x[0-9a-fA-F]{40}$/.test(friend.trim()) ? "That wallet address does not look right."
    : same(friend.trim(), account.address) ? "You cannot bet against yourself."
    : null;
  const poor = account.balance !== null && account.balance < amount;
  const submit = (e: Event) => {
    e.preventDefault();
    if (!account.address) return connect();
    if (poor) return void run(account.mint, "You now have $1,000 more of test money.");
    void run(async (step) => {
      const id = await account.createChallenge({
        marketId: state.markets.findIndex((m) => m.symbol === symbol), up, stake: amount, duration, joinWindow: 86400, opponent: friend.trim(),
      }, step);
      location.hash = `#/challenge/${id}`;
    });
  };
  return (
    <form class="new-bet" onSubmit={submit}>
      <h2>Start a bet</h2>
      <label class="field">Market
        <select id="c-market" value={symbol} onChange={(e) => setSymbol(e.currentTarget.value)}>
          {state.markets.map((m) => <option key={m.symbol} value={m.symbol}>{m.name}</option>)}
        </select>
      </label>
      <div class="sides" role="radiogroup" aria-label="Your side">
        {[true, false].map((v) => (
          <label key={String(v)} class={v ? "up" : "down"}><input type="radio" name="c-side" checked={up === v} onChange={() => setUp(v)} /><span>{v ? "↑ Up" : "↓ Down"}</span></label>
        ))}
      </div>
      <fieldset>
        <legend><label for="c-stake">You each put in</label></legend>
        <div class="money"><span>$</span><input id="c-stake" type="number" inputMode="decimal" min={minStake} max={maxStake} step="any" value={stake} onInput={(e) => setStake(e.currentTarget.value)} /></div>
      </fieldset>
      <fieldset>
        <legend>Ends after</legend>
        <div class="choices small">
          {QUICK.map(([label, n, u]) => <button key={label} type="button" aria-pressed={Number(count) === n && unit === u} onClick={() => { setCount(String(n)); setUnit(u); }}>{label}</button>)}
        </div>
        <div class="timing">
          <input id="c-count" type="number" min="1" step="1" aria-label="How long" value={count} onInput={(e) => setCount(e.currentTarget.value)} />
          <select id="c-unit" aria-label="Unit" value={unit} onChange={(e) => setUnit(e.currentTarget.value as keyof typeof UNITS)}>{Object.keys(UNITS).map((u) => <option key={u}>{u}</option>)}</select>
        </div>
      </fieldset>
      <label class="field">Friend's wallet, if it is just for them
        <input id="c-friend" type="text" placeholder="0x… or leave empty for anyone" autocomplete="off" spellcheck={false} value={friend} onInput={(e) => setFriend(e.currentTarget.value)} />
      </label>
      <button class={`buy ${account.address && !poor ? word(up) : ""}`} type="submit" disabled={busy || (!!account.address && !poor && !!problem)}>
        {!account.address ? "Connect wallet" : poor ? "Get $1,000 of test money" : `Bet ${usd(amount || 0, amount % 1 ? 2 : 0)} it goes ${word(up)}`}
      </button>
      {problem ? <p class="hint">{problem}</p> : <p class="hint">Winner gets {usd(amount * 2 * (1 - feeBps / 10_000))}. The clock starts when someone joins. If nobody does within a day, you get your money back.</p>}
      {line}
    </form>
  );
}

export function ChallengePage({ id, state, account, connect }: { id: number; state: State; account: Account; connect: () => void }) {
  const { data, refresh } = usePoll<Challenge[]>("challenges", 2);
  const now = useNow(state);
  const { busy, run, line } = useAction();
  const [copied, setCopied] = useState(false);
  const c = data?.find((c) => c.id === id);
  if (!c) return <main class="page"><p class="empty">{data ? "Looking for this bet. A new one can take a few seconds to show up." : "Loading."}</p></main>;

  const market = state.markets.find((m) => m.symbol === c.market)!;
  const maker = same(c.maker, account.address);
  const taker = same(c.taker, account.address);
  const playing = maker || taker;
  const myUp = maker ? c.makerUp : !c.makerUp;
  const who = (a: string | null, up: boolean) => (
    <div class={`corner ${word(up)}`}><span>{up ? "↑ Up" : "↓ Down"}</span><b>{same(a, account.address) ? "You" : a ? short(a) : "Nobody yet"}</b><small>{usd(c.stake)}</small></div>
  );
  const corners = <div class="corners">{who(c.maker, c.makerUp)}<div class="pot"><span>Winner gets</span><b>{usd(c.pot)}</b></div>{who(c.taker, !c.makerUp)}</div>;
  const share = async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      setCopied(true);
    } catch { /* the link is also shown as text */ }
  };

  if (c.status === "open") {
    const closed = c.joinBy <= now;
    const invited = !c.opponent || same(c.opponent, account.address);
    const poor = account.balance !== null && account.balance < c.stake;
    return (
      <main class="page bet">
        <h1>{market.name}: up or down in {length(c.duration)}?</h1>
        <p class="lead">{closed ? "Nobody joined in time. The stake is being returned." : maker ? "Send this link to whoever you want to bet against." : `Someone says ${word(c.makerUp)}. Do you say ${word(!c.makerUp)}?`}</p>
        {corners}
        {!closed && (maker ? (
          <div class="share">
            <code>{location.href}</code>
            <button class="solid" type="button" onClick={() => void share()}>{copied ? "Copied" : "Copy the link"}</button>
            <button class="quiet" type="button" disabled={busy} onClick={() => void run(async () => { await account.cancelChallenge(c.id); refresh(); }, "Cancelled. Your money is back.")}>Cancel the bet</button>
          </div>
        ) : !invited ? <p class="hint">This bet is for one particular person.</p> : (
          <button class={`buy ${word(!c.makerUp)}`} type="button" disabled={busy} onClick={() => {
            if (!account.address) return connect();
            if (poor) return void run(account.mint, "You now have $1,000 more of test money.");
            void run(async (step) => { await account.acceptChallenge(c.id, c.stake, step); refresh(); }, "You are in.");
          }}>{!account.address ? "Connect wallet to join" : poor ? "Get $1,000 of test money" : `Bet ${usd(c.stake)} it goes ${word(!c.makerUp)}`}</button>
        ))}
        <p class="fine">The clock starts when someone joins. The starting price is the next one published after that, so nobody knows it in advance.</p>
        {line}
      </main>
    );
  }

  if (c.status === "won" || c.status === "refunded") {
    const won = same(c.winner, account.address);
    const rose = (c.endPrice ?? 0) > (c.startPrice ?? 0);
    return (
      <main class="page bet">
        <h1>{c.status === "refunded" ? "Stakes returned" : `${market.name} went ${word(rose)}`}</h1>
        <p class="lead">
          {c.status === "won" ? `From ${price(c.startPrice!)} to ${price(c.endPrice!, c.startPrice!)}. ${won ? "You won" : playing ? "You lost this one" : `${short(c.winner!)} won`}.`
            : !c.taker ? "Nobody joined, so the money went back." : c.endPrice ? "The price ended exactly where it started." : "There was no usable price, so everyone got their money back."}
        </p>
        {won ? (
          <WinCard win={{ profit: `+${usd(c.pot - c.stake)}`, headline: "Beat them to it.", bet: `${market.name} ${word(rose)}`, result: `${length(c.duration)}, one on one`, link: location.href }} />
        ) : corners}
        {!won && <a class="solid button" href="#/challenges">Start another</a>}
      </main>
    );
  }

  const ended = c.endsAt! <= now;
  const rising = market.spot > (c.startPrice ?? market.spot);
  const level = !c.startPrice || market.spot === c.startPrice;
  const winning = !level && rising === myUp;
  return (
    <main class="page bet">
      <div class="bet-head">
        <div>
          <h1>{playing ? `You say ${market.name} goes ${word(myUp)}` : `${market.name}: up or down?`}</h1>
          <p class="lead">{ended ? "Time is up. Getting the final price." : !c.startPrice ? "Locking in the starting price." : level ? "Dead level." : playing ? (winning ? "You are winning." : "You are behind.") : `${rising ? "Up" : "Down"} is winning.`}</p>
        </div>
        <div class="count"><span>{ended ? "Paying out" : "Ends in"}</span><b>{ended ? "…" : clock(c.endsAt! - now)}</b></div>
      </div>
      {c.startPrice ? (
        <LiveChart market={market} since={c.acceptedAt!} end={c.endsAt!} now={Math.min(now, c.endsAt!)} up={playing ? myUp : true} target={c.startPrice}
          lines={[{ price: c.startPrice, label: "Started", tone: "win" }]} />
      ) : <div class="live-chart waiting">Waiting for the next price</div>}
      {corners}
    </main>
  );
}

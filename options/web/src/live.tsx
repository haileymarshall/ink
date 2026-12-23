import { useEffect, useRef, useState } from "preact/hooks";
import { usePoll, type Market, type State } from "./api.ts";
import { pressure, Stroke, thin, useSize } from "./brush.tsx";
import { price } from "./format.ts";

const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Seconds on the network's clock, ticking between refreshes. */
export function useNow(state: State): number {
  const offset = useRef(0);
  offset.current = state.now - Date.now() / 1000;
  const [now, setNow] = useState(state.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now() / 1000 + offset.current), 500);
    return () => clearInterval(timer);
  }, []);
  return Math.max(now, state.now - 5);
}

/** A number that glides to its new value. */
export function Glide({ value, format }: { value: number; format: (n: number) => string }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    if (calm()) { from.current = value; return setShown(value); }
    const start = from.current;
    const began = performance.now();
    let frame = 0;
    const tick = (t: number) => {
      const k = Math.min(1, (t - began) / 700);
      from.current = start + (value - start) * (1 - (1 - k) ** 3);
      setShown(from.current);
      if (k < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return <>{format(shown)}</>;
}

export interface Line { price: number; label: string; tone?: "win" | "plain" }

/** The price racing towards the lines that matter, from when the bet began until it ends. */
export function LiveChart({ market, since, end, now, up, lines, target }: {
  market: Market; since: number; end: number; now: number; up: boolean; lines: Line[]; target: number;
}) {
  const [box, { w, h }] = useSize<HTMLDivElement>({ w: 800, h: 360 });

  const from = Math.min(since, now - 900);
  const length = now - from;
  const interval = length < 6 * 3600 ? "1m" : length < 30 * 3600 ? "5m" : "1h";
  const { data } = usePoll<number[][]>(`candles?market=${market.symbol}&interval=${interval}`, 30);
  const ticks = useRef<[number, number][]>([]);
  if (ticks.current.at(-1)?.[1] !== market.spot) ticks.current = [...ticks.current.slice(-600), [now, market.spot]];

  const step = { "1m": 60, "5m": 300, "1h": 3600 }[interval];
  const firstTick = ticks.current[0]?.[0] ?? now;
  const past = (data ?? []).map((c): [number, number] => [c[0] + step, c[4]]).filter(([t]) => t >= from && t < firstTick);
  const points = [...past, ...ticks.current.filter(([t]) => t >= from), [now, market.spot] as [number, number]];

  const right = 96;
  const stop = Math.max(now + 60, (now - since) / (end - since) > 0.25 ? end : Math.min(end, now + length));
  const all = [...points.map((p) => p[1]), ...lines.map((l) => l.price)];
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const pad = (hi - lo || hi * 0.001) * 0.14;
  const x = (t: number) => ((t - from) / (stop - from)) * (w - right);
  const y = (p: number) => h - ((p - lo + pad) / (hi - lo + 2 * pad)) * h;
  const begun = Math.max(0, points.findIndex(([t]) => t >= since));
  const before = points.slice(0, begun + 1).map(([t, p]) => `${x(t).toFixed(1)},${y(p).toFixed(1)}`).join(" ");
  const line = thin(points.slice(begun), 36);
  const dabs = line.map(([t, p], i): [number, number, number] => [x(t), y(p), pressure(i, line.length)]);
  const winning = up ? market.spot > target : market.spot < target;
  const zone = y(target);

  // Labels that would sit on top of each other are pushed apart.
  const labels = [...lines].sort((a, b) => b.price - a.price).map((l) => ({ ...l, at: y(l.price) }));
  for (let i = 1; i < labels.length; i++) labels[i].at = Math.max(labels[i].at, labels[i - 1].at + 34);

  return (
    <div class={`live-chart ${winning ? "winning" : "losing"}`} ref={box} role="img" aria-label={`${market.name} is at ${price(market.spot)}. ${lines.map((l) => `${l.label} ${price(l.price, market.spot)}`).join(", ")}.`}>
      <svg width={w} height={h} aria-hidden="true">
        <rect class="zone" x="0" y={up ? 0 : zone} width={w - right} height={Math.max(0, up ? zone : h - zone)} />
        {lines.map((l) => <line key={l.label} class={`level ${l.tone ?? "plain"}`} x1="0" x2={w - right} y1={y(l.price)} y2={y(l.price)} />)}
        <polyline class="trail before" points={before} />
      </svg>
      <Stroke id={market.symbol} dabs={dabs} width={w} height={h} size={Math.max(5, h / 42)} />
      <svg width={w} height={h} aria-hidden="true">
        <circle class="halo" cx={x(now)} cy={y(market.spot)} r="16" />
        <circle class="tip" cx={x(now)} cy={y(market.spot)} r="8" />
      </svg>
      {labels.map((l) => (
        <span key={l.label} class={`level-label ${l.tone ?? "plain"}`} style={{ top: `${Math.min(h - 34, Math.max(0, l.at - 17))}px` }}>{l.label}<b>{price(l.price, market.spot)}</b></span>
      ))}
    </div>
  );
}

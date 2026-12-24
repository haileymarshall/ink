import {
  AreaSeries, CandlestickSeries, ColorType, createChart, LineStyle, type IChartApi, type IPriceLine, type ISeriesApi, type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useRef, useState } from "preact/hooks";
import { usePoll, type Market } from "./api.ts";
import { thin, useSize } from "./brush.tsx";
import { price, priceDigits, signed, usd } from "./format.ts";
import { Ridge, type Peak } from "./ridge.tsx";

const css = (name: string, from: Element = document.querySelector(".chart") ?? document.documentElement) => getComputedStyle(from).getPropertyValue(name).trim();

export interface Level { price: number; label: string }
type Candle = [number, number, number, number, number];
const INTERVALS = [["5m", "5 min"], ["15m", "15 min"], ["1h", "1 hour"], ["4h", "4 hours"], ["1d", "1 day"]];

const STYLES = [["ink", "Ink"], ["candles", "Candles"], ["line", "Line"]] as const;

export function PriceChart({ market, levels, first = "ink" }: { market: Market; levels: Level[]; first?: (typeof STYLES)[number][0] }) {
  const [interval, setLength] = useState("1h");
  const [style, setStyle] = useState(first);
  const { data, stale, error } = usePoll<Candle[]>(`candles?market=${market.symbol}&interval=${interval}`, 15);
  return (
    <section class="chart">
      <div class="chart-bar">
        <div class="tabs" role="group" aria-label="Candle length">
          {INTERVALS.map(([id, label]) => (
            <button key={id} type="button" aria-pressed={interval === id} aria-label={label} onClick={() => setLength(id)}>{id}</button>
          ))}
        </div>
        <div class="tabs" role="group" aria-label="Chart style">
          {STYLES.map(([id, label]) => <button key={id} type="button" aria-pressed={style === id} onClick={() => setStyle(id)}>{label}</button>)}
        </div>
      </div>
      {style === "ink"
        ? <InkChart market={market} data={stale ? null : data} id={`${market.symbol}${interval}`} level={levels[0]} />
        : <Plot {...{ market, levels, data, stale, interval }} candles={style === "candles"} />}
      {error && !data && <p class="chart-error">The chart could not load. It will try again shortly.</p>}
    </section>
  );
}

interface PlotProps { market: Market; levels: Level[]; data: Candle[] | null; stale: boolean; interval: string; candles: boolean }

function Plot({ market, levels, data, stale, interval, candles }: PlotProps) {
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<ISeriesApi<"Candlestick" | "Area"> | null>(null);
  const lines = useRef<IPriceLine[]>([]);
  const shown = useRef("");

  useEffect(() => {
    const c = createChart(box.current!, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: css("--dim"), fontFamily: css("--font"), fontSize: 12 },
      grid: { vertLines: { visible: false }, horzLines: { color: css("--line") } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.12, bottom: 0.1 } },
      timeScale: { borderColor: css("--line"), timeVisible: true, secondsVisible: false, rightOffset: 6 },
      crosshair: { vertLine: { color: css("--dim"), labelBackgroundColor: css("--raised") }, horzLine: { color: css("--dim"), labelBackgroundColor: css("--raised") } },
    });
    chart.current = c;
    return () => { c.remove(); chart.current = null; };
  }, []);

  useEffect(() => {
    const c = chart.current!;
    const spot = market.spot;
    const priceFormat = { type: "custom" as const, formatter: (p: number) => price(p, spot).replace("$", ""), minMove: 10 ** -priceDigits(spot) };
    const s = candles
      ? c.addSeries(CandlestickSeries, { upColor: css("--up"), downColor: css("--down"), wickUpColor: css("--up"), wickDownColor: css("--down"), borderVisible: false, priceFormat })
      : c.addSeries(AreaSeries, { lineColor: css("--accent"), lineWidth: 2, topColor: "rgba(157,134,255,0.22)", bottomColor: "rgba(157,134,255,0)", priceFormat });
    series.current = s;
    lines.current = [];
    shown.current = "";
    return () => { if (chart.current) c.removeSeries(s); series.current = null; };
  }, [candles, market.symbol]);

  useEffect(() => {
    if (!data || stale || !series.current) return;
    const rows = data.map(([time, open, high, low, close], i) => {
      // The newest candle follows the live price between refreshes.
      const c = i === data.length - 1 ? market.spot : close;
      const t = (time - new Date(time * 1000).getTimezoneOffset() * 60) as UTCTimestamp;
      return candles ? { time: t, open, high: Math.max(high, c), low: Math.min(low, c), close: c } : { time: t, value: c };
    });
    series.current.setData(rows as any);
    const key = `${market.symbol}:${interval}`;
    if (shown.current !== key) {
      chart.current!.timeScale().setVisibleLogicalRange({ from: rows.length - Math.min(110, rows.length), to: rows.length + 6 });
      shown.current = key;
    }
  }, [data, stale, candles, market.symbol, market.spot]);

  const wanted = levels.map((l) => `${l.label}${l.price}`).join();
  useEffect(() => {
    const s = series.current;
    if (!s) return;
    for (const l of lines.current) s.removePriceLine(l);
    lines.current = levels.map((l) =>
      s.createPriceLine({ price: l.price, title: l.label, color: css("--dim"), lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, axisLabelColor: css("--raised"), axisLabelTextColor: css("--text") }),
    );
    // Stretch the scale so that the levels being explained are actually on screen.
    s.applyOptions({
      autoscaleInfoProvider: (original: () => any) => {
        const r = original();
        if (!r || levels.length === 0) return r;
        // The top payout can be far away, and would squash the candles.
        const all = levels.slice(0, 2).map((l) => l.price);
        r.priceRange = { minValue: Math.min(r.priceRange.minValue, ...all), maxValue: Math.max(r.priceRange.maxValue, ...all) };
        return r;
      },
    });
  }, [wanted, candles, market.symbol]);

  return <div class={`chart-box${stale ? " loading" : ""}`} ref={box} role="img" aria-label={`${market.name} price chart, now ${price(market.spot)}`} />;
}

const SPAN = 72;

/** The last 72 candles as a mountain ridge, the two stretches before them as hills behind it. */
export function InkChart({ market, data, id, level }: { market: Market; data: Candle[] | null; id: string; level?: Level }) {
  const [box, { w, h }] = useSize<HTMLDivElement>({ w: 760, h: 400 });
  const closes = (data ?? []).slice(0, -1).map((c) => c[4]);
  const line = thin([...closes.slice(-SPAN), market.spot].map((p, i): [number, number] => [i, p]), w < 600 ? 34 : 56);
  const all = [...line.map((p) => p[1]), ...(level ? [level.price] : [])];
  const [lo, hi] = [Math.min(...all), Math.max(...all)];
  const end = w - Math.max(44, w * 0.09);
  const y = (p: number) => 30 + (1 - (p - lo) / (hi - lo || 1)) * (h * 0.74 - 30);
  const last = line[line.length - 1][0] || 1;
  const peaks = line.map(([i, p]): Peak => [(i / last) * end, y(p)]);
  const behind = [2, 1].flatMap((back) => {
    const part = closes.slice(-SPAN * (back + 1), -SPAN * back);
    if (part.length < SPAN) return [];
    const [min, max] = [Math.min(...part), Math.max(...part)];
    const top = h * (back === 2 ? 0.24 : 0.4);
    return [thin(part.map((p, i): [number, number] => [i, p]), 22).map(([i, p]): Peak => [(i / (SPAN - 1)) * w, top + (1 - (p - min) / (max - min || 1)) * h * 0.24])];
  });
  const goal = level ? y(level.price) : 0;
  const under = goal < h / 2;
  const [tx, ty] = peaks[peaks.length - 1];
  return (
    <div class="ink-chart" ref={box} role="img" aria-label={`${market.name} price as an ink mountain, now ${price(market.spot)}`}>
      {data && <Ridge id={id} peaks={peaks} behind={behind} width={w} height={h} birds />}
      {data && level && <p class={`goal${under ? " under" : ""}`} style={{ top: `${goal}px` }}><span>{level.label} <b>{price(level.price, market.spot)}</b></span></p>}
      {data && <i class="moon" style={{ left: `${tx}px`, top: `${ty}px` }} />}
    </div>
  );
}

/** The ink chart on its own, for pages without chart controls. */
export function InkPicture({ market }: { market: Market }) {
  const { data } = usePoll<Candle[]>(`candles?market=${market.symbol}&interval=1h`, 60);
  return <InkChart market={market} data={data} id={market.symbol} />;
}

export function Spark({ points, up }: { points: number[]; up: boolean }) {
  const min = Math.min(...points);
  const range = Math.max(...points) - min || 1;
  const d = points.map((p, i) => `${((i / (points.length - 1)) * 60).toFixed(1)},${(19 - ((p - min) / range) * 18).toFixed(1)}`).join(" ");
  return <svg class="spark" viewBox="0 0 60 20" aria-hidden="true"><polyline points={d} style={{ stroke: `var(--${up ? "up" : "down"})` }} /></svg>;
}

export interface Payoff { up: boolean; strike: number; size: number; cost: number; max: number; breakEven: number; capPrice: number }
export const payoutAt = (o: Payoff, p: number) => Math.min(Math.max((o.up ? p - o.strike : o.strike - p) * o.size, 0), o.max);

/** Profit or loss against the final price, starting at a move of the `usual` size. Drag, or use the arrow keys, to try others. */
export function PayoffChart({ option: o, spot, symbol, usual }: { option: Payoff; spot: number; symbol: string; usual: number }) {
  const W = 320;
  const H = 132;
  const width = Math.abs(o.capPrice - o.strike);
  const [lo, hi] = o.up ? [o.strike - width * 0.45, o.capPrice + width * 0.2] : [o.capPrice - width * 0.2, o.strike + width * 0.45];
  // Kept as a share of the range so that it stays put while prices refresh.
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => setAt(null), [o.up, symbol]);
  const share = at ?? Math.min(1, Math.max(0, (spot * (1 + (o.up ? usual : -usual)) - lo) / (hi - lo)));
  const p = lo + share * (hi - lo);
  const x = (v: number) => ((v - lo) / (hi - lo)) * W;
  const top = 10;
  const y = (v: number) => top + ((o.max - o.cost - v) / o.max) * (H - top - 10);
  const zero = y(0);
  const path = (o.up ? [lo, o.strike, o.capPrice, hi] : [lo, o.capPrice, o.strike, hi]).map((v) => [x(v), y(payoutAt(o, v) - o.cost)]);
  const line = path.map(([a, b]) => `${a},${b}`).join(" ");
  const area = `0,${zero} ${line} ${W},${zero}`;
  const profit = payoutAt(o, p) - o.cost;
  const move = p / spot - 1;
  const id = o.up ? "u" : "d";
  return (
    <div class="payoff">
      <p class="payoff-read">
        <span>If {symbol} ends at <b>{price(p, o.strike)}</b> <small>({move >= 0 ? "up" : "down"} {Math.abs(move * 100).toFixed(1)}%)</small></span>
        <span>you {profit >= 0 ? "make" : "lose"} <b class={profit >= 0 ? "up" : "down"}>{signed(profit)}</b></span>
      </p>
      <div class="payoff-plot">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
          <clipPath id={`win-${id}`}><rect x="0" y="0" width={W} height={zero} /></clipPath>
          <clipPath id={`lose-${id}`}><rect x="0" y={zero} width={W} height={H} /></clipPath>
          {(["win", "lose"] as const).map((k) => (
            <g key={k} clip-path={`url(#${k}-${id})`} class={k}>
              <polygon points={area} />
              <polyline points={line} />
            </g>
          ))}
          <line class="axis" x1="0" x2={W} y1={zero} y2={zero} />
          {spot > lo && spot < hi && <line class="now" x1={x(spot)} x2={x(spot)} y1="0" y2={H} />}
          <line class="cursor" x1={x(p)} x2={x(p)} y1="0" y2={H} />
        </svg>
        <i class={`dot ${profit >= 0 ? "win" : "lose"}`} style={{ left: `${share * 100}%`, top: `${(y(profit) / H) * 100}%` }} />
        <input
          type="range" min="0" max="1" step="0.005" value={share} aria-label={`Try a final ${symbol} price`}
          aria-valuetext={`${price(p, o.strike)}, ${profit >= 0 ? "profit" : "loss"} ${usd(Math.abs(profit))}`}
          onInput={(e) => setAt(Number(e.currentTarget.value))}
          onPointerMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setAt(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)));
          }}
        />
      </div>
      <p class="payoff-ends"><span>{price(lo, o.strike)}</span><span>Final {symbol} price</span><span>{price(hi, o.strike)}</span></p>
    </div>
  );
}

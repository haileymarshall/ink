import { useEffect, useRef } from "preact/hooks";
import { at, noise } from "./brush.tsx";

/** [x, y] in pixels, from left to right. */
export type Peak = [number, number];

/** Height of a line at every whole pixel, with a rocky edge that never moves the points themselves by more than `rough`. */
function heights(peaks: Peak[], width: number, rough: number, seed: number): Float32Array {
  const out = new Float32Array(width);
  let k = 0;
  for (let x = 0; x < width; x++) {
    while (k < peaks.length - 2 && peaks[k + 1][0] < x) k++;
    const [a, b] = [peaks[k], peaks[Math.min(k + 1, peaks.length - 1)]];
    const t = b[0] === a[0] ? 0 : Math.min(1, Math.max(0, (x - a[0]) / (b[0] - a[0])));
    out[x] = a[1] + (b[1] - a[1]) * t + (noise(x / 9, seed) - 0.5) * rough + (noise(x / 3.1, seed + 40) - 0.5) * rough * 0.5;
  }
  return out;
}

const step = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

interface Wash { top: Float32Array; strength: number; reach: number; rock: number; from: number; to: number; soft: number }

/** Lays an ink wash under a ridge: dark along the edge, rocky below it, then thinning into mist. */
function wash(ink: Float32Array, w: number, h: number, o: Wash) {
  const at = (x: number) => o.top[Math.min(w - 1, Math.max(0, x))];
  for (let x = Math.max(0, Math.floor(o.from)); x < Math.min(w, o.to); x++) {
    const side = (o.from > 2 ? step(o.from, o.from + 12, x) : 1) * (1 - step(o.to - o.soft, o.to, x));
    // How the slope falls here, averaged so that strokes bend over a peak instead of breaking at it.
    const slope = (at(x + 8) - at(x - 8)) / 16 + (at(x + 20) - at(x - 20)) / 40 + (at(x + 34) - at(x - 34)) / 68;
    const lean = -0.7 * Math.tanh(slope * 0.9);
    const reach = Math.min(o.reach * (0.7 + 0.6 * noise(x / 80, o.rock * 9 + 3)), Math.max(24, h - 4 - o.top[x]));
    for (let y = Math.max(0, Math.floor(o.top[x])); y < h; y++) {
      const deep = y - o.top[x];
      const fade = 1 - step(0.05, 1, deep / reach);
      if (fade <= 0) break;
      let v = fade * (0.42 + 0.5 * noise(x / 60 + 7, y / 34));
      if (o.rock) {
        // Strokes run down and away from the peaks, as in a painted cliff.
        const along = x + deep * lean;
        const grain = noise(along / 8, deep / 60 + 20) * 0.6 + noise(along / 2.6, deep / 26 + 60) * 0.4;
        v = v * 0.8 + fade * fade * step(0.38, 0.8, grain) * 0.75;
        v += 0.8 * (1 - step(0, 10 + 34 * noise(x / 19, 71), deep));
      }
      const i = y * w + x;
      const a = Math.min(1, v) * o.strength * side * Math.min(1, deep + 0.4);
      ink[i] += (1 - ink[i]) * a;
    }
  }
}

function bird(g: CanvasRenderingContext2D, x: number, y: number, s: number, tilt: number) {
  g.save();
  g.translate(x, y);
  g.rotate(tilt);
  g.beginPath();
  g.moveTo(-s, -s * 0.28);
  g.quadraticCurveTo(-s * 0.42, -s * 0.62, 0, 0);
  g.quadraticCurveTo(s * 0.42, -s * 0.72, s, -s * 0.42);
  g.quadraticCurveTo(s * 0.45, -s * 0.44, 0, s * 0.16);
  g.quadraticCurveTo(-s * 0.4, -s * 0.36, -s, -s * 0.28);
  g.fill();
  g.restore();
}

/**
 * A price line as the ridge of an ink mountain, with older prices as the hills in the mist behind it.
 * The ridge ends at the newest price, and is pale up to `pale` pixels, before a bet began. It is painted in from the left when `id` changes.
 */
export function Ridge({ id, peaks, behind = [], pale = 0, width, height, birds = false }: {
  id: string; peaks: Peak[]; behind?: Peak[][]; pale?: number; width: number; height: number; birds?: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  // Painting takes a moment, so moves too small to see do not start it again.
  const shape = [peaks, ...behind].map((l) => l.map((p) => p.map((n) => Math.round(n / 3)).join()).join(";")).join("|") + Math.round(pale / 3);
  useEffect(() => {
    const c = canvas.current!;
    if (width < 20 || height < 20 || peaks.length < 2) return;
    const scale = Math.min(2, Math.max(1, devicePixelRatio || 1));
    const [w, h] = [Math.round(width), Math.round(height)];
    const color = getComputedStyle(c).color;
    const [red, green, blue] = color.match(/[\d.]+/g)!.map(Number);
    const ink = new Float32Array(w * h);
    behind.forEach((hill, i) => {
      wash(ink, w, h, { top: heights(hill, w, 5, 200 + i * 31), strength: 0.17 + 0.13 * i, reach: h * (0.3 + 0.08 * i), rock: 0, from: 0, to: w, soft: 1 });
    });
    const [first, last] = [peaks[0][0], peaks[peaks.length - 1][0]];
    const top = heights(peaks, w, Math.min(5, h / 90), 5);
    // Past the newest price the slope runs down into the mist, so nothing there reads as a price.
    const rest = Math.max(1, w - last);
    for (let x = Math.ceil(last); x < w; x++) top[x] = peaks[peaks.length - 1][1] + ((x - last) / Math.min(rest, 90)) ** 0.8 * Math.min(rest, 90) * 0.9 + (noise(x / 9, 5) - 0.5) * 5;
    // Clear a little mist behind the front ridge, so that it stands out from the hills.
    for (let x = 0; x < w; x++) {
      for (let y = Math.max(0, Math.floor(top[x])); y < h; y++) ink[y * w + x] *= 0.25;
      for (let d = 1; d < 26; d++) { const y = Math.floor(top[x]) - d; if (y >= 0 && y < h) ink[y * w + x] *= 0.45 + 0.55 * (d / 26); }
    }
    wash(ink, w, h, { top, strength: 1, reach: Math.max(130, h * 0.62), rock: 1, from: first - 1, to: Math.min(w, last + 76), soft: Math.min(rest, 76) });

    const faint = (x: number) => 0.3 + 0.7 * step(pale - 14, pale + 2, x);
    if (pale > 0) for (let x = 0; x < Math.min(w, pale + 2); x++) for (let y = 0; y < h; y++) ink[y * w + x] *= faint(x);

    const layer = document.createElement("canvas");
    layer.width = w;
    layer.height = h;
    const image = new ImageData(w, h);
    for (let i = 0; i < ink.length; i++) {
      image.data[i * 4] = red; image.data[i * 4 + 1] = green; image.data[i * 4 + 2] = blue;
      image.data[i * 4 + 3] = ink[i] * 255;
    }
    layer.getContext("2d")!.putImageData(image, 0, 0);

    c.width = w * scale;
    c.height = h * scale;
    const g = c.getContext("2d")!;
    g.scale(scale, scale);
    g.imageSmoothingQuality = "high";
    g.drawImage(layer, 0, 0, w, h);

    // The ridge itself: a loaded brush, pressing harder on the climbs.
    g.fillStyle = color;
    const press = (x: number) => 1.3 + 2.6 * noise(x / 31, 88) + 1.2 * at(x >> 2, 5);
    const edge = (from: number, to: number) => {
      g.beginPath();
      for (let x = Math.ceil(from); x <= to; x++) g.lineTo(x, top[Math.min(w - 1, x)] - press(x) * 0.55);
      for (let x = Math.floor(to); x >= from; x--) g.lineTo(x, top[Math.min(w - 1, x)] + press(x));
      g.fill();
    };
    g.globalAlpha = 0.3;
    if (pale > first) edge(first, Math.min(pale, last));
    g.globalAlpha = 1;
    edge(Math.max(first, pale), last);

    if (birds) {
      // Two of them, in the emptiest part of the sky.
      const lowest = (x: number) => Math.min(...Array.from(top.slice(Math.max(0, x - 50), x + 50)));
      const spots = Array.from({ length: 9 }, (_, i) => Math.round(w * (0.14 + 0.08 * i)));
      const x = spots.reduce((a, b) => (lowest(b) > lowest(a) + 8 ? b : a));
      const y = Math.max(34, Math.min(lowest(x) * 0.5, h * 0.4));
      const s = Math.max(9, Math.min(15, w / 60));
      bird(g, x, y, s, -0.12);
      bird(g, x + s * 2.7, y - s * 1.3, s * 0.72, 0.1);
    }
  }, [shape, width, height, birds]);
  return <canvas key={id} class="stroke" ref={canvas} style={{ width: `${width}px`, height: `${height}px` }} aria-hidden="true" />;
}

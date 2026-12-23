import { useEffect, useRef, useState } from "preact/hooks";

/** [x, y, width], where width is a share of the brush size. */
export type Dab = [number, number, number];

// A small seeded noise, so that the same line is always painted the same way.
const TABLE = (() => {
  let s = 1337;
  return Float32Array.from({ length: 4096 }, () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296));
})();
export const at = (x: number, y: number) => TABLE[(((x * 73856093) ^ (y * 19349663)) >>> 0) & 4095];
export function noise(x: number, y: number): number {
  const [i, j] = [Math.floor(x), Math.floor(y)];
  const ease = (t: number) => t * t * (3 - 2 * t);
  const [u, v] = [ease(x - i), ease(y - j)];
  return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v;
}

/** Paints a path bristle by bristle. The ink runs dry towards the end. */
export function paint(g: CanvasRenderingContext2D, path: Dab[], size: number, color: string, dry = 0.6, bristles = 90) {
  const last = path.length - 1;
  if (last < 1) return;
  const normal = path.map((_, i) => {
    const [a, b] = [path[Math.max(0, i - 2)], path[Math.min(last, i + 2)]];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const m = Math.hypot(dx, dy) || 1;
    return [-dy / m, dx / m];
  });
  g.strokeStyle = color;
  g.lineCap = "round";
  for (let k = 0; k < bristles; k++) {
    const across = (k / (bristles - 1)) * 2 - 1 + (at(k, 7) - 0.5) * 0.04;
    const load = 0.55 + 0.45 * at(k, 3);
    g.globalAlpha = 0.72 + 0.28 * load;
    let down = false;
    g.lineWidth = (size * 2 * 2.1) / bristles;
    g.beginPath();
    for (let i = 0; i <= last; i++) {
      const t = i / last;
      const ink = noise(k * 0.9, t * 5) * 0.7 + noise(k * 0.35, t * 26 + 90) * 0.3;
      const need = dry * (0.1 + 0.9 * t ** 1.6) * (0.65 + 0.5 * Math.abs(across)) * load;
      const w = size * path[i][2] * across;
      const [x, y] = [path[i][0] + normal[i][0] * w, path[i][1] + normal[i][1] * w];
      if (ink < need + 0.02) { down = false; continue; }
      if (down) g.lineTo(x, y);
      else g.moveTo(x, y);
      down = true;
    }
    g.stroke();
  }
  g.globalAlpha = 1;
}

export function splatter(g: CanvasRenderingContext2D, path: Dab[], size: number, color: string, drops: number) {
  g.fillStyle = color;
  for (let i = 0; i < drops; i++) {
    const p = path[Math.floor(at(i, 11) * path.length)];
    const y = p[1] + (at(i, 13) - 0.5) * size * 5;
    const r = 0.5 + at(i, 14) ** 2 * size * 0.16;
    // Leave out drops that the edge would cut in half.
    if (y < r || (y + r) * g.getTransform().d > g.canvas.height) continue;
    g.beginPath();
    g.arc(p[0] + (at(i, 12) - 0.5) * size * 5.5, y, r, 0, 7);
    g.fill();
  }
}

/** The size of an element, kept up to date. */
export function useSize<T extends HTMLElement>(fallback: { w: number; h: number }) {
  const ref = useRef<T>(null);
  const [size, setSize] = useState(fallback);
  useEffect(() => {
    const seen = new ResizeObserver(([e]) => setSize({ w: Math.round(e.contentRect.width), h: Math.round(e.contentRect.height) }));
    seen.observe(ref.current!);
    return () => seen.disconnect();
  }, []);
  return [ref, size] as const;
}

/** Averages a long series into `count` points, always keeping the first and last. */
export function thin(points: [number, number][], count: number): [number, number][] {
  if (points.length <= count) return points;
  const inner = points.slice(1, -1);
  const per = inner.length / (count - 2);
  const mean = (list: [number, number][], n: 0 | 1) => list.reduce((a, p) => a + p[n], 0) / list.length;
  return [
    points[0],
    ...Array.from({ length: count - 2 }, (_, i): [number, number] => {
      const group = inner.slice(Math.floor(i * per), Math.max(Math.floor(i * per) + 1, Math.floor((i + 1) * per)));
      return [mean(group, 0), mean(group, 1)];
    }),
    points[points.length - 1],
  ];
}

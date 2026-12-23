import { useEffect, useRef, useState } from "preact/hooks";
import { paint, splatter, type Dab } from "./brush.tsx";
import { SEAL } from "./seal.ts";

export interface Win { profit: string; bet: string; result: string; link: string }

const W = 1080;
const H = 1350;
const [FIELD, INK, WHITE] = ["#9d86ff", "#140d0b", "#ffffff"];
const SERIF = '"Shippori Mincho B1", serif';
const SANS = '"Zen Kaku Gothic New", sans-serif';

async function draw(canvas: HTMLCanvasElement, win: Win) {
  await Promise.all([document.fonts.load(`800 100px ${SERIF}`), document.fonts.load(`700 40px ${SANS}`)]).catch(() => {});
  const g = canvas.getContext("2d")!;
  g.fillStyle = FIELD;
  g.fillRect(0, 0, W, H);

  const [cx, cy, radius] = [W / 2, 500, 300];
  const ring = Array.from({ length: 421 }, (_, i): Dab => {
    const t = i / 420;
    const a = 2.2 + t * 5.75;
    const r = radius + Math.sin(t * 5) * 12 - t * 22;
    return [cx + Math.cos(a) * r, cy + Math.sin(a) * r * 0.97, 0.55 + 0.6 * Math.sin(Math.min(1, t * 1.15) * 2.6)];
  });
  paint(g, ring, 50, INK, 0.72, 220);
  splatter(g, ring, 44, INK, 46);

  g.save();
  g.translate(cx, cy);
  g.rotate(-0.12);
  g.fillStyle = WHITE;
  g.beginPath();
  g.roundRect(-126, -126, 252, 252, 24);
  g.fill();
  g.scale(2.5, 2.5);
  g.translate(-50, -50);
  g.fillStyle = FIELD;
  g.fill(new Path2D(SEAL));
  g.restore();

  g.fillStyle = INK;
  g.font = `800 60px ${SERIF}`;
  g.fillText("Ink Duets", 76, 124);
  let size = 190;
  do g.font = `800 ${size}px ${SERIF}`; while (g.measureText(win.profit).width > W - 152 && (size -= 6) > 60);
  g.fillText(win.profit, 70, 1130);
  g.font = `700 40px ${SANS}`;
  g.fillText(win.bet, 76, 1270);
  g.textAlign = "right";
  g.fillText(win.result, W - 76, 1270);
  g.textAlign = "left";
}

/** A picture of the win, to save or post. */
export function WinCard({ win }: { win: Win }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [note, setNote] = useState("");
  useEffect(() => void draw(canvas.current!, win), [JSON.stringify(win)]);
  const save = () => canvas.current!.toBlob((blob) => {
    if (!blob) return setNote("The picture could not be saved. Try again.");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "ink-duets-win.png";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    setNote("Saved. Add the picture to your post.");
  }, "image/png");
  const post = `https://x.com/intent/post?${new URLSearchParams({ text: `${win.profit} on ${win.bet}. One stroke.`, url: win.link })}`;
  return (
    <section class="win-card">
      <canvas ref={canvas} width={W} height={H} role="img" aria-label={`Win card. ${win.profit}. ${win.bet}. ${win.result}.`} />
      <div class="win-actions">
        <button class="solid" type="button" onClick={save}>Save the picture</button>
        <a class="quiet" href={post} target="_blank" rel="noopener">Post on X</a>
      </div>
      <p class="fine" role="status">{note}</p>
    </section>
  );
}

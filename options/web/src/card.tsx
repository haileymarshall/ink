import { useEffect, useRef, useState } from "preact/hooks";

export interface Win { profit: string; headline: string; bet: string; result: string; link: string }

const W = 1080;
const H = 1350;
const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

async function draw(canvas: HTMLCanvasElement, win: Win) {
  await document.fonts.ready;
  const g = canvas.getContext("2d")!;
  const font = css("--font");
  g.fillStyle = css("--bg");
  g.fillRect(0, 0, W, H);
  g.fillStyle = css("--text");
  g.font = `650 52px ${font}`;
  g.fillText("Ink Options", 80, 132);
  g.fillStyle = css("--dim");
  g.font = `400 52px ${font}`;
  g.fillText(win.headline, 80, 620);
  g.fillStyle = css("--up-text");
  let size = 220;
  do g.font = `650 ${size}px ${font}`; while (g.measureText(win.profit).width > W - 160 && (size -= 8) > 60);
  g.fillText(win.profit, 74, 620 + size);
  g.fillStyle = css("--line");
  g.fillRect(80, 1160, W - 160, 2);
  g.fillStyle = css("--text");
  g.font = `400 42px ${font}`;
  g.fillText(win.bet, 80, 1240);
  g.textAlign = "right";
  g.fillText(win.result, W - 80, 1240);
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
    a.download = "ink-options-win.png";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    setNote("Saved. Add the picture to your post.");
  }, "image/png");
  const post = `https://x.com/intent/post?${new URLSearchParams({ text: `${win.headline} ${win.profit} on ${win.bet} with Ink Options.`, url: win.link })}`;
  return (
    <section class="win-card">
      <canvas ref={canvas} width={W} height={H} role="img" aria-label={`Win card. ${win.headline} ${win.profit}. ${win.bet}. ${win.result}.`} />
      <div class="win-actions">
        <button class="solid" type="button" onClick={save}>Save the picture</button>
        <a class="quiet" href={post} target="_blank" rel="noopener">Post on X</a>
      </div>
      <p class="fine" role="status">{note}</p>
    </section>
  );
}

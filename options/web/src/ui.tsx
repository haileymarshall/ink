import type { ComponentChildren } from "preact";
import type { Market } from "./api.ts";
import { percent } from "./format.ts";
import { SEAL } from "./seal.ts";

/** The app's stamp: 墨, "ink". Drawn as a path so no Japanese font has to load. */
export function Seal({ size, class: c = "" }: { size: number; class?: string }) {
  return <svg class={`seal ${c}`} width={size} height={size} viewBox="0 0 100 100" aria-hidden="true"><rect x="2.5" y="2.5" width="95" height="95" rx="11" /><path d={SEAL} /></svg>;
}

export function Page({ title, lead, children, class: c = "" }: { title: string; lead?: ComponentChildren; children: ComponentChildren; class?: string }) {
  return (
    <main class={`page ${c}`}>
      <div class="page-head"><h1>{title}</h1>{lead && <p class="lead">{lead}</p>}</div>
      {children}
    </main>
  );
}

export const Panel = ({ children, class: c = "" }: { children: ComponentChildren; class?: string }) => <section class={`panel ${c}`}>{children}</section>;
export const Nado = ({ children }: { children: ComponentChildren }) => <a class="nado" href="https://nado.xyz" target="_blank" rel="noopener">{children}</a>;
export const Move = ({ value, digits }: { value: number; digits?: number }) => <span class={value >= 0 ? "up" : "down"}>{percent(value, digits)}</span>;

export function Tile({ label, value, note }: { label: string; value: ComponentChildren; note?: ComponentChildren }) {
  return <div class="tile"><span>{label}</span><b>{value}</b>{note && <small>{note}</small>}</div>;
}

/** Buttons of which exactly one is on. */
export function Tabs<T extends string | number>({ label, items, value, set, class: c = "tabs" }: { label: string; items: readonly (readonly [T, ComponentChildren])[]; value: T; set: (v: T) => void; class?: string }) {
  return (
    <div class={c} role="group" aria-label={label}>
      {items.map(([id, text]) => <button key={id} type="button" aria-pressed={value === id} onClick={() => set(id)}>{text}</button>)}
    </div>
  );
}

/** Says "protected" only when the position held is close to the one wanted. */
export function Protection({ market: m, brief }: { market: Market; brief?: boolean }) {
  if (!m.sold && !m.position) return <>Nothing sold</>;
  if (m.hedgeError) return <span class="down" title={m.hedgeError}>{brief ? "Waiting" : m.hedgeError}</span>;
  if (m.sold && !m.position) return <span class="down">Not hedged yet</span>;
  return Math.abs(m.target - m.position) <= 0.25 * Math.abs(m.target) ? <span class="up">Hedged</span> : <>Partly hedged</>;
}

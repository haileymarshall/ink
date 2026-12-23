import type { ComponentChildren } from "preact";
import { SEAL } from "./seal.ts";

/** The app's stamp: 墨, "ink". Drawn as a path so no Japanese font has to load. */
export function Seal({ size, class: c = "" }: { size: number; class?: string }) {
  return <svg class={`seal ${c}`} width={size} height={size} viewBox="0 0 100 100" aria-hidden="true"><rect x="2.5" y="2.5" width="95" height="95" rx="11" /><path d={SEAL} /></svg>;
}

/** A page with its title on the coloured ground and its content on paper. */
export function Page({ title, lead, children, class: c = "" }: { title: string; lead?: ComponentChildren; children: ComponentChildren; class?: string }) {
  return (
    <main class={c}>
      <div class="banner"><h1>{title}</h1>{lead && <p class="lead">{lead}</p>}</div>
      <div class="paper"><div class="page">{children}</div></div>
    </main>
  );
}

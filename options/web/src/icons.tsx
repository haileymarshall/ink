/** Line icons on a 24 by 24 grid. */
const PATHS = {
  trade: "M7 4v3M7 15v5M5 7h4v8H5zM17 4v5M17 17v3M15 9h4v8h-4z",
  challenges: "M4 4l11 11M4 4v4M4 4h4M13 17l4-4M15 15l5 5M20 4L9 15M20 4v4M20 4h-4M11 17l-4-4M9 15l-5 5",
  portfolio: "M4 7h15v13H4zM4 7l11-3v3M15 13.5h4",
  history: "M4 5v4h4M4.5 9a8 8 0 1 1-.5 4M12 8v4.5l3 2",
  markets: "M4 20V10M10 20V4M16 20v-8M22 20H2",
  reserve: "M3 9l9-5 9 5zM5 20h14M6 9v8M10 9v8M14 9v8M18 9v8",
  how: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18M9.6 9.5a2.5 2.5 0 1 1 3.4 2.3c-.7.3-1 .8-1 1.6M12 16.6v.1",
  out: "M8 16L17 7M9 7h8v8",
  up: "M12 20V5M6 11l6-6 6 6",
  down: "M12 4v15M6 13l6 6 6-6",
  wallet: "M4 6h14v3M4 6v13h16V9H4M16 14h.1",
  contract: "M6 3h9l4 4v14H6zM9 12h7M9 16h7",
} as const;
export type IconName = keyof typeof PATHS;
export const Icon = ({ name, size = 18 }: { name: IconName; size?: number }) => (
  <svg class="icon" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true"><path d={PATHS[name]} /></svg>
);

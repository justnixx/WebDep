import type { ReactNode } from "react";

/** Small line icons, same shapes as the panel's (24 x 24). */
const ICONS = {
  home: "M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z",
  globe: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20M12 2a15 15 0 0 0 0 20 15 15 0 0 0 0-20M2 12h20",
  terminal: "M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3M7.5 9.5 10 12l-2.5 2.5M12.5 15h4",
  game: "M6 11h4M8 9v4M15 12h.01M18 10h.01M7 5h10a4 4 0 0 1 4 4l1 7a3 3 0 0 1-5 2l-2-2H9l-2 2a3 3 0 0 1-5-2l1-7a4 4 0 0 1 4-4",
  database: "M3 5a9 3 0 1 0 18 0a9 3 0 1 0-18 0M21 12c0 1.7-4 3-9 3s-9-1.3-9-3M3 5v14c0 1.7 4 3 9 3s9-1.3 9-3V5",
  pulse: "M22 12h-4l-3 9L9 3l-3 9H2",
  shield: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10zM9 12l2 2 4-4",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14M20 20l-4-4",
  rocket: "M5 15c-1.5 1.5-2 5-2 6 1 0 4.5-.5 6-2M9 15l-3-3c2-6 6-9 15-9 0 9-3 13-9 15zM15 9h.01",
  folder: "M3 6a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z",
  box: "M21 8l-9-5-9 5v8l9 5 9-5zM3 8l9 5 9-5M12 13v8",
  check: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20M8 12l3 3 5-6",
  user: "M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8M4 21c0-4 4-6 8-6s8 2 8 6",
  gear: "M4 7h10M18 7h2M4 17h2M10 17h10M16 4v6M8 14v6",
  gauge: "M4 18a9 9 0 1 1 16 0M12 14l4-5",
  lock: "M6 11h12v9H6zM8 11V7a4 4 0 0 1 8 0v4",
  power: "M12 3v9M6.3 7a8 8 0 1 0 11.4 0",
  restart: "M21 12a9 9 0 1 1-2.6-6.4L21 8M21 3v5h-5",
  undo: "M4 9h11a5 5 0 0 1 0 10h-4M8 5 4 9l4 4",
  download: "M12 4v11M7 11l5 5 5-5M5 20h14",
} as const;
export type IconName = keyof typeof ICONS;

export function Icon({ name, className = "size-4" }: { name: IconName; className?: string }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="24" height="24" className={`shrink-0 ${className}`} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={ICONS[name]} /></svg>;
}

/** What every screen gets: how far its part of the scroll is, 0 to 1. Nothing in the screens runs by itself. */
export interface ScreenProps {
  p: number;
}

export const clamp = (value: number) => Math.min(1, Math.max(0, value));

/** Progress of item `i` out of `count`, when they follow each other with some overlap. All are done at p = 1. */
export const turn = (p: number, i: number, count: number, overlap = 1.5) => clamp((p * (count + overlap) - i) / (1 + overlap));

/** Drops a card in as `share` goes from 0 to 1. */
export const dropIn = (share: number) => ({ opacity: clamp(share * 2), transform: `translateY(${(1 - share) * 46}px)` });

export function Dot({ color = "#3fce72" }: { color?: string }) {
  return <i className="inline-block size-2 shrink-0 rounded-full" style={{ background: color }} />;
}

export function Badge({ children, good = true }: { children: ReactNode; good?: boolean }) {
  return <span className={`rounded-full border px-2.5 py-1 text-xs font-semibold whitespace-nowrap ${good ? "border-[#3fce72]/35 bg-[#3fce72]/12 text-[#6fe09a]" : "border-white/12 bg-white/5 text-panel-muted"}`}>{children}</span>;
}

/** A card washed with the colour of its app, like the panel's. */
export function Card({ tone, className = "", children }: { tone?: string; className?: string; children: ReactNode }) {
  return (
    <div className={`relative overflow-hidden rounded-[18px] border border-white/8 bg-panel-card ${className}`} style={tone ? { backgroundImage: `linear-gradient(180deg, color-mix(in srgb, ${tone} 24%, transparent), transparent 105px)` } : undefined}>
      {children}
    </div>
  );
}

export function Title({ eyebrow, children, action }: { eyebrow: string; children: ReactNode; action?: string }) {
  return (
    <div className="mb-4 flex items-end justify-between gap-4">
      <div>
        <p className="text-xs font-semibold tracking-[0.12em] text-panel-muted uppercase">{eyebrow}</p>
        <p className="font-display text-[2.4rem] leading-none tracking-wide uppercase">{children}</p>
      </div>
      {action ? <span className="rounded-lg bg-panel-text px-4 py-2.5 text-sm font-bold whitespace-nowrap text-panel">{action}</span> : null}
    </div>
  );
}

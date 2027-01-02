import { useRef, useState, type ComponentType } from "react";
import PanelWindow from "@/components/panel/PanelWindow";
import { clamp, type ScreenProps } from "@/components/panel/kit";
import { BackupsScreen, DatabasesScreen, DeployScreen, LogsScreen, UptimeScreen, WebsitesScreen } from "@/components/panel/screens";
import SectionHead from "@/components/sketch/SectionHead";
import { Arrow, TornEdge } from "@/components/sketch/Sketch";
import { PaperClip, Tape } from "@/components/sketch/Stationery";
import useBuildOnScroll from "@/hooks/useBuildOnScroll";
import useScene from "@/hooks/useScene";
import useReducedMotion from "@/hooks/useReducedMotion";
import { sceneLength } from "@/lib/gsap";

const FEATURES: { name: string; page: string; text: string; note: string; color: string; Screen: ComponentType<ScreenProps> }[] = [
  { name: "Websites", page: "Websites", text: "Status, domain, CPU, memory and disk of every site on one page. Restart it or open its logs right from the card.", note: "all live", color: "#1f4bff", Screen: WebsitesScreen },
  { name: "Deploys", page: "Websites", text: "Push your code and watch seven live stages. If the health check fails, the old version stays up.", note: "no downtime drama", color: "#0f9d58", Screen: DeployScreen },
  { name: "Logs", page: "Websites", text: "Read them as they happen. Search, filter by level or download. Services and games also have a console to type in.", note: "no SSH needed", color: "#ff7a1a", Screen: LogsScreen },
  { name: "Databases", page: "Databases", text: "PostgreSQL, MySQL / MariaDB and Redis / Valkey in a few clicks. You decide who can reach each one.", note: "private by default", color: "#8b5cff", Screen: DatabasesScreen },
  { name: "Backups", page: "Websites", text: "Put any app or database on a schedule. Lock the copies that matter, restore or download them when you need to.", note: "sleep well", color: "#e0a800", Screen: BackupsScreen },
  { name: "Uptime", page: "Uptime", text: "Every app, database and server is checked once a minute, with 24 hours, 7 days and 30 days of history.", note: "know it first", color: "#f0392b", Screen: UptimeScreen },
];

export default function Tour({ onOpenDemo }: { onOpenDemo: () => void }) {
  const root = useRef<HTMLElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  /** Whole part: the open page. The rest: how far its own scroll is. */
  const [at, setAt] = useState(reduced ? 0.999 : 0);
  useBuildOnScroll(root);

  useScene(track, (q) => setAt(Math.min(FEATURES.length - 0.001, q * FEATURES.length)));

  const show = (index: number) => {
    const el = track.current;
    if (reduced || !el) return setAt(index + 0.999);
    const top = el.getBoundingClientRect().top + window.scrollY;
    window.scrollTo(0, top + ((index + 0.9) / FEATURES.length) * sceneLength(el));
  };

  const open = Math.floor(at);
  const own = at - open;
  const feature = FEATURES[open];
  // A page comes in, plays, and is complete for the last third of its scroll.
  const arrive = reduced || open === 0 ? 1 : clamp(own / 0.07);
  const p = reduced ? 1 : clamp((own - 0.05) / 0.65);
  return (
    <section ref={root} id="panel" aria-labelledby="panel-title" className="paper-graph relative">
      <TornEdge color="var(--page)" seed={4} />
      <div className="mx-auto max-w-[92rem] px-5 pt-24 md:px-10 md:pt-28">
        <SectionHead id="panel-title" note="this is the panel" lines={["Everything you run,", "on one screen."]} underline="var(--color-orange)" />
      </div>

      <div ref={track} className="relative motion-safe:h-[690svh] motion-safe:md:h-[810svh]">
        <div className="flex items-center overflow-hidden py-14 motion-safe:sticky motion-safe:top-0 motion-safe:h-svh motion-safe:pt-20 motion-safe:pb-4">
          <div className="mx-auto grid w-full max-w-[92rem] grid-cols-[minmax(0,1fr)] items-center gap-5 px-5 md:px-10 lg:grid-cols-[17rem_minmax(0,1fr)] lg:gap-12">
            <div>
              <div role="group" aria-label="Panel pages" className="flex flex-wrap gap-x-4 lg:block">
                {FEATURES.map((item, i) => (
                  <button key={item.name} type="button" aria-pressed={i === open} onClick={() => show(i)} className={`headline block min-h-9 origin-left py-1 text-left text-2xl transition-[opacity,scale] duration-300 lg:min-h-12 lg:text-[2.6rem] ${i === open ? "lg:scale-108" : "opacity-35 hover:opacity-70"}`}>
                    <span className="relative">{item.name}<i aria-hidden="true" className="absolute -inset-x-1 bottom-0 -z-10 h-[0.42em] origin-left -rotate-1 transition-transform duration-500" style={{ background: item.color, opacity: 0.45, transform: `scaleX(${i === open ? 1 : 0})` }} /></span>
                  </button>
                ))}
              </div>
              <p aria-live="polite" className="mt-3 min-h-24 max-w-[38ch] text-base leading-relaxed lg:mt-6 lg:min-h-40 lg:text-lg">{feature.text}</p>
              <button type="button" onClick={onOpenDemo} className="link min-h-11 font-semibold max-lg:hidden">Click around the live demo</button>
            </div>

            <div className="relative mx-auto w-full" style={{ maxWidth: "min(100%, calc((100svh - 9rem) * 1.5))" }}>
              <div className="sheet relative -rotate-[0.5deg] p-2 md:p-3.5">
                <Tape className="-top-3 -left-7 -rotate-[38deg] max-md:hidden" />
                <PaperClip className="absolute -top-6 right-10 z-20 w-7 max-md:hidden" color="#f0392b" />
                <PanelWindow open={feature.page} label={`The ${feature.name} page of the panel. ${feature.text}`}>
                  <div key={feature.name} style={{ opacity: arrive, transform: `translateY(${(1 - arrive) * 40}px)` }}>
                    <feature.Screen p={p} />
                  </div>
                </PanelWindow>
              </div>
              <p aria-hidden="true" className="pointer-events-none absolute right-6 -bottom-12 hidden items-end gap-2 md:flex" style={{ color: feature.color }}>
                <Arrow kind="curl" className="h-10 w-14 -scale-y-100" /><span className="hand text-3xl">{feature.note}</span>
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

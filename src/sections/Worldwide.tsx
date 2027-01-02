import { Suspense, lazy, useEffect, useRef, useState } from "react";
import SealedPipe from "@/components/SealedPipe";
import SectionHead from "@/components/sketch/SectionHead";
import { TornEdge } from "@/components/sketch/Sketch";
import { SERVERS, TRANSFERS } from "@/data/servers";
import useBuildOnScroll from "@/hooks/useBuildOnScroll";
import useScene from "@/hooks/useScene";
import useReducedMotion from "@/hooks/useReducedMotion";

// The map and its maths are only fetched when this section is needed.
const Globe = lazy(() => import("@/components/Globe"));

const STEPS = [
  { title: "One login for all", text: "Every server, app and database in one place, wherever they are." },
  { title: "Join with one command", text: "Paste it on a new server and it shows up in the panel by itself." },
  { title: "A private network", text: "Servers talk over encrypted WireGuard links. Move an app from one to another, straight across." },
];
const SHARING_AT = 0.62;

export default function Worldwide() {
  const root = useRef<HTMLElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const globe = useRef({ servers: 1, sharing: false });
  const [scrolled, setScrolled] = useState({ servers: 1, sharing: false });
  const [latest, setLatest] = useState(2);
  useBuildOnScroll(root);

  useScene(
    track,
    (q) => {
      const progress = Math.min(1, q);
      const servers = 1 + Math.min(SERVERS.length - 1, Math.max(0, Math.floor(((progress - 0.12) / (SHARING_AT - 0.16)) * (SERVERS.length - 1)) + (progress > 0.12 ? 1 : 0)));
      const next = { servers, sharing: progress >= SHARING_AT };
      globe.current = next;
      setScrolled((old) => (old.servers === next.servers && old.sharing === next.sharing ? old : next));
    },
    "top 30%",
  );

  const { servers, sharing } = reduced ? { servers: SERVERS.length, sharing: true } : scrolled;
  useEffect(() => {
    if (reduced) globe.current = { servers: SERVERS.length, sharing: true };
  }, [reduced]);

  // The list of transfers moves on while files are flying.
  useEffect(() => {
    if (!sharing || reduced) return;
    const timer = window.setInterval(() => setLatest((i) => i + 1), 1700);
    return () => window.clearInterval(timer);
  }, [sharing, reduced]);

  const step = sharing ? 2 : servers > 1 ? 1 : 0;
  return (
    <section ref={root} id="worldwide" aria-labelledby="worldwide-title" className="paper-dots relative">
      <TornEdge color="var(--color-paper)" seed={33} />
      <div className="mx-auto max-w-[88rem] px-5 pt-24 md:px-10 md:pt-28">
        <SectionHead id="worldwide-title" note="many servers" lines={["One panel.", "The whole world."]} underline="var(--color-green)" />
      </div>

      <div ref={track} className="relative motion-safe:h-[360svh] motion-safe:md:h-[395svh]">
        <div className="flex items-center overflow-hidden py-14 motion-safe:sticky motion-safe:top-0 motion-safe:h-svh motion-safe:pt-20 motion-safe:pb-4">
          <div className="mx-auto grid w-full max-w-[88rem] grid-cols-[minmax(0,1fr)] items-center gap-4 px-5 md:px-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(0,1fr)] lg:gap-4">
            <ol className="lg:space-y-8">
              {STEPS.map((item, i) => (
                <li key={item.title} aria-current={!reduced && i === step ? "step" : undefined} className={`transition-opacity duration-300 ${reduced || i === step ? "" : "opacity-35 max-lg:hidden"}`}>
                  <h3 className="headline text-2xl md:text-4xl">{item.title}</h3>
                  <p className="mt-2 max-w-[34ch] text-base leading-relaxed max-lg:min-h-[5rem] md:text-lg">{item.text}</p>
                </li>
              ))}
            </ol>

            <div className="mx-auto w-full max-w-[min(42rem,48svh)] lg:max-w-[min(44rem,82svh)]">
              <Suspense fallback={<div className="aspect-square" />}><Globe state={globe} /></Suspense>
            </div>

            <div className="overflow-hidden rounded-2xl border border-white/12 bg-panel-card p-4 text-panel-text shadow-[0_24px_40px_-18px_rgb(0_0_0/0.6)] md:p-5" style={{ backgroundImage: "linear-gradient(180deg, rgb(255 138 61 / .26), transparent 110px)" }}>
              <p className="flex items-baseline justify-between font-display text-2xl tracking-wide uppercase md:text-3xl">Servers <span className="font-sans text-sm tracking-normal text-panel-muted normal-case">{servers} of {servers} online</span></p>
              <ul className="mt-2 max-lg:hidden">
                {SERVERS.map((server, i) => (
                  <li key={server.name} className={`flex items-center gap-2.5 border-t border-white/8 py-1.5 transition-opacity duration-300 ${i < servers ? "" : "opacity-20"}`}>
                    <i className={`size-2 rounded-full ${i < servers ? "bg-[#3fce72]" : "bg-[#8d8f95]"}`} />
                    <span className="font-semibold">{server.name}</span>
                    <span className="ml-auto text-sm text-panel-muted">{i ? (i < servers ? "online" : "") : "runs the panel"}</span>
                  </li>
                ))}
              </ul>
              <div className="mt-2 rounded-lg bg-[#0b0c0e] px-3 py-2 font-mono text-xs leading-5 lg:min-h-[6.25rem]">
                {sharing ? (
                  <ul>
                    {[0, 1, 2].map((back) => {
                      const { from, to, file } = TRANSFERS[(latest + 10 - back) % TRANSFERS.length];
                      return (
                        <li key={latest - back} className={`truncate ${back ? "text-white/55" : "text-[#8fe3a4]"} ${back > 1 ? "max-lg:hidden" : ""}`}>
                          <svg aria-label="encrypted" viewBox="0 0 16 16" className="mr-1.5 inline h-3 align-[-1px]" fill="currentColor"><path d="M4 7V5a4 4 0 0 1 8 0v2h1v8H3V7zm2 0h4V5a2 2 0 0 0-4 0z" /></svg>
                          {SERVERS[from].name} → {SERVERS[to].name} <span className="max-lg:hidden"><br /><span className="ml-[1.1rem] text-white/45">{file}</span></span>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="text-white/55">{servers > 1 ? `${SERVERS[servers - 1].name} connected` : "Waiting for a second server"}</p>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="mx-auto max-w-[80rem] px-5 pt-8 pb-32 md:px-10 md:pb-44">
        <div data-scene="" className="grid items-center gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,2.3fr)] lg:gap-14">
          <div data-ink="">
            <h3 className="headline text-4xl md:text-5xl">Nosy? Good luck.</h3>
            <p className="mt-4 max-w-[38ch] text-lg leading-relaxed">Everything between your servers is encrypted. The file is whole at both ends and nonsense on the way.</p>
          </div>
          <div data-paste="right" className="max-md:-mx-2"><SealedPipe /></div>
        </div>
      </div>
    </section>
  );
}

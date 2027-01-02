import { useRef, useState } from "react";
import Gamer, { type Look } from "@/components/Gamer";
import { Icon, type IconName } from "@/components/panel/kit";
import SectionHead from "@/components/sketch/SectionHead";
import { TornEdge } from "@/components/sketch/Sketch";
import useBuildOnScroll from "@/hooks/useBuildOnScroll";
import useScene from "@/hooks/useScene";
import useReducedMotion from "@/hooks/useReducedMotion";
import { MOTION_OK, SCENE_END, SMOOTH, gsap, useGSAP } from "@/lib/gsap";

const MIA: Look = { name: "Mia", skin: "#f2c6a0", shirt: "#f0392b", hair: "#d9772b", style: "bun" };

/** Permissions as the panel names them. `turn` is when the admin switches it on. */
const POWERS: { name: string; icon: IconName; turn?: number; color: string }[] = [
  { name: "View logs", icon: "terminal", turn: 0.1, color: "#4d8dff" },
  { name: "Read files", icon: "folder", turn: 0.22, color: "#ffc917" },
  { name: "Edit files", icon: "gear", color: "#8b5cff" },
  { name: "Deploy", icon: "rocket", turn: 0.34, color: "#ff7a1a" },
  { name: "Start, stop, restart", icon: "power", turn: 0.46, color: "#0f9d58" },
  { name: "Env variables", icon: "database", color: "#14c8a6" },
  { name: "Domains and SSL", icon: "globe", color: "#ff5cc8" },
  { name: "Delete app", icon: "box", color: "#f0392b" },
];
const FLY = 0.07;
const TRY_AT = 0.66;

function Locker({ power }: { power: (typeof POWERS)[number] }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 150 190" className="block w-full overflow-visible">
      <rect x="5" y="5" width="140" height="180" rx="6" fill="#2c3040" stroke={"#23262e"} strokeWidth="4" />
      {/* Inside: what the key gives */}
      <g style={{ color: power.color }} transform="translate(46 44) scale(2.7)"><Icon name={power.icon} className="size-6" /></g>
      <text x="82" y="150" textAnchor="middle" fontFamily="var(--font-sans)" fontWeight="700" fontSize={power.name.length > 14 ? 11 : 14} fill="#fff">{power.name}</text>
      <g data-door={power.name}>
        <rect x="5" y="5" width="140" height="180" rx="6" fill={power.color} stroke="#23262e" strokeWidth="4" />
        <path d="M42 26h66M42 38h66M42 50h66" stroke="#23262e" strokeWidth="5" strokeLinecap="round" opacity=".45" />
        <rect x="16" y="140" width="118" height="30" rx="3" fill="#fffdf7" stroke="#23262e" strokeWidth="3" />
        <text x="75" y="160" textAnchor="middle" fontFamily="var(--font-sans)" fontWeight="800" fontSize={power.name.length > 14 ? 11.5 : 14} fill="#23262e">{power.name}</text>
        <g data-lock={power.name}><path d="M62 92V80a13 13 0 0 1 26 0v12" fill="none" stroke="#23262e" strokeWidth="6" /><rect x="54" y="90" width="42" height="34" rx="6" fill="#ffc917" stroke="#23262e" strokeWidth="4" /><circle cx="75" cy="104" r="5" fill="#23262e" /><path d="M75 106v9" stroke="#23262e" strokeWidth="5" strokeLinecap="round" /></g>
      </g>
    </svg>
  );
}

export default function Access() {
  const root = useRef<HTMLElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const [progress, setProgress] = useState(0);
  useBuildOnScroll(root);

  useScene(track, () => {});

  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add(MOTION_OK, () => {
        const find = (selector: string) => root.current!.querySelector<HTMLElement>(selector)!;
        const stage = find("[data-stage]");
        /** The middle of an element as a share of the stage, for the keys to fly between. */
        const spot = (selector: string) => {
          const [box, area] = [find(selector).getBoundingClientRect(), stage.getBoundingClientRect()];
          return { left: `${((box.left + box.width / 2 - area.left) / area.width) * 100}%`, top: `${((box.top + box.height / 2 - area.top) / area.height) * 100}%` };
        };
        const tl = gsap.timeline({
          defaults: { ease: "none" },
          scrollTrigger: { trigger: track.current, start: "top top", end: SCENE_END, scrub: SMOOTH },
          onUpdate: () => setProgress(Math.round(tl.progress() * 400) / 400),
        });
        POWERS.forEach((power, i) => {
          if (power.turn === undefined) return;
          const key = `[data-key="${i}"]`;
          tl.fromTo(key, { ...spot(`[data-switch="${i}"]`), rotation: -80 }, { ...spot(`[data-lock="${power.name}"]`), rotation: 0, duration: FLY, ease: "power1.inOut" }, power.turn)
            .fromTo(key, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.008 }, power.turn)
            .to(key, { rotation: 90, duration: 0.012 }, power.turn + FLY)
            .to(key, { autoAlpha: 0, duration: 0.01 }, power.turn + FLY + 0.015)
            .to(`[data-lock="${power.name}"]`, { y: 90, rotation: 40, autoAlpha: 0, duration: 0.025 }, power.turn + FLY + 0.012)
            .to(`[data-door="${power.name}"]`, { scaleX: 0.13, transformOrigin: "0% 50%", duration: 0.04, ease: "power2.out" }, power.turn + FLY + 0.02);
        });
        tl.to("[data-locker='Delete app']", { keyframes: { x: [0, -8, 8, -7, 7, -4, 4, 0] }, duration: 0.06 }, TRY_AT)
          .from("[data-denied]", { scale: 2.4, rotation: 22, autoAlpha: 0, duration: 0.03, ease: "power3.in" }, TRY_AT + 0.05)
          .to({}, { duration: 0.1 }, 0.9);
      });
    },
    { scope: root },
  );

  const p = reduced ? 1 : progress;
  const given = POWERS.filter((power) => power.turn !== undefined && p >= power.turn);
  const audit = [...given.map((power) => `alex gave mia: ${power.name}`), ...(p >= 0.6 ? ["mia deployed Payments API"] : [])];

  return (
    <section ref={root} id="access" aria-labelledby="access-title" className="paper-manila relative">
      <TornEdge color="var(--manila)" seed={47} />
      <div ref={track} className="relative motion-safe:h-[360svh] motion-safe:md:h-[420svh]">
        <div className="flex items-center overflow-hidden py-14 motion-safe:sticky motion-safe:top-0 motion-safe:h-svh motion-safe:pt-20 motion-safe:pb-4">
          <div data-stage="" className="relative mx-auto grid w-full max-w-[92rem] grid-cols-[minmax(0,1fr)] items-center gap-6 px-5 md:px-10 lg:grid-cols-[21rem_minmax(0,1fr)] lg:gap-16">
            <div className="relative">
            <div className="absolute right-5 bottom-[calc(100%-1.5rem)] w-28 max-lg:hidden [@media(max-height:50rem)]:hidden"><Gamer look={{ ...MIA, laughing: p < TRY_AT && p > 0.3 }} playing={false} className="w-full" /></div>
            <div className="relative overflow-hidden rounded-2xl border border-white/12 bg-panel-card text-panel-text shadow-[0_24px_40px_-18px_rgb(0_0_0/0.6)]">
              <div className="flex items-center justify-between border-b border-white/8 p-3.5 md:p-5"><div><p className="font-display text-2xl leading-none tracking-wide uppercase md:text-3xl">Mia&rsquo;s access</p><p className="mt-1 text-sm text-panel-muted">Payments API</p></div><span className="rounded-full border border-white/12 px-3 py-1 text-sm font-semibold whitespace-nowrap">{given.length} of {POWERS.length}</span></div>
              <ul className="grid grid-cols-2 gap-x-4 p-3.5 md:p-5 lg:grid-cols-1">
                {POWERS.map((power, i) => {
                  const on = given.includes(power);
                  return (
                    <li key={power.name} className="flex items-center gap-2.5 py-1 text-sm font-semibold lg:py-1.5 lg:text-base"><Icon name={power.icon} className="size-4 text-panel-muted max-md:hidden" /><span className="truncate">{power.name}</span><span className="sr-only">{on ? "allowed" : "not allowed"}</span>
                      <i data-switch={i} aria-hidden="true" className={`ml-auto block h-5 w-9 shrink-0 rounded-full p-0.5 transition-colors duration-200 ${on ? "bg-[#3fce72]" : "bg-white/15"}`}><i className={`block size-4 rounded-full bg-white transition-transform duration-200 ${on ? "translate-x-4" : ""}`} /></i>
                    </li>
                  );
                })}
              </ul>
              <div className="border-t border-white/8 bg-[#0b0c0e] px-3.5 py-2.5 md:px-5 md:py-3"><p className="text-xs font-semibold text-panel-muted">Audit log</p><ol className="mt-1 h-10 overflow-hidden font-mono text-xs leading-5 lg:h-20">{audit.slice(-4).map((line, i, all) => <li key={line} className={`truncate ${i < all.length - 2 ? "max-lg:hidden" : ""} text-[#8fe3a4]`}>{line}</li>)}</ol></div>
            </div>
            </div>

            <div className="relative max-lg:contents">
              <div className="max-lg:order-first">
                <SectionHead compact id="access-title" note="user access" lines={["Hand out keys, not the whole house."]} underline="var(--color-blue)">
                  <p>Choose what each person can do, app by app. Whatever you don&rsquo;t give stays locked.</p>
                </SectionHead>
              </div>
              <ul className="grid grid-cols-4 gap-2 md:gap-5 lg:mt-8" style={{ maxWidth: "calc((100svh - 25rem) * 1.58)" }}>
                {POWERS.map((power) => (
                  <li key={power.name} data-locker={power.name} className={`relative ${reduced && power.turn !== undefined ? "[&_[data-door]]:hidden" : ""}`}>
                    <Locker power={power} />
                    {power.name === "Delete app" ? <span data-denied="" className="absolute top-[34%] left-1/2 w-max -translate-x-1/2 -rotate-12 border-4 border-[#dd3524] bg-[#fffdf7] px-2 py-0.5 text-[#dd3524] md:px-4 md:py-1"><span className="headline text-lg md:text-3xl">No way</span></span> : null}
                  </li>
                ))}
              </ul>
            </div>

            {POWERS.map((power, i) => power.turn === undefined ? null : (
              <span key={power.name} data-key={i} aria-hidden="true" className="invisible absolute z-20 size-0 motion-reduce:hidden">
                <svg viewBox="0 0 90 40" className="w-14 -translate-1/2 drop-shadow-[0_6px_5px_rgb(0_0_0/0.35)] md:w-22"><path d="M40 16h42v8h-6v8h-8v-8h-6v6h-8v-6H40z" fill={power.color} stroke="#23262e" strokeWidth="3.5" strokeLinejoin="round" /><circle cx="22" cy="20" r="16" fill={power.color} stroke="#23262e" strokeWidth="3.5" /><circle cx="18" cy="20" r="5.5" fill="#fffdf7" stroke="#23262e" strokeWidth="3" /></svg>
              </span>
            ))}
          </div>
        </div>
      </div>
      <div className="h-16 md:h-28" />
    </section>
  );
}

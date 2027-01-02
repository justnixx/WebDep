import { useRef, useState, type ReactNode } from "react";
import { Dot, clamp } from "@/components/panel/kit";
import SectionHead from "@/components/sketch/SectionHead";
import { TornEdge } from "@/components/sketch/Sketch";
import useBuildOnScroll from "@/hooks/useBuildOnScroll";
import useScene from "@/hooks/useScene";
import useReducedMotion from "@/hooks/useReducedMotion";

const INK = "#23262e";
const LIMIT = 512;

/** Scroll marks. */
const AT = { grow: 0.06, full: 0.42, stop: 0.47, back: 0.57, landed: 0.66, view: 0.71, alone: 0.76, end: 0.93 };

/** How far `p` is between two marks, 0 to 1. */
const seg = (p: number, from: number, to: number) => clamp((p - from) / (to - from));

/** A ball dropped on the floor: 0 is up, 1 is down. */
function bounce(t: number) {
  if (t < 0.5) return 4 * t * t;
  if (t < 0.8) return 1 - 0.22 * (1 - ((t - 0.65) / 0.15) ** 2);
  return 1 - 0.06 * (1 - ((t - 0.9) / 0.1) ** 2);
}

function Eyes({ look = [2, 2], wild = 0 }: { look?: [number, number]; wild?: number }) {
  const size = 1 + wild * 0.18;
  return (
    <g>
      {[-17, 17].map((x) => (
        <g key={x} transform={`translate(${x} 0) scale(${size})`}>
          <ellipse rx="9.5" ry="10.5" fill="#fff" stroke={INK} strokeWidth="3" />
          <circle cx={look[0]} cy={look[1]} r={4.8 - wild * 1.8} fill={INK} /><circle cx={look[0] + 1.6} cy={look[1] - 1.8} r="1.4" fill="#fff" />
        </g>
      ))}
      <path d={`M-28 ${-16 - wild * 3}L-8 ${-16 + wild * 8}M28 ${-16 - wild * 3}L8 ${-16 + wild * 8}`} stroke={INK} strokeWidth="4" strokeLinecap="round" opacity={seg(wild, 0.15, 0.4)} />
    </g>
  );
}

const Smile = () => <path d="M-10 17q10 10 20 0" fill="none" stroke={INK} strokeWidth="3.5" strokeLinecap="round" />;

/**
 * One app in its own glass box. `bulge` pushes the glass out, `level` is how full of memory it is (0 to 1),
 * `gone` turns the box into an empty outline, which is all its neighbours can ever know of it.
 */
function GlassBox({ name, label, bulge = 0, level, gone = 0, children }: { name: string; label: string; bulge?: number; level?: number; gone?: number; children: ReactNode }) {
  const glass = `M14 24Q${14 - bulge} 154 14 284H206Q${206 + bulge} 154 206 24z`;
  const surface = 284 - (level ?? 0) * 222;
  return (
    <div className="relative">
      <svg aria-hidden="true" viewBox="0 0 220 300" className="block w-full overflow-visible">
        <path d={glass} fill="none" stroke="currentColor" strokeWidth="4" strokeDasharray="9 12" strokeLinecap="round" opacity={gone * 0.45} />
        <g opacity={1 - gone}>
          <ellipse cx="110" cy="290" rx="104" ry="9" fill="#000" opacity=".14" />
          <path d={glass} fill="#bfe8ff" opacity=".28" />
          {level === undefined ? null : (
            <>
              <path d={`M${14 - bulge * 0.4} ${surface}q24-8 48 0t48 0 48 0 48 0V284H14z`} fill={level > 0.8 ? "#f0392b" : "#ffb020"} opacity={0.22 + level * 0.2} />
              <path d="M18 62H202" stroke="#f0392b" strokeWidth="3.5" strokeDasharray="9 7" />
              <rect x="136" y="43" width="64" height="17" rx="4" fill="#f0392b" /><text x="168" y="56" textAnchor="middle" fontFamily="var(--font-sans)" fontWeight="800" fontSize="12" fill="#fff">{LIMIT} MB</text>
            </>
          )}
          {children}
          <path d={glass} fill="none" stroke="var(--color-ink)" strokeWidth="5" strokeLinejoin="round" />
          <path d="M6 24H214" stroke="var(--color-ink)" strokeWidth="9" strokeLinecap="round" />
          <path d="M32 46V150M32 166v18M46 46V92" stroke="#fff" strokeWidth="6" strokeLinecap="round" opacity=".6" />
        </g>
      </svg>
      <p style={{ opacity: 1 - gone }} className="relative mx-auto -mt-2 w-fit bg-[#fffdf7] px-1.5 py-0.5 text-center font-mono text-[0.625rem] font-medium whitespace-nowrap text-night shadow-[0_5px_9px_-5px_rgb(0_0_0/0.6)] md:px-3 md:py-1 md:text-sm">{name}<span className="sr-only">: {label}</span></p>
    </div>
  );
}

const BITS = Array.from({ length: 14 }, (_, i) => ({ turn: (i / 14) * Math.PI * 2 + (i % 3) * 0.2, far: 74 + ((i * 37) % 46), color: ["#ff7a1a", "#ffc917", "#fffdf7", "#f0392b"][i % 4] }));

/** The app that goes wild. Everything about it comes from the scroll position. */
function NightBot({ p }: { p: number }) {
  const swell = seg(p, AT.grow, AT.full) ** 1.3;
  const wild = seg(p, 0.14, 0.36);
  const wobble = Math.sin(p * 150) * 0.045 * swell;
  const burst = seg(p, AT.stop, AT.stop + 0.015);
  const reborn = p >= AT.back;
  const fall = bounce(seg(p, AT.back, AT.landed));
  const squash = reborn ? Math.sin(Math.PI * seg(p, AT.back + 0.045, AT.back + 0.06)) * 0.28 : 0;
  const dizzy = seg(p, AT.landed - 0.03, AT.landed) * (1 - seg(p, AT.view, AT.view + 0.03));
  const puff = seg(p, AT.stop, AT.back);
  const sx = reborn ? 1 + squash : (1 + swell * 0.66 + wobble) * (1 - burst);
  const sy = reborn ? 1 - squash : (1 + swell * 1.02 - wobble) * (1 - burst);
  const mad = reborn ? 0 : wild;
  // Calm it looks around, wild it shakes, and when it is alone it searches left and right.
  const searching = seg(p, AT.view, AT.alone) * (1 - seg(p, AT.end - 0.03, AT.end));
  const look: [number, number] = searching > 0 ? [Math.sin((p - AT.view) * 70) * 5 * searching, 1] : mad > 0.3 ? [Math.sin(p * 420) * 2, Math.cos(p * 380) * 2] : [Math.sin(p * 60) * 3, 2];
  const hot = `color-mix(in srgb, #f0392b ${Math.round(mad * 62)}%, #ff8426)`;
  return (
    <>
      {puff > 0 && puff < 1 ? (
        <g>
          {[[0, 0, 46], [-42, 18, 30], [42, 14, 32], [-24, -34, 30], [28, -36, 28]].map(([x, y, size]) => <circle key={`${x}`} cx={110 + x * (0.6 + puff)} cy={176 + y * (0.6 + puff)} r={size * Math.sin(Math.PI * Math.min(1, 0.25 + puff * 0.75))} fill="#fffdf7" stroke={INK} strokeWidth="3.5" opacity={1 - seg(puff, 0.6, 1)} />)}
          {BITS.map((bit, i) => <rect key={i} x="-6" y="-6" width="12" height="12" rx="2" fill={bit.color} stroke={INK} strokeWidth="2.5" opacity={1 - seg(puff, 0.7, 1)} transform={`translate(${110 + Math.cos(bit.turn) * bit.far * puff} ${176 + Math.sin(bit.turn) * bit.far * puff + puff * puff * 46}) rotate(${puff * 420 + i * 40})`} />)}
        </g>
      ) : null}
      <g transform={`translate(${110 + (mad > 0.5 && !reborn ? Math.sin(p * 900) * 3 * mad : 0)} ${282 - (reborn ? (1 - fall) * 250 : 0)}) scale(${Math.max(0.001, sx)} ${Math.max(0.001, sy)})`}>
        {/* Feet, arms, antenna */}
        <path d="M-26-4h18v8h-18zM8-4h18v8H8z" fill={INK} />
        <path d={`M-38-44Q-54 ${-40 - mad * 26}-50 ${-24 - mad * 46}M38-44Q54 ${-40 - mad * 26} 50 ${-24 - mad * 46}`} fill="none" stroke={INK} strokeWidth="9" strokeLinecap="round" />
        <path d="M0-88v-16" stroke={INK} strokeWidth="4.5" />
        <circle cy="-110" r={7.5 + (mad > 0.4 ? Math.abs(Math.sin(p * 240)) * 3 : 0)} fill={mad > 0.4 ? "#f0392b" : "#ffc917"} stroke={INK} strokeWidth="3.5" />
        {/* Body */}
        <path d="M-40-8v-46c0-24 16-36 40-36s40 12 40 36v46q0 8-8 8h-64q-8 0-8-8z" fill={hot} stroke={INK} strokeWidth="4" strokeLinejoin="round" />
        <path d="M-31-22v-32q0-16 13-22" fill="none" stroke="#fff" strokeWidth="5" strokeLinecap="round" opacity=".4" />
        <rect x="-17" y="-26" width="34" height="19" rx="5" fill={INK} /><path d="M4-22a7 7 0 1 0 4 10 8 8 0 0 1-4-10z" fill="#ffc917" />
        <g transform="translate(0 -56)"><Eyes look={look} wild={mad} />
          {mad > 0.35 ? <path d={`M-13 17q13 ${-7 * mad} 26 0l-3 ${5 + mad * 5}q-10 4-20 0z`} fill="#8d1f2b" stroke={INK} strokeWidth="3" strokeLinejoin="round" /> : dizzy > 0.2 ? <path d="M-11 19q4-5 7 0t7 0 7 0" fill="none" stroke={INK} strokeWidth="3.5" strokeLinecap="round" /> : searching > 0.3 ? <circle cy="19" r="4.5" fill={INK} /> : <Smile />}
        </g>
      </g>
      {/* Steam while it boils, stars after the fall */}
      {mad > 0.55 && burst === 0 ? [0, 1, 2, 3].map((i) => { const t = (p * 16 + i * 0.25) % 1; return <circle key={i} cx={110 + (i % 2 ? 1 : -1) * (58 + t * 18)} cy={120 - t * 62 - i * 4} r={5 + t * 7} fill="#fff" opacity={(1 - t) * 0.7} />; }) : null}
      {dizzy > 0 ? [0, 1, 2].map((i) => { const turn = p * 70 + (i * Math.PI * 2) / 3; return <path key={i} d="M0-8l2.4 5.6L8 0 2.4 2.4 0 8-2.4 2.4-8 0l5.6-2.4z" fill="#ffc917" stroke={INK} strokeWidth="2" opacity={dizzy} transform={`translate(${110 + Math.cos(turn) * 46} ${164 + Math.sin(turn) * 11}) scale(1.25)`} />; }) : null}
    </>
  );
}

export default function Isolation() {
  const root = useRef<HTMLElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const [progress, setProgress] = useState(0);
  useBuildOnScroll(root);

  useScene(track, setProgress);

  const p = reduced ? 1 : Math.min(1, progress);
  const swell = Math.min(1, Math.max(0, (p - AT.grow) / (AT.full - AT.grow)));
  const stopped = p >= AT.stop && p < AT.back;
  const memory = stopped ? 0 : p >= AT.back ? 74 : Math.round(74 + swell ** 1.6 * (LIMIT - 74));
  /** The neighbours disappear while we look through night-bot's eyes. */
  const gone = seg(p, AT.view, AT.alone - 0.01) * (1 - seg(p, AT.end - 0.03, AT.end));
  /** They keep working at their own pace, whatever happens next door, and hop together at the end. */
  const hop = (i: number) => -Math.abs(Math.sin((reduced ? 1 : progress) * 34 + i * 1.3)) * 5 - Math.sin(Math.PI * seg(p, AT.end, 1)) * 16;
  const strain = seg(p, 0.3, AT.full) * (1 - seg(p, AT.stop, AT.stop + 0.02));
  const log = [
    "night-bot is running",
    ...(swell > 0.75 ? [`night-bot uses ${p >= AT.stop ? LIMIT : memory} of ${LIMIT} MB`] : []),
    ...(p >= AT.stop ? ["night-bot went over its memory limit"] : []),
    ...(p >= AT.back ? ["night-bot restarted by itself"] : []),
    ...(p >= AT.alone ? ["Other apps: not visible to night-bot"] : []),
  ];

  return (
    <section ref={root} id="isolation" aria-labelledby="isolation-title" className="paper-dots relative">
      <TornEdge color="var(--color-paper)" seed={41} />
      <div ref={track} className="relative motion-safe:h-[470svh] motion-safe:md:h-[550svh]">
        <div className="flex items-center overflow-hidden py-14 motion-safe:sticky motion-safe:top-0 motion-safe:h-svh motion-safe:pt-20 motion-safe:pb-4">
          <div className="mx-auto grid w-full max-w-[92rem] grid-cols-[minmax(0,1fr)] items-center gap-8 px-5 md:px-10 lg:grid-cols-[minmax(0,2.5fr)_minmax(0,1fr)] lg:gap-14">
            <div>
            <SectionHead compact id="isolation-title" note="app isolation" lines={["One app goes wild.", "The rest don't notice."]} underline="var(--color-red)">
              <p>Every app lives in its own sandbox, with its own CPU, memory and disk limits.</p>
            </SectionHead>
            <div className="relative mt-20 grid grid-cols-4 gap-x-3 md:mt-16 md:gap-x-8" style={{ maxWidth: "calc((100svh - 22rem) * 2.9)" }}>
              <GlassBox name="shop" label="keeps running" gone={gone}>
                <g transform={`translate(0 ${hop(0)})`}>
                  {[0, 1, 2].map((i) => { const t = (p * 9 + i / 3) % 1; return <g key={i} opacity={Math.sin(Math.PI * t)} transform={`translate(${78 + i * 32} ${128 - t * 62})`}><circle r="9" fill="#ffc917" stroke={INK} strokeWidth="3" /><path d="M0-4v8" stroke={INK} strokeWidth="3" strokeLinecap="round" /></g>; })}
                  <path d="M50 282v-92h120v92z" fill="#35d3ee" stroke={INK} strokeWidth="4" strokeLinejoin="round" /><path d="M58 282v-84" stroke="#fff" strokeWidth="6" opacity=".35" />
                  <path d="M52 158h116l16 32q-8 16-21 0-10 16-21 0-11 16-21 0-11 16-22 0-10 16-21 0-11 16-21 0-13 16-41 0z" fill="#fffdf7" stroke={INK} strokeWidth="4" strokeLinejoin="round" /><path d="M75 158l-9 38M110 158v38M145 158l9 38" stroke="#f0392b" strokeWidth="15" />
                  <path d="M52 158h116" stroke={INK} strokeWidth="5" strokeLinecap="round" />
                  <g transform="translate(110 226)"><Eyes /><Smile /></g>
                </g>
              </GlassBox>
              <div className="relative z-10" style={{ transform: `translateX(${Math.sin(p * 1100) * 7 * strain}px)` }}>
                <GlassBox name="night-bot" label="grew until its memory limit, was stopped and restarted" bulge={strain * 17} level={memory / LIMIT}><NightBot p={p} /></GlassBox>
                <p aria-hidden="true" style={{ transform: `scale(${seg(p, AT.alone, AT.alone + 0.03) * (1 - seg(p, AT.end - 0.04, AT.end - 0.01))})`, transformOrigin: "22% 100%" }} className="hand absolute -top-14 left-[10%] z-10 w-max max-w-40 rounded-[1.2rem] border-[3px] border-night bg-[#fffdf7] px-3 py-1.5 text-lg leading-tight text-night md:-top-12 md:max-w-60 md:text-2xl">hello? am I alone on this server?</p>
              </div>
              <GlassBox name="orders-db" label="keeps running" gone={gone}>
                <g transform={`translate(0 ${hop(1)})`}>
                  <path d="M50 282V178c0-30 120-30 120 0v104z" fill="#4d8dff" stroke={INK} strokeWidth="4" strokeLinejoin="round" /><path d="M62 268V196" stroke="#fff" strokeWidth="6" strokeLinecap="round" opacity=".35" />
                  <ellipse cx="110" cy="178" rx="60" ry="21" fill="#a9c8ff" stroke={INK} strokeWidth="4" />
                  <path d="M50 252c10 18 110 18 120 0" fill="none" stroke={INK} strokeWidth="3.5" opacity=".55" />
                  {[0, 1, 2].map((i) => <circle key={i} cx={88 + i * 22} cy="274" r="4" fill={Math.floor(p * 60) % 3 === i ? "#8ff0b2" : "#1f3f8f"} />)}
                  <g transform="translate(110 222)"><Eyes /><Smile /></g>
                </g>
              </GlassBox>
              <GlassBox name="game" label="keeps running" gone={gone}>
                <g transform={`translate(0 ${hop(2)})`}>
                  <path d="M46 176h128v106H46z" fill="#9a683e" stroke={INK} strokeWidth="4" strokeLinejoin="round" /><path d="M56 262h16v12H56zM146 250h16v12h-16zM140 206h12v10h-12z" fill="#7a4d2b" />
                  <path d="M46 150h128v44l-16 9-17-9-15 11-16-11-18 9-15-9-16 11-15-9z" fill="#86d657" stroke={INK} strokeWidth="4" strokeLinejoin="round" /><path d="M56 160h34" stroke="#fff" strokeWidth="6" strokeLinecap="round" opacity=".4" />
                  <g transform="translate(110 232)"><Eyes /><Smile /></g>
                </g>
              </GlassBox>
              <p aria-hidden="true" className="hand pointer-events-none absolute -top-12 left-[58%] w-max text-4xl text-red max-md:hidden" style={{ opacity: gone, rotate: "-4deg" }}>what night-bot sees</p>
            </div>
            </div>

            <div className="overflow-hidden rounded-2xl border border-white/12 bg-panel-card p-4 text-panel-text shadow-[0_24px_40px_-18px_rgb(0_0_0/0.6)] md:p-5" style={{ backgroundImage: "linear-gradient(180deg, rgb(255 154 92 / .26), transparent 110px)" }}>
              <p className="flex items-center gap-2 font-display text-2xl leading-none tracking-wide uppercase md:text-3xl"><Dot color={stopped ? "#ff6b6b" : "#3fce72"} />night-bot</p>
              <p className="mt-1 text-sm text-panel-muted">{stopped ? "Stopped, restarting" : "Running"}</p>
              <dl className="mt-4 space-y-3 max-lg:grid max-lg:grid-cols-3 max-lg:gap-3 max-lg:space-y-0">
                {[["Memory", `${memory} MB`, `limit ${LIMIT} MB`, memory / LIMIT], ["CPU", stopped ? "0%" : `${Math.round(6 + swell * (p < AT.stop ? 94 : 0))}%`, "limit 100%", stopped ? 0 : 0.06 + swell * (p < AT.stop ? 0.94 : 0)], ["Disk", "58 MB", "limit 1 GB", 0.06]].map(([label, value, limit, share]) => (
                  <div key={label as string}>
                    <div className="flex items-baseline justify-between gap-x-2 max-md:flex-col"><dt className="text-sm text-panel-muted">{label}</dt><dd className="font-display text-xl tracking-wide md:text-2xl">{value}</dd></div>
                    <i aria-hidden="true" className="mt-1 block h-2 overflow-hidden rounded-full bg-white/10"><i className="block h-full rounded-full" style={{ width: `${(share as number) * 100}%`, background: (share as number) > 0.85 ? "#ff6b6b" : (share as number) > 0.6 ? "#f2b04a" : "#3fce72" }} /></i>
                    <p className="mt-1 text-xs text-panel-muted max-lg:hidden">{limit}</p>
                  </div>
                ))}
              </dl>
              <ol aria-label="What happened" className="mt-4 h-[4.25rem] overflow-hidden rounded-lg bg-[#0b0c0e] px-3 py-2 font-mono text-xs leading-[1.1rem] lg:h-[7.25rem] lg:leading-5">
                {log.slice(-5).map((line, i, all) => <li key={line} className={`${i < all.length - 3 ? "max-lg:hidden" : ""} ${/over its/.test(line) ? "text-[#ff8b8b]" : i === all.length - 1 ? "text-[#8fe3a4]" : "text-white/60"}`}>{line}</li>)}
              </ol>
              <p className="mt-3 flex items-center gap-2 text-sm font-semibold"><Dot />shop, orders-db and game: running</p>
            </div>
          </div>
        </div>
      </div>
      <dl className="mx-auto grid max-w-[92rem] gap-x-10 gap-y-8 px-5 pt-6 pb-28 sm:grid-cols-3 md:px-10 md:pb-40">
        {[["Can't see", "Other apps, their files and the panel's secrets simply don't exist for it."], ["Can't take over", "It runs as a user without rights and can't touch other programs."], ["Can't eat the server", "At its memory limit it is stopped and started again. Nobody else feels it."]].map(([title, text]) => (
          <div key={title} className="border-t-2 border-dashed border-current/35 pt-4"><dt className="headline text-2xl md:text-3xl">{title}</dt><dd className="mt-2 max-w-[38ch] text-lg leading-relaxed">{text}</dd></div>
        ))}
      </dl>
    </section>
  );
}

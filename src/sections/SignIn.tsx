import { useEffect, useRef, useState } from "react";
import { PanelScreen } from "@/components/PanelHome";
import { Icon } from "@/components/panel/kit";
import Raccoon from "@/components/Raccoon";
import SectionHead from "@/components/sketch/SectionHead";
import { TornEdge } from "@/components/sketch/Sketch";
import { Tape } from "@/components/sketch/Stationery";
import useBuildOnScroll from "@/hooks/useBuildOnScroll";
import useScene from "@/hooks/useScene";
import useReducedMotion from "@/hooks/useReducedMotion";

/** Shares of the scroll: the corners close in, the line reads the print, the doors slide open. Then it rests, open. */
const AT = { scan: 0.1, open: 0.42, wide: 0.68 };
/** Where the scan line starts and ends on the drawing. */
const LINE = { top: 72, bottom: 228 };

const PRINT = ["M50 88c-4-10-6-22-5-34a10 10 0 0 1 20 0c0 14 2 24 6 32", "M34 82c-5-12-6-24-4-34 4-26 48-26 50 4 0 10 1 18 4 26", "M20 70c-3-10-3-20-1-28C28 4 86 6 94 44c1 8 1 14 2 22", "M57 54c0 18 1 28 6 40"];

/** Six digits that change like a code app's. */
const CODES = ["482 913", "075 364", "619 208"];

export default function SignIn() {
  const root = useRef<HTMLElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const [progress, setProgress] = useState(0);
  const [beat, setBeat] = useState(0);
  useBuildOnScroll(root);

  useScene(track, setProgress);

  // The codes and the raccoon's guesses go on by themselves.
  useEffect(() => {
    if (reduced) return;
    const timer = window.setInterval(() => setBeat((i) => i + 1), 800);
    return () => window.clearInterval(timer);
  }, [reduced]);

  const p = reduced ? 1 : Math.min(1, progress);
  const open = p >= AT.open;
  const scanning = p >= AT.scan && !open;
  /** How far the corners have closed in, 0 to 1. */
  const aim = Math.min(1, p / AT.scan);
  const line = LINE.top + Math.min(1, Math.max(0, (p - AT.scan) / (AT.open - AT.scan))) * (LINE.bottom - LINE.top);
  /** How far the doors are open, 0 to 1. */
  const gap = Math.min(1, Math.max(0, (p - AT.open) / (AT.wide - AT.open)));
  const tries = reduced ? 5 : beat % 8;

  return (
    <section ref={root} id="sign-in" aria-labelledby="sign-in-title" className="paper-blueprint relative text-white">
      <TornEdge color="var(--color-blueprint)" seed={53} />
      <div ref={track} className="relative motion-safe:h-[350svh] motion-safe:md:h-[395svh]">
        <div className="flex items-center overflow-hidden py-14 motion-safe:sticky motion-safe:top-0 motion-safe:h-svh motion-safe:pt-20 motion-safe:pb-4">
        <div className="mx-auto w-full max-w-[92rem] px-5 md:px-10">
        <SectionHead compact id="sign-in-title" note="passkeys" lines={["One touch. You're in."]} ink="#ffffff" underline="var(--color-yellow)">
          <p>Sign in with your fingerprint, your face or your device&rsquo;s PIN. There is no password to type, forget or steal.</p>
        </SectionHead>

        <div role="img" aria-label="A fingerprint is scanned and the panel opens" className="mt-8 grid items-center gap-8 md:mt-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,2.1fr)] lg:gap-14">
          {/* The reader: a line goes down the print and colours what it has read */}
          <div className="mx-auto w-40 md:w-72">
            <svg viewBox="0 0 280 300" className="block w-full overflow-visible">
              <defs><clipPath id="print-read"><rect x="0" y="0" width="280" height={open ? 300 : line} /></clipPath></defs>
              <rect x="30" y="40" width="220" height="220" rx="52" fill="#fffdf7" stroke="#23262e" strokeWidth="5" />
              <g transform="translate(66 76) scale(1.3)" fill="none" stroke="#d5d9e0" strokeWidth="6" strokeLinecap="round">{PRINT.map((d) => <path key={d} d={d} />)}</g>
              <g clipPath="url(#print-read)"><g transform="translate(66 76) scale(1.3)" fill="none" stroke={open ? "#0f9d58" : "#1f4bff"} strokeWidth="6" strokeLinecap="round" style={{ transition: "stroke .25s" }}>{PRINT.map((d) => <path key={d} d={d} />)}</g></g>
              <g opacity={scanning ? 1 : 0}>
                <path d={`M52 ${line}H228V${line - 38}H52z`} fill="#ffc917" opacity=".18" />
                <path d={`M52 ${line}H228`} stroke="#ffc917" strokeWidth="7" strokeLinecap="round" />
              </g>
              <g fill="none" stroke={open ? "#45cf8b" : "#ffc917"} strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" style={{ transformOrigin: "140px 150px", transform: `scale(${1.2 - aim * 0.2})`, opacity: 0.35 + aim * 0.65, transition: "stroke .25s" }}>
                <path d="M12 82V50q0-28 28-28h32M268 82V50q0-28-28-28h-32M12 218v32q0 28 28 28h32M268 218v32q0 28-28 28h-32" />
              </g>
              <g style={{ transform: open ? "scale(1)" : "scale(0)", transformOrigin: "232px 58px", transition: "transform .35s cubic-bezier(.3,1.8,.5,1)" }}><circle cx="232" cy="58" r="30" fill="#0f9d58" stroke="#23262e" strokeWidth="5" /><path d="M218 59l10 10 19-21" fill="none" stroke="#fff" strokeWidth="8" strokeLinecap="round" strokeLinejoin="round" /></g>
            </svg>
          </div>

          {/* The panel's door */}
          <div style={{ maxWidth: "calc((100svh - 21rem) * 1.55)" }} className="relative overflow-hidden rounded-2xl border-[6px] border-[#23262e] bg-panel shadow-[0_34px_60px_-22px_rgb(0_0_0/0.8)]">
            <div style={{ transform: `scale(${1.08 - gap * 0.08})` }}><PanelScreen plain /></div>
            {(["left", "right"] as const).map((side) => (
              <div key={side} className={`absolute inset-y-0 w-[calc(50%+0.5px)] overflow-hidden bg-[#121317] ${side === "left" ? "left-0" : "right-0"}`} style={gap ? { transform: `translateX(${(side === "left" ? -101 : 101) * gap}%)` } : side === "left" ? { left: -1, width: "calc(100% + 2px)", zIndex: 1 } : undefined}>
                <div className={`absolute inset-y-0 grid place-items-center ${side === "left" ? "left-0" : "right-0"}`} style={{ width: !gap && side === "left" ? "100%" : "calc(200% - 1px)" }}>
                  <div className="w-56 text-center text-panel-text md:w-80">
                    <img src="./images/logo-mark.svg" alt="" className="mx-auto w-14 md:w-20" />
                    <p className="mt-2 font-display text-3xl tracking-wider md:text-5xl">WEBDEP</p>
                    <p className={`mt-3 flex items-center justify-center gap-2.5 rounded-xl px-4 py-3 font-bold transition-colors md:mt-6 md:text-lg ${open ? "bg-[#3fce72] text-night" : "bg-panel-text text-panel"}`}><Icon name="lock" className="size-5" />{open ? "Hello, admin" : scanning ? "Reading your passkey" : "Sign in with Passkey"}</p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        </div>
        </div>
      </div>

      <div className="mx-auto max-w-[92rem] px-5 pt-10 pb-28 md:px-10 md:pb-32">
        <div data-scene="" className="grid gap-8 md:grid-cols-3 md:gap-10">
          <div data-paste="left" className="sheet relative p-6 text-ink md:p-7"><Tape className="-top-3 left-8 -rotate-6" />
            <h3 className="headline text-3xl">Passkeys</h3><p className="mt-2 text-lg leading-relaxed">Add one for each device in My Account. They only work on your panel&rsquo;s own address, so a fake page gets nothing.</p>
            <div aria-hidden="true" className="mt-5 flex gap-3">{["Laptop", "Phone", "Security key"].map((device, i) => <span key={device} className="rounded-lg border-2 border-current px-3 py-1.5 text-sm font-bold" style={{ rotate: `${i * 2 - 2}deg` }}>{device}</span>)}</div>
          </div>
          <div data-paste="down" className="sheet relative p-6 text-ink md:p-7"><Tape className="-top-3 left-1/2 rotate-2" color="rgba(240,57,43,.4)" />
            <h3 className="headline text-3xl">Two-factor</h3><p className="mt-2 text-lg leading-relaxed">Prefer a password? Add a six-digit code from your phone, and make it a rule for admins or for everyone.</p>
            <p aria-hidden="true" className="mt-4 font-mono text-4xl font-medium tracking-widest text-blue">{CODES[Math.floor(beat / 4) % CODES.length]}</p>
          </div>
          <div data-paste="right" className="sheet relative overflow-hidden p-6 text-ink md:p-7">
            <h3 className="headline text-3xl">Lockout</h3><p className="mt-2 text-lg leading-relaxed">Too many wrong guesses and the door stays shut for a while. Nice try.</p>
            <div aria-hidden="true" className="mt-3 flex items-end justify-between gap-3"><p className="font-mono text-base leading-7 font-medium">{["12345", "password", "admin123"].map((guess, i) => <span key={guess} className={`block transition-opacity ${tries > i ? "" : "opacity-0"}`}><s>{guess}</s> <b className="text-red">✗</b></span>)}<span className={`mt-1 block w-fit bg-[#dd3524] px-2 font-sans font-extrabold text-white transition-opacity ${tries > 3 ? "" : "opacity-0"}`}>LOCKED OUT</span></p><svg viewBox="0 -24 180 190" className="-mr-4 -mb-9 w-36"><Raccoon glass={false} /></svg></div>
          </div>
        </div>
      </div>
    </section>
  );
}

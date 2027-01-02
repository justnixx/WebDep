import { useRef, useState } from "react";
import { PIECES, PanelCrayon, PanelPieces, PanelScreen, PanelWireframe } from "@/components/PanelHome";
import MagneticButton from "@/components/sketch/MagneticButton";
import { PencilTip, PennedUnderline, ToolTip } from "@/components/sketch/PencilTip";
import { Arrow } from "@/components/sketch/Sketch";
import { Crayon, Eraser, Marker, Paintbrush, PaperClip, Ruler, Tape } from "@/components/sketch/Stationery";
import { DRAWN, MOTION_OK, SMOOTH, UNDRAWN, gsap, useGSAP } from "@/lib/gsap";
import { DEVICE_WANTS_LESS, MOTION_ON, setMotion } from "@/lib/motion";
import { pencilRun } from "@/lib/pencil";

/** What the note above the board says, up to each share of the scroll. */
const STAGES = [
  { until: 0.06, note: "your panel, scroll to see it" },
  { until: 0.64, note: "almost there" },
  { until: 1, note: "one coat of paint, and it's real" },
];

export default function Hero({ onOpenDemo }: { onOpenDemo: () => void }) {
  const root = useRef<HTMLElement>(null);
  const [stage, setStage] = useState(0);

  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add({ ok: MOTION_OK, wide: "(min-width: 1024px)" }, (context) => {
        const { ok, wide } = context.conditions as { ok: boolean; wide: boolean };
        if (!ok) return;
        const find = (selector: string) => root.current!.querySelector<HTMLElement>(selector)!;
        const all = (selector: string) => [...root.current!.querySelectorAll<SVGPathElement>(selector)];
        const swipes = all("[data-swipe]");
        const underline = pencilRun(all("h1 [data-draw]"), find("h1 [data-tip]"), 300, 20);
        const pencil = pencilRun(all("[data-hero-draw]"), find("[data-tip=pencil]"), 900, 580);
        const crayon = pencilRun(all("[data-crayon]"), find("[data-tip=crayon]"), 900, 580);
        const brush = pencilRun(swipes, find("[data-tip=brush]"), 900, 580, swipes.map((_, i) => all(`[data-bristle="${i}"]`)));
        const tools = [underline, pencil, crayon, brush];
        const at = { underline: 0, start: 0, colour: 0, paint: 0 };
        const doodle = () => pencil.render(at.start);
        tools.forEach((tool) => tool.render(0));
        gsap.set("[data-coat]", { opacity: 0 });

        // Someone lays out the desk, then starts drawing.
        gsap.timeline({ defaults: { ease: "power3.out" } })
          .from("[data-board]", { y: 260, rotation: 9, autoAlpha: 0, duration: 0.9 }, 0)
          .from("[data-toss]", { x: (_, el) => Number(el.dataset.toss) * 620, y: -160, rotation: (_, el) => Number(el.dataset.toss) * 130, autoAlpha: 0, duration: 0.95, stagger: 0.07 }, 0.12)
          .from("[data-word]", { yPercent: 60, rotation: 4, autoAlpha: 0, duration: 0.55, stagger: 0.06 }, 0.1)
          .from("[data-sub]", { y: 18, autoAlpha: 0, duration: 0.5, stagger: 0.1 }, 0.6)
          .to(at, { start: 1, duration: 2.2, ease: "none", onUpdate: doodle }, 0.7)
          .to(at, { underline: 1, duration: 0.8, ease: "none", onUpdate: () => underline.render(at.underline) }, 0.95)
          .from("[data-note]", { autoAlpha: 0, duration: 0.3 }, 1.5)
          .fromTo("[data-note] [data-draw]", UNDRAWN, { ...DRAWN, duration: 0.45 }, 1.6);

        // Scrolling does the rest: crayons colour it in, pieces of the panel drop into place, then the paint goes over.
        const build = gsap.timeline({
          defaults: { ease: "none" },
          scrollTrigger: {
            trigger: wide ? root.current : "[data-track]",
            start: wide ? "top top" : "top 25%",
            end: "bottom bottom",
            scrub: SMOOTH,
          },
          onUpdate: () => setStage(STAGES.findIndex((item) => Math.min(1, build.time()) <= item.until)),
        })
          .to(at, { colour: 1, duration: 0.58, onUpdate: () => crayon.render(at.colour) }, 0.02)
          .to(at, { paint: 1, duration: 0.27, onUpdate: () => brush.render(at.paint) }, 0.65)
          .to("[data-coat]", { opacity: 1, duration: 0.03 }, 0.9)
          .to("[data-tilt]", { rotation: 0, scale: 1.02, duration: 0.07 }, 0.9)
          // The picture is finished at 1. While it is held, the desk keeps drifting.
          .to("[data-tilt]", { scale: 1.05, duration: wide ? 0.45 : 0.54 }, 1)
          .to("[data-toss]:not([data-board] *)", { yPercent: -45, duration: wide ? 0.45 : 0.54 }, 1);
        all("[data-piece]").forEach((piece, i) => {
          build.from(piece, { rotation: i % 2 ? 9 : -9, scale: 0.4, transformOrigin: "50% 50%", ease: "back.out(1.6)", duration: 0.035 }, PIECES[i].at);
          build.from(piece, { autoAlpha: 0, duration: 0.012 }, PIECES[i].at);
        });
        return () => tools.forEach((tool) => tool.clear());
      });
    },
    { scope: root },
  );

  return (
    <section ref={root} id="top" aria-labelledby="hero-title" className="paper-dots relative motion-safe:lg:h-[390svh]">
      <div className="relative flex min-h-svh items-center overflow-clip pt-28 pb-28 motion-safe:lg:sticky motion-safe:lg:top-0 lg:pt-24 lg:pb-10">
        <span data-toss="-1" className="absolute -left-16 bottom-[7%] hidden w-64 rotate-[28deg] lg:block"><Crayon color="#ff7a1a" /></span>
        <span data-toss="1" className="absolute -right-10 top-[13%] hidden w-60 rotate-[152deg] lg:block"><Marker color="#0f9d58" /></span>
        <span data-toss="1" className="absolute right-[3%] bottom-[4%] hidden w-28 -rotate-12 lg:block"><Eraser /></span>

        <div className="mx-auto grid w-full max-w-[92rem] grid-cols-[minmax(0,1fr)] items-center gap-10 px-5 md:px-10 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:gap-14">
          <div className="relative z-10">
            <h1 id="hero-title" className="headline text-[clamp(3.1rem,6.1vw,6.4rem)]">
              {["Run", "your", "whole", "server", "from"].map((word) => <span key={word}><span data-word="" className="inline-block">{word}</span> </span>)}
              <span className="relative inline-block whitespace-nowrap text-blue">
                <span data-word="" className="inline-block">one panel.</span>
                <PennedUnderline className="-bottom-2 left-0 h-4 w-full md:-bottom-3 md:h-6" />
              </span>
            </h1>
            <p data-sub="" className="mt-7 max-w-[32rem] text-lg leading-relaxed md:text-xl">
              Websites, services, games and databases on your own Linux server. Deploys, backups, uptime and user access included. Free and open source.
            </p>
            <div data-sub="" className="mt-8 flex flex-wrap items-center gap-x-7 gap-y-5">
              <MagneticButton href="#install" className="-rotate-2 bg-[#dd3524] text-white">Install WebDep</MagneticButton>
              <button type="button" onClick={onOpenDemo} className="link min-h-11 text-lg font-semibold">Try the live demo</button>
            </div>
            {DEVICE_WANTS_LESS && !MOTION_ON ? (
              <div className="mt-8 flex max-w-[32rem] flex-wrap items-center gap-x-4 gap-y-3 border-2 border-dashed border-current/40 px-4 py-3">
                <p className="min-w-52 flex-1">Your device asks for less motion, so the page stands still.</p>
                <button type="button" onClick={() => setMotion(true)} className="min-h-11 bg-yellow px-4 font-bold text-night">Play animations</button>
              </div>
            ) : null}
          </div>

          {/* On small screens the board has its own track, so it stays in view while it is drawn. */}
          <div data-track="" className="pt-16 motion-safe:max-lg:h-[330svh] lg:pt-0">
            <div data-board="" className="relative mx-auto w-full max-w-[46rem] motion-safe:max-lg:sticky motion-safe:max-lg:top-44 lg:max-w-none">
              <div data-tilt="" className="relative rotate-[1.6deg]">
                <span data-toss="1" className="absolute -top-9 left-[6%] z-0 w-[88%] -rotate-[1.2deg]"><Ruler /></span>
                <div className="lit sheet relative p-2.5 md:p-4">
                  <Tape className="-top-3 -left-8 -rotate-[38deg]" />
                  <Tape className="-top-3 -right-8 rotate-[38deg]" color="rgba(31, 75, 255, .35)" />
                  <div data-paper="" className="relative">
                    <PanelCrayon />
                    <PanelWireframe />
                    <PanelPieces />
                    <div className="absolute inset-0"><PanelScreen /></div>
                    <PencilTip name="pencil" />
                    <ToolTip name="crayon" turn={118} className="w-28 md:w-44"><Crayon color="currentColor" /></ToolTip>
                    <ToolTip name="brush" turn={102} className="w-44 md:w-80"><Paintbrush /></ToolTip>
                  </div>
                </div>
                <span data-toss="1" className="absolute -right-3 -bottom-7 w-6 rotate-[14deg] md:w-8"><PaperClip /></span>
              </div>

              <div data-note="" aria-hidden="true" className="pointer-events-none absolute -top-[5.5rem] right-[16%] flex items-end gap-2 text-red motion-reduce:hidden lg:-top-32 lg:right-[22%]">
                <span className="hand -rotate-3 text-2xl whitespace-nowrap">{STAGES[Math.max(0, stage)].note}</span>
                <Arrow kind="down" className="h-11 w-7 lg:h-16 lg:w-9" />
              </div>

            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

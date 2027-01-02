import { useRef, useState } from "react";
import { SITE_BOX, SiteColour, SiteFinal, SitePencil } from "@/components/TeaSite";
import FileChip from "@/components/sketch/FileChip";
import SectionHead from "@/components/sketch/SectionHead";
import { Arrow, SketchFrame } from "@/components/sketch/Sketch";
import { PencilTip } from "@/components/sketch/PencilTip";
import { Crayon, Marker, Ruler, Tape } from "@/components/sketch/Stationery";
import { tokenize, type Language } from "@/data/liveCode";
import useBuildOnScroll from "@/hooks/useBuildOnScroll";
import useReducedMotion from "@/hooks/useReducedMotion";
import { MOTION_OK, gsap, useGSAP } from "@/lib/gsap";
import { pencilRun } from "@/lib/pencil";

const STAGES = [
  { name: "Idea", text: "A note on the fridge. No plan yet.", color: "var(--color-orange)" },
  { name: "Sketch", text: "Boxes and squiggles, in pencil.", color: "var(--color-graphite)" },
  { name: "Design", text: "Colour goes down. Shapes get real.", color: "var(--color-red)" },
  { name: "Development", text: "The drawing turns into code.", color: "var(--color-blue)" },
  { name: "Launch", text: "Push it. WebDep puts it online.", color: "var(--color-green)" },
];

/** Each line of code and the part of the page it puts in place. */
const CODE: [Language | "shell", string, string?][] = [
  ["html", "<nav>Fern & Kettle</nav>", "nav"],
  ["html", "<h1>Tea, poured slowly.</h1>", "title"],
  ["html", "<p>Loose leaf, four farms</p>", "text"],
  ["html", "<button>Order a pot</button>", "button"],
  ["html", '<img src="kettle.svg">', "picture"],
  ["html", "<li>Smoked oolong</li>", "tea-0"],
  ["html", "<li>Mint & moss</li>", "tea-1"],
  ["html", "<li>Burnt honey</li>", "tea-2"],
  ["css", "body { background: #10332a; }", "page"],
  ["shell", "$ git push origin main"],
];

/** When each stage begins, in the time of the scroll timeline. */
const STAGE_TIMES = [0, 0.95, 2, 2.95, 4.95];

/** Where the middle of each part is on the page, as a share of its width and height. */
const PART_AT: Record<string, [number, number]> = {
  nav: [0.5, 0.06], title: [0.27, 0.32], text: [0.25, 0.51], button: [0.12, 0.61], picture: [0.76, 0.43],
  "tea-0": [0.19, 0.83], "tea-1": [0.5, 0.83], "tea-2": [0.81, 0.83], page: [0.5, 0.5],
};
const partFile = (language: string, line: string) => `${/\w+/.exec(line)?.[0]}.${language}`;

export default function Doodle() {
  const root = useRef<HTMLElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const [stage, setStage] = useState(reduced ? STAGES.length - 1 : 0);
  useBuildOnScroll(root);

  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add({ ok: MOTION_OK, wide: "(min-width: 1024px)" }, (context) => {
        const { ok, wide } = context.conditions as { ok: boolean; wide: boolean };
        if (!ok) return;
        const tl = gsap.timeline({
          defaults: { ease: "none" },
          scrollTrigger: {
            trigger: track.current,
            start: "top top",
            end: "bottom bottom",
            scrub: 0.4,
            onUpdate: (self) => setStage(STAGE_TIMES.filter((time) => self.progress * tl.duration() >= time).length - 1),
          },
        });
        const sheet = root.current!.querySelector("[data-sheet]")!;
        const sketch = pencilRun([...sheet.querySelectorAll<SVGPathElement>("[data-pencil]")], sheet.querySelector<HTMLElement>("[data-tip]")!, 1200, 750);
        const pen = { p: 0 };
        sketch.render(0);
        // Not part of the timeline: a scrubbed timeline applies nothing until it starts, and the sheet is visible before that.
        gsap.set("[data-part]", { autoAlpha: 0 });
        gsap.from("[data-idea]", { y: 220, opacity: 0, ease: "power2.out", scrollTrigger: { trigger: track.current, start: "top 75%", end: "top 15%", scrub: 0.4 } });
        // One unit of time per stage.
        tl.to("[data-idea]", { left: "9%", top: "103%", scale: 0.46, rotation: -11, duration: 0.45, ease: "power2.inOut" }, 0.75)
          .to(pen, { p: 1, duration: 1.05, onUpdate: () => sketch.render(pen.p) }, 0.95)
          .from("[data-tool=ruler]", { xPercent: -140, rotation: -8, autoAlpha: 0, duration: 0.35, ease: "power2.out" }, 1.5)
          .to("[data-tool=ruler]", { xPercent: 130, autoAlpha: 0, duration: 0.3, ease: "power2.in" }, 2)
          .from("[data-block]", { scale: 0.3, rotation: 12, autoAlpha: 0, transformOrigin: "50% 50%", duration: 0.25, ease: "back.out(1.6)", stagger: { amount: 0.6 } }, 2.02)
          .from("[data-tool=pens]", { y: 260, rotation: 30, autoAlpha: 0, duration: 0.3, ease: "power2.out" }, 1.95)
          .to("[data-tool=pens]", { y: 300, autoAlpha: 0, duration: 0.3, ease: "power2.in" }, 2.85)
          // The page steps aside for the editor; every typed line then swaps a colour block for the real thing.
          .to("[data-idea]", { autoAlpha: 0, duration: 0.2 }, 2.95)
          .to("[data-pencil]", { autoAlpha: 0, duration: 0.2 }, 2.95)
          .to("[data-sheet]", { scale: wide ? 0.62 : 1, transformOrigin: "0% 50%", duration: 0.35, ease: "power2.inOut" }, 2.95)
          .from("[data-editor]", { x: wide ? 320 : 0, y: wide ? 0 : 160, autoAlpha: 0, duration: 0.3, ease: "power2.out" }, 3)
          .from("[data-editor] [data-line]", { clipPath: "inset(0 100% 0 0)", duration: 0.08, stagger: 0.15 }, 3.35);
        CODE.forEach(([, , part], i) => {
          if (!part) return;
          const leaves = 3.35 + i * 0.15 + 0.07;
          const time = leaves + 0.12;
          const file = `[data-file="${part}"]`;
          const size = wide ? 0.62 : 1;
          const [x, y] = PART_AT[part];
          // The finished line flies over as a file, and the part appears where it lands.
          tl.fromTo(file, { left: wide ? "66%" : "50%", rotation: wide ? 22 : -14, scale: 0.7 }, { left: `${x * size * 100}%`, rotation: -8, scale: 1, duration: 0.12 }, leaves)
            .fromTo(file, { top: wide ? `${18 + i * 5}%` : "115%" }, { top: `${(0.5 + (y - 0.5) * size) * 100}%`, ease: "power2.inOut", duration: 0.12 }, leaves)
            .fromTo(file, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.015 }, leaves)
            .to(file, { autoAlpha: 0, scale: 0.3, duration: 0.03 }, time);
          tl.to(`[data-for="${part}"]`, { autoAlpha: 0, duration: 0.05 }, time)
            .fromTo(`[data-part="${part}"]`, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.05 }, time);
          if (part !== "page") tl.fromTo(`[data-part="${part}"]`, { scale: 0.7, transformOrigin: "50% 50%" }, { scale: 1, duration: 0.11, ease: "back.out(1.8)" }, time);
        });
        tl.to("[data-editor]", { x: wide ? 320 : 0, y: wide ? 0 : 160, autoAlpha: 0, duration: 0.25, ease: "power2.in" }, 4.95)
          .to("[data-sheet]", { scale: 1, duration: 0.35, ease: "power2.inOut" }, 5)
          .from("[data-chrome]", { yPercent: 100, autoAlpha: 0, duration: 0.25, ease: "power2.out" }, 5.25)
          .from("[data-stamp]", { scale: 2.6, rotation: 20, autoAlpha: 0, duration: 0.16, ease: "power3.in" }, 5.55)
          .to({}, { duration: 0.35 });
        return sketch.clear;
      });
    },
    { scope: root },
  );

  const shown = reduced ? STAGES.length - 1 : stage;
  return (
    <section ref={root} id="doodle" aria-labelledby="doodle-title" className="paper-graph relative">
      <div className="mx-auto max-w-[88rem] px-5 pt-28 md:px-10 md:pt-40">
        <SectionHead id="doodle-title" note="page one" lines={["Every great website", "starts with a doodle."]} underline="var(--color-orange)">
          <p>Here is one going from a note to a live address. Keep scrolling, and scroll back up if you want to undo it.</p>
        </SectionHead>
      </div>

      <div ref={track} className="relative motion-safe:h-[420svh] motion-safe:md:h-[680svh]">
        <div className="flex min-h-svh items-start overflow-hidden pt-24 pb-10 lg:items-center lg:py-20 motion-safe:sticky motion-safe:top-0">
          <div className="mx-auto grid w-full max-w-[88rem] items-center gap-8 px-5 md:px-10 lg:grid-cols-[17rem_minmax(0,1fr)] lg:gap-16">
            <ol className="flex flex-wrap gap-x-4 gap-y-1 lg:block lg:space-y-3">
              {STAGES.map((item, i) => {
                const on = reduced || i === shown;
                return (
                  <li key={item.name} aria-current={!reduced && on ? "step" : undefined} className={`relative transition-opacity duration-300 ${on ? "" : i < shown ? "opacity-60" : "opacity-45"}`}>
                    <div className="flex items-baseline gap-2 lg:gap-3">
                      <span className="hand text-2xl lg:text-4xl" style={{ color: item.color }}>{i + 1}.</span>
                      <h3 className={`hand origin-left text-2xl transition-transform duration-300 lg:text-4xl ${!reduced && on ? "lg:scale-115" : ""}`}>{item.name}</h3>
                    </div>
                    <p className={reduced ? "" : "hidden max-w-64 pl-9 lg:block"}>{item.text}</p>
                    {i < STAGES.length - 1 ? <Arrow kind="down" className="mt-1 ml-1 hidden h-9 w-5 opacity-50 lg:block" /> : null}
                  </li>
                );
              })}
            </ol>
            {reduced ? null : <p aria-hidden="true" className="-mt-4 text-lg lg:hidden">{STAGES[shown].text}</p>}

            <div className="relative mt-6 lg:mt-0">
              <div data-chrome="" className="relative mx-[1%] flex items-center gap-3 rounded-t-xl bg-night px-4 py-2.5 text-sm text-white">
                <span className="flex gap-1.5" aria-hidden="true"><i className="size-2.5 rounded-full bg-red" /><i className="size-2.5 rounded-full bg-yellow" /><i className="size-2.5 rounded-full bg-green" /></span>
                <svg aria-hidden="true" viewBox="0 0 64 20" className="hidden h-4 shrink-0 opacity-60 sm:block" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M10 4 4 10l6 6M30 4l6 6-6 6M60 10a7 7 0 1 1-2-5M59 1v4h-4" /></svg>
                <span className="flex min-w-0 flex-1 items-center gap-2 rounded-full bg-white/12 px-4 py-1 text-xs md:max-w-md md:text-sm">
                  <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3.5 shrink-0 text-[#8fe3a4]" fill="currentColor"><path d="M4 7V5a4 4 0 0 1 8 0v2h1v8H3V7zm2 0h4V5a2 2 0 0 0-4 0z" /></svg>
                  <span className="truncate">https://fernandkettle.example</span>
                </span>
              </div>
              <div className="relative">
              {CODE.map(([language, line, part]) => part ? <FileChip key={part} data-file={part} name={partFile(language, line)} className="invisible" /> : null)}
              <div data-sheet="" className="lit sheet relative">
                <svg role="img" aria-label="A tea shop website changing from a pencil sketch into coloured shapes and then the finished page" viewBox={SITE_BOX} className="block h-auto w-full">
                  <SitePencil />
                  <SiteColour />
                  <SiteFinal />
                </svg>
                <PencilTip className="w-44 md:w-72" />
                <span data-tool="ruler" aria-hidden="true" className="absolute -bottom-9 left-[4%] w-[92%] motion-reduce:hidden"><Ruler length={760} /></span>
                <span data-tool="pens" aria-hidden="true" className="absolute right-[3%] -bottom-10 w-44 motion-reduce:hidden md:w-64">
                  <Marker color="#f0392b" className="-rotate-[24deg]" />
                  <Crayon color="#0f9d58" className="ml-8 w-4/5 -rotate-[14deg]" />
                </span>
              </div>

              </div>
              <div data-idea="" className="absolute top-1/2 left-1/2 w-[15rem] -translate-x-1/2 -translate-y-1/2 -rotate-3 bg-[#ffe27a] p-6 text-night shadow-[0_22px_30px_-18px_rgb(35_38_46/0.6)] motion-reduce:hidden md:w-[23rem] md:p-9">
                <Tape className="-top-3 left-1/3 rotate-2" color="rgba(255,255,255,.65)" />
                <p className="hand text-3xl md:text-5xl">Tea shop needs a website!!</p>
                <p className="hand mt-4 text-2xl font-medium md:text-3xl">big red kettle<br />3 teas, 1 button<br />online before Friday?</p>
              </div>

              <div data-editor="" aria-hidden="true" className="absolute top-[calc(100%+0.75rem)] left-0 w-full overflow-hidden rounded-xl bg-[#171a22] ring-1 ring-white/10 text-[#e9ebf1] shadow-[0_30px_50px_-20px_rgb(35_38_46/0.8)] motion-reduce:hidden lg:top-[14%] lg:left-auto lg:right-0 lg:w-[36%]">
                <p className="border-b border-white/10 px-4 py-2 font-mono text-xs text-white/60">fern-kettle / index.html</p>
                <pre className="px-4 py-2.5 font-mono text-[0.6875rem] leading-relaxed md:py-4 md:text-sm lg:text-[clamp(0.6875rem,0.98vw,0.9375rem)] lg:leading-loose">
                  {CODE.map(([language, line], i) => (
                    <span key={i} data-line="" className={`block ${language === "shell" ? "lg:mt-3" : ""}`}>
                      {language === "shell" ? <span className="text-yellow">{line}</span> : tokenize(line, language).map((token, j) => <span key={j} className={token.kind}>{token.text}</span>)}
                    </span>
                  ))}
                </pre>
              </div>

              <div data-stamp="" className="absolute -top-5 right-[2%] rotate-[9deg] bg-sheet px-5 py-2 text-green md:-top-8 md:px-7 md:py-3">
                <SketchFrame seed={9} color="var(--color-green)" width={4} inset={4} double />
                <p className="headline text-3xl md:text-5xl">It&rsquo;s live</p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

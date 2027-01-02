import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import SectionHead from "@/components/sketch/SectionHead";
import { PencilTip } from "@/components/sketch/PencilTip";
import { TornEdge } from "@/components/sketch/Sketch";
import { Crayon, Eraser, PaperClip, Pencil, Ruler } from "@/components/sketch/Stationery";
import useBuildOnScroll from "@/hooks/useBuildOnScroll";
import { MOTION_OK, gsap, useGSAP } from "@/lib/gsap";
import { roughEllipse, roughRect, smooth } from "@/lib/rough";

const pen = (color = "var(--color-ink)", width = 4) => ({ "data-draw": "", pathLength: 1, fill: "none", stroke: color, strokeWidth: width, strokeLinecap: "round" as const, strokeLinejoin: "round" as const });
const Art = ({ children }: { children: ReactNode }) => <svg aria-hidden="true" viewBox="0 0 240 160" className="block w-full overflow-visible">{children}</svg>;

const STOPS: { name: string; text: string; color: string; art: ReactNode; tool: ReactNode }[] = [
  {
    name: "Install", text: "Run one line on your Linux server. It sets up the panel, and Caddy for HTTPS.", color: "#f0392b",
    art: <Art><rect x="24" y="22" width="192" height="116" rx="8" fill="#23262e" /><path {...pen("#ffc917", 6)} d="M46 58L66 74L46 90" /><path {...pen("#fffdf7", 6)} d="M80 92H150" /><path {...pen()} d={roughRect(20, 18, 200, 124, 2, 4)} /></Art>,
    tool: <Crayon color="#f0392b" className="w-32 rotate-[-20deg]" />,
  },
  {
    name: "Connect", text: "Link your GitHub account and pick a repository. Your token stays yours alone.", color: "#1f4bff",
    art: <Art><circle cx="62" cy="80" r="34" fill="#bcd0ff" /><circle cx="180" cy="80" r="34" fill="#ffc917" /><path {...pen()} d={roughEllipse(62, 80, 36, 36, 4)} /><path {...pen()} d={roughEllipse(180, 80, 36, 36, 8)} /><path {...pen("#1f4bff", 7)} d="M98 78C112 60 128 100 144 80" /></Art>,
    tool: <PaperClip className="w-8 rotate-[30deg]" />,
  },
  {
    name: "Deploy", text: "Press Deploy or push a commit. The build runs in front of you, stage by stage.", color: "#ff7a1a",
    art: <Art><path d="M120 12C150 36 156 74 146 108H94C84 74 90 36 120 12" fill="#ff7a1a" /><circle cx="120" cy="62" r="13" fill="#fffdf7" /><path {...pen()} d="M120 12C150 36 156 74 146 108H94C84 74 90 36 120 12M92 80L68 112L96 106M148 80L172 112L144 106" /><path {...pen("#f0392b", 5)} d="M104 118C100 134 112 132 108 150M120 118V156M136 118C140 134 128 132 132 150" /></Art>,
    tool: <Pencil className="w-44 rotate-[16deg]" />,
  },
  {
    name: "Check", text: "WebDep asks the new release if it is healthy. Only a yes moves visitors over.", color: "#0f9d58",
    art: <Art><rect x="30" y="26" width="180" height="112" rx="10" fill="#bfe6cf" /><path {...pen("#0f9d58", 6)} d="M36 86H84L100 48L126 120L144 76L154 86H206" /><path {...pen()} d={roughRect(28, 24, 184, 116, 11, 4)} /></Art>,
    tool: <Ruler length={320} className="w-52 rotate-[-8deg]" />,
  },
  {
    name: "Grow", text: "Add another server, move apps across, invite your team. Same panel.", color: "#1f4bff",
    art: <Art><rect x="16" y="86" width="58" height="52" fill="#ffc917" /><rect x="92" y="54" width="58" height="84" fill="#f0392b" /><rect x="168" y="20" width="58" height="118" fill="#1f4bff" /><path {...pen()} d={roughRect(15, 85, 60, 54, 3, 3)} /><path {...pen()} d={roughRect(91, 53, 60, 86, 5, 3)} /><path {...pen()} d={roughRect(167, 19, 60, 120, 7, 3)} /></Art>,
    tool: <Eraser className="w-24 rotate-12" />,
  },
];

export default function Roadmap() {
  const root = useRef<HTMLElement>(null);
  const map = useRef<HTMLDivElement>(null);
  const [route, setRoute] = useState({ d: "M0 0", w: 0, h: 0 });
  useBuildOnScroll(root);

  // The road goes through the numbered stops, wherever the layout puts them.
  const measure = useCallback(() => {
    const el = map.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    const stops = [...el.querySelectorAll<HTMLElement>("[data-stop]")].map((stop): [number, number] => {
      let [x, y, node] = [stop.offsetWidth / 2, stop.offsetHeight / 2, stop as HTMLElement | null];
      // Offsets ignore the running animations, unlike getBoundingClientRect.
      while (node && node !== el) {
        x += node.offsetLeft;
        y += node.offsetTop;
        node = node.offsetParent as HTMLElement | null;
      }
      return [x, y];
    });
    const swing = box.width > 760 ? box.width * 0.09 : 9;
    const points = stops.flatMap(([x, y], i): [number, number][] => {
      const next = stops[i + 1];
      return next ? [[x, y], [(x + next[0]) / 2 + (i % 2 ? -swing : swing), (y + next[1]) / 2]] : [[x, y]];
    });
    points.unshift([stops[0][0], 0]);
    setRoute({ d: smooth(points), w: el.offsetWidth, h: el.offsetHeight });
  }, []);

  useLayoutEffect(() => {
    measure();
    const observer = new ResizeObserver(measure);
    if (map.current) observer.observe(map.current);
    return () => observer.disconnect();
  }, [measure]);

  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add(MOTION_OK, () => {
        const road = map.current?.querySelector<SVGPathElement>("[data-road]");
        const tip = map.current?.querySelector<HTMLElement>("[data-tip]");
        if (!road || !tip || !route.w) return;
        const length = road.getTotalLength();
        const at = { p: 0 };
        const render = () => {
          const point = road.getPointAtLength(at.p * length);
          road.style.strokeDashoffset = String(length * (1 - at.p));
          gsap.set(tip, { x: point.x, y: point.y, rotation: Math.sin(at.p * 46) * 7 });
        };
        road.style.strokeDasharray = `${length} ${length}`;
        gsap.set(tip, { autoAlpha: 1 });
        render();
        gsap.to(at, { p: 1, ease: "none", onUpdate: render, scrollTrigger: { trigger: map.current, start: "top 62%", end: "bottom 72%", scrub: 0.4 } });
        return () => {
          road.style.strokeDasharray = "";
          road.style.strokeDashoffset = "";
        };
      });
    },
    { scope: root, dependencies: [route], revertOnUpdate: true },
  );

  return (
    <section ref={root} id="roadmap" aria-labelledby="roadmap-title" className="paper-graph relative">
      <TornEdge color="var(--page)" seed={16} />
      <div className="mx-auto max-w-[80rem] px-5 pt-24 pb-28 md:px-10 md:pt-36 md:pb-44">
        <SectionHead id="roadmap-title" note="the way there" lines={["Empty server", "to open shop."]} underline="var(--color-green)" />
        <div ref={map} className="relative mt-20 md:mt-28">
          <svg aria-hidden="true" width={route.w} height={route.h} className="pointer-events-none absolute inset-0 overflow-visible">
            <path d={route.d} fill="none" stroke="var(--color-ink)" strokeOpacity=".16" strokeWidth="3" strokeDasharray="3 13" strokeLinecap="round" />
            <path data-road="" d={route.d} fill="none" stroke="var(--color-ink)" strokeWidth="4.5" strokeLinecap="round" />
          </svg>
          <ol className="relative space-y-16 md:space-y-12">
            {STOPS.map((stop, i) => (
              <li key={stop.name} data-scene="" className={`grid grid-cols-[3.5rem_minmax(0,1fr)] items-center gap-5 md:w-[62%] md:gap-10 ${i % 2 ? "md:ml-auto md:grid-cols-[5.5rem_minmax(0,1fr)]" : "md:grid-cols-[minmax(0,1fr)_5.5rem]"}`}>
                <span data-stop="" aria-hidden="true" className={`headline grid size-14 place-items-center self-start rounded-[50%_46%_52%_48%] text-3xl text-white md:size-[5.5rem] md:self-center md:text-5xl ${i % 2 ? "" : "md:order-last"}`} style={{ background: stop.color }}>{i + 1}</span>
                <div data-paste={i % 2 ? "right" : "left"} className="relative">
                  <div className={`lift sheet grid items-center gap-5 p-6 sm:grid-cols-[minmax(0,1fr)_10rem] md:p-8 ${i % 2 ? "rotate-1" : "-rotate-1"}`}>
                    <div>
                      <h3 className="headline text-4xl md:text-5xl">{stop.name}</h3>
                      <p className="mt-3 text-base leading-relaxed md:text-lg">{stop.text}</p>
                    </div>
                    <div className="max-w-48">{stop.art}</div>
                  </div>
                  <span className="absolute -right-3 -bottom-4 md:-right-8">{stop.tool}</span>
                </div>
              </li>
            ))}
          </ol>
          <PencilTip className="w-36 md:w-44" />
        </div>
      </div>
    </section>
  );
}

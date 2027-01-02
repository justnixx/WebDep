import { useRef, useState } from "react";
import ReachDiagram, { OUTSIDE, visits, type Reach as Mode } from "@/components/ReachDiagram";
import { clamp } from "@/components/panel/kit";
import SectionHead from "@/components/sketch/SectionHead";
import { TornEdge } from "@/components/sketch/Sketch";
import useBuildOnScroll from "@/hooks/useBuildOnScroll";
import useScene from "@/hooks/useScene";
import useReducedMotion from "@/hooks/useReducedMotion";

const SCENES: { mode: Mode; note: string; lines: string[]; text: string; inside: string; underline: string }[] = [
  { mode: "local", note: "who can reach it", lines: ["Localhost", "only."], text: "Every IP from outside is rejected. Inside your VPS, every app can still reach it.", inside: "Your domain and your other servers keep working.", underline: "#45b8e0" },
  { mode: "chosen", note: "who can reach it", lines: ["Chosen", "IPs only."], text: "Type in an address and the gate opens for it. Everybody else is still rejected.", inside: "Single addresses or whole ranges.", underline: "#3fce72" },
  { mode: "public", note: "who can reach it", lines: ["Open to", "everyone."], text: "The port is open and every IP gets in. Made for game servers and public apps.", inside: "Think twice before you pick this for a database.", underline: "#f2b04a" },
];
const CHOICES: [Mode, string][] = [["local", "Only this server"], ["chosen", "Chosen addresses"], ["public", "Everyone"]];

/** The panel's own setting, with the address list being filled in. */
function Setting({ mode, p }: { mode: Mode; p: number }) {
  const typed = (i: number) => OUTSIDE[i].ip.slice(0, Math.round(clamp((p - (0.06 + i * 0.24)) / 0.13) * OUTSIDE[i].ip.length));
  const list = [typed(0), typed(1)].filter(Boolean).join(", ");
  return (
    <div aria-hidden="true" className="mt-7 rounded-2xl border border-white/12 bg-panel-card p-4 max-lg:hidden">
      <p className="text-sm font-semibold text-panel-muted">Who can reach the port</p>
      <ul className="mt-2.5 space-y-1.5">
        {CHOICES.map(([value, label]) => (
          <li key={value} className={`flex items-center gap-3 rounded-lg px-3 py-2 font-semibold ${value === mode ? "bg-[#45b8e0]/15 text-white" : "text-panel-muted"}`}>
            <i className={`grid size-4 place-items-center rounded-full border-2 ${value === mode ? "border-[#45b8e0]" : "border-white/30"}`}>{value === mode ? <i className="size-1.5 rounded-full bg-[#45b8e0]" /> : null}</i>{label}
          </li>
        ))}
      </ul>
      {mode === "chosen" ? <p className="mt-2.5 min-h-10 rounded-lg border border-white/12 bg-[#0b0c0e] px-3 py-2 font-mono text-sm">{list}<span className="ml-0.5 inline-block h-4 w-0.5 bg-[#45b8e0] align-[-2px]" /></p> : null}
    </div>
  );
}

/** One setting: its own heading, pinned, with its own animation. */
function Scene({ scene, first }: { scene: (typeof SCENES)[number]; first: boolean }) {
  const track = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const [progress, setProgress] = useState(0);
  useScene(track, setProgress);
  /** Goes on past 1 while the finished scene is held: connections keep coming. */
  const p = reduced ? 0.999 : progress;
  const all = visits(scene.mode, p);
  const inn = all.filter((visit) => visit.result === "allowed").length;
  const out = all.filter((visit) => visit.result === "rejected").length;
  return (
    <div ref={track} className="relative motion-safe:h-[340svh] motion-safe:md:h-[370svh]">
      <div className="flex items-center overflow-hidden py-14 motion-safe:sticky motion-safe:top-0 motion-safe:h-svh motion-safe:pt-20 motion-safe:pb-4">
        <div className="mx-auto grid w-full max-w-[92rem] grid-cols-[minmax(0,1fr)] items-center gap-4 px-5 md:px-10 lg:grid-cols-[22rem_minmax(0,1fr)] lg:gap-14">
          <div>
            <SectionHead compact id={first ? "reach-title" : `reach-${scene.mode}`} note={scene.note} lines={scene.lines} ink="#ffffff" underline={scene.underline}>
              <p>{scene.text} <span className="text-white/65 max-md:hidden">{scene.inside}</span></p>
            </SectionHead>
            <Setting mode={scene.mode} p={p} />
          </div>
          <div role="img" aria-label={`${scene.lines.join(" ")} ${scene.text}`}>
            <ReachDiagram reach={scene.mode} p={p} className="block max-md:hidden" />
            <ReachDiagram reach={scene.mode} p={p} tall className="mx-auto block max-h-[calc(100svh-18.5rem)] md:hidden" />
            <p className="mt-3 flex justify-center gap-6 text-base font-bold md:mt-5 md:text-xl"><span className="text-[#ff8b8b]">{out} rejected</span><span className="text-[#6fe09a]">{inn} let in</span><span className="text-[#9fe0f7]">localhost: working</span></p>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function Reach() {
  const root = useRef<HTMLElement>(null);
  useBuildOnScroll(root);
  return (
    <section ref={root} id="reach" aria-labelledby="reach-title" className="paper-night relative text-white">
      <TornEdge color="#101217" seed={71} />
      {SCENES.map((scene, i) => <Scene key={scene.mode} scene={scene} first={i === 0} />)}
    </section>
  );
}

import { memo, useEffect, useRef, useState } from "react";
import LivePreview from "@/components/LivePreview";
import FileChip from "@/components/sketch/FileChip";
import SectionHead from "@/components/sketch/SectionHead";
import { Arrow, SketchFrame, TornEdge } from "@/components/sketch/Sketch";
import { Pencil, Ruler } from "@/components/sketch/Stationery";
import { FILES, TOTAL_CHARS, tokenize, typed, type Language } from "@/data/liveCode";
import { DEPLOY_STAGES } from "@/data/site";
import useBuildOnScroll from "@/hooks/useBuildOnScroll";
import useReducedMotion from "@/hooks/useReducedMotion";
import { MOTION_OK, ScrollTrigger, gsap, useGSAP } from "@/lib/gsap";

const TYPING_ENDS = 0.68;
const PUSH = "git push origin main";

const CodeLine = memo(function CodeLine({ text, language, upTo }: { text: string; language: Language; upTo?: number }) {
  let left = upTo ?? Infinity;
  return (
    <>
      {tokenize(text, language).map((token, i) => {
        const part = token.text.slice(0, Math.max(0, left));
        left -= token.text.length;
        return part ? <span key={i} className={token.kind}>{part}</span> : null;
      })}
    </>
  );
});

function Dots() {
  return <span aria-hidden="true" className="flex gap-1.5"><i className="size-2.5 rounded-full bg-red" /><i className="size-2.5 rounded-full bg-yellow" /><i className="size-2.5 rounded-full bg-green" /></span>;
}

function Editor({ chars }: { chars: number }) {
  const { active, files } = typed(chars);
  // A clicked tab stays open until the typist moves on to another file.
  const [picked, setPicked] = useState<{ tab: number; during: number } | null>(null);
  const tab = picked?.during === active ? picked.tab : active;
  const { done, partial } = files[tab];
  const file = FILES[tab];
  const writing = tab === active && chars < TOTAL_CHARS;

  // On short screens, keep the line being typed in view.
  const code = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const pre = code.current;
    const line = pre?.children[Math.min(done, file.lines.length - 1)] as HTMLElement | undefined;
    if (pre && line) pre.scrollTop = line.offsetTop + line.offsetHeight + 12 - pre.clientHeight;
  }, [done, file]);

  return (
    <div className="relative flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl bg-[#101320] text-[#e9ebf1] shadow-[0_30px_50px_-22px_rgb(0_0_0/0.8)]">
      <div className="flex items-center gap-3 border-b border-white/10 pl-4">
        <Dots />
        <div role="group" aria-label="Files" className="flex">
          {FILES.map((f, i) => (
            <button key={f.name} type="button" aria-pressed={i === tab} onClick={() => setPicked({ tab: i, during: active })} className={`min-h-11 border-b-2 px-2.5 font-mono text-xs md:px-4 md:text-sm ${i === tab ? "border-yellow text-white" : "border-transparent text-white/60 hover:text-white"}`}>
              {f.name}
            </button>
          ))}
        </div>
      </div>
      <pre ref={code} className="relative min-h-0 flex-1 overflow-hidden py-3 font-mono text-[0.6875rem] leading-[1.65] md:py-4 md:text-sm md:leading-[1.75]">
        {file.lines.map((line, i) => (
          <span key={i} className={`block px-3 md:px-4 ${writing && i === done ? "bg-white/7" : ""}`}>
            <span aria-hidden="true" className="mr-3 inline-block w-5 text-right text-white/30 select-none md:mr-5">{i + 1}</span>
            {i < done ? <CodeLine text={line} language={file.language} /> : i === done ? <CodeLine text={line} language={file.language} upTo={partial} /> : null}
            {writing && i === done ? <span className="caret" /> : null}
          </span>
        ))}
      </pre>
    </div>
  );
}

function Terminal({ progress }: { progress: number }) {
  const t = Math.max(0, (progress - TYPING_ENDS) / (0.96 - TYPING_ENDS));
  const command = PUSH.slice(0, Math.round(Math.min(1, t / 0.25) * PUSH.length));
  const passed = Math.floor(Math.max(0, (t - 0.28) / 0.66) * (DEPLOY_STAGES.length + 0.01));
  const live = passed >= DEPLOY_STAGES.length;
  return (
    <div className="relative overflow-hidden rounded-xl bg-[#07080d] font-mono text-xs text-[#dfe3ee] shadow-[0_30px_50px_-22px_rgb(0_0_0/0.8)] md:text-sm">
      <p className="flex items-center gap-3 border-b border-white/10 px-4 py-2 text-white/60"><Dots /> terminal</p>
      <div className="min-h-[6.75rem] px-4 py-3 md:min-h-[8.25rem]">
        <p><span className="text-yellow">$</span> {command}{command.length < PUSH.length ? <span className="caret" /> : null}</p>
        <ol aria-label="Deploy stages" className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
          {DEPLOY_STAGES.map((stage, i) => (
            <li key={stage} className={i < passed ? "text-[#8fe3a4]" : i === passed && t > 0.28 ? "text-yellow" : "text-white/35"}>{i < passed ? "✓" : "·"} {stage}</li>
          ))}
        </ol>
        <p className={`mt-2 font-medium ${live ? "text-[#8fe3a4]" : "invisible"}`}>● live at https://dunehouse.example</p>
      </div>
    </div>
  );
}

export default function Deploy() {
  const root = useRef<HTMLElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const [scrolled, setScrolled] = useState(0);
  useBuildOnScroll(root);

  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add(MOTION_OK, () => {
        ScrollTrigger.create({
          trigger: track.current,
          start: "top 35%",
          end: "bottom bottom",
          // Steps small enough to look like typing, large enough to skip needless renders.
          onUpdate: (self) => setScrolled(Math.round(self.progress * 700) / 700),
        });
      });
    },
    { scope: root },
  );

  const progress = reduced ? 1 : scrolled;
  const chars = Math.round(Math.min(1, progress / TYPING_ENDS) * TOTAL_CHARS);
  const { files } = typed(chars);
  const live = progress > 0.95;

  return (
    <section ref={root} id="deploy" aria-labelledby="deploy-title" className="paper-blueprint relative text-white">
      <TornEdge color="var(--color-blueprint)" seed={8} />
      <div className="relative mx-auto max-w-[88rem] px-5 pt-28 md:px-10 md:pt-40">
        <SectionHead id="deploy-title" note="sheet 3, scale 1:1" lines={["Behind the pixels,", "one git push."]} ink="#ffffff" underline="var(--color-yellow)">
          <p>Scroll to write the code. The preview is rendered from exactly those lines, then WebDep takes it through its seven stages.</p>
        </SectionHead>
      </div>
      <div ref={track} className="relative motion-safe:h-[300svh] motion-safe:md:h-[480svh]">
        <div className="flex items-center overflow-hidden py-20 motion-safe:sticky motion-safe:top-0 motion-safe:h-svh motion-safe:pt-24 motion-safe:pb-5">
          <div className="relative mx-auto grid w-full max-w-[88rem] grid-cols-[minmax(0,1fr)] gap-5 px-5 motion-safe:h-full motion-safe:grid-rows-[33%_minmax(0,1fr)] motion-safe:md:grid-rows-[46%_minmax(0,1fr)] md:px-10 lg:h-[min(44rem,82svh)] lg:grid-cols-[repeat(2,minmax(0,1fr))] lg:gap-10 motion-safe:lg:h-[min(44rem,82svh)] motion-safe:lg:grid-rows-1">
            <div className="grid min-h-0 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)_auto] gap-4 lg:gap-6">
              <Editor chars={chars} />
              <Terminal progress={progress} />
            </div>
            {/* A finished file is handed over to the preview. */}
            {reduced || live ? null : FILES.map((f, i) => files[i].done === f.lines.length ? <FileChip key={f.name} name={f.name} className="file-over" /> : null)}
            <div className="relative order-first min-h-0 lg:order-none">
              <span className="absolute -top-[3.4rem] left-0 hidden w-full lg:block" aria-hidden="true"><Ruler length={640} /></span>
              <div className="relative flex h-full flex-col motion-reduce:h-80 motion-reduce:lg:h-full bg-white">
                <p className="flex items-center gap-3 bg-night px-4 py-2 font-mono text-xs text-white">
                  <Dots />
                  <span className="truncate">{live ? "https://dunehouse.example" : "localhost, still on the desk"}</span>
                </p>
                <div className="relative min-h-0 flex-1 overflow-hidden">
                  <div className="h-[220%] w-[220%] origin-top-left scale-[0.4545] md:h-[143%] md:w-[143%] md:scale-[0.6993]">
                    <LivePreview html={files[0].done} css={files[1].done} js={files[2].done === FILES[2].lines.length} />
                  </div>
                </div>
                <SketchFrame seed={31} color="#ffffff" width={3} inset={-7} />
              </div>
              <div aria-hidden={!live} className={`absolute -right-1 -bottom-3 rotate-[-7deg] bg-yellow px-5 py-2 text-night transition-[scale,opacity] duration-300 ease-out md:right-6 md:-bottom-7 md:px-8 md:py-3 ${live ? "" : "scale-[2] opacity-0"}`}>
                <p className="headline text-2xl md:text-4xl">Healthy. Live.</p>
              </div>
              <div aria-hidden="true" className={`pointer-events-none absolute -bottom-16 left-6 hidden items-center gap-2 text-yellow transition-opacity duration-500 xl:flex ${progress > TYPING_ENDS ? "opacity-0" : ""}`}>
                <Arrow kind="curl" className="h-12 w-16 -scale-y-100" />
                <span className="hand text-2xl">really built from that code</span>
              </div>
            </div>
          </div>
          <span aria-hidden="true" className="absolute -right-24 bottom-[10%] hidden w-64 rotate-[250deg] 2xl:block"><Pencil color="#f0392b" /></span>
        </div>
      </div>
    </section>
  );
}

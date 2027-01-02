import { useRef, useState, type ReactNode } from "react";
import CopyCommand from "@/components/CopyCommand";
import InstallerTerminal from "@/components/InstallerTerminal";
import SectionHead from "@/components/sketch/SectionHead";
import { Arrow, TornEdge } from "@/components/sketch/Sketch";
import { PaperClip, Tape } from "@/components/sketch/Stationery";
import { GUIDE_URL } from "@/data/site";
import useBuildOnScroll from "@/hooks/useBuildOnScroll";
import useScene from "@/hooks/useScene";
import useReducedMotion from "@/hooks/useReducedMotion";

function Step({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return (
    <li data-ink="" className="flex gap-4">
      <span aria-hidden="true" className="headline text-5xl text-blue">{number}</span>
      <div className="min-w-0 flex-1 text-lg leading-relaxed"><b className="block text-2xl font-extrabold [font-stretch:85%]">{title}</b>{children}</div>
    </li>
  );
}

export default function Install() {
  const root = useRef<HTMLElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const [progress, setProgress] = useState(0);
  useBuildOnScroll(root);
  useScene(track, setProgress);

  const p = reduced ? 1 : Math.min(1, progress);
  return (
    <section ref={root} id="install" aria-labelledby="install-title" className="paper-lined relative">
      <TornEdge color="var(--page)" seed={21} />
      <div ref={track} className="relative motion-safe:h-[490svh] motion-safe:md:h-[540svh]">
        <div className="flex items-center overflow-hidden py-14 motion-safe:sticky motion-safe:top-0 motion-safe:h-svh motion-safe:pt-20 motion-safe:pb-4">
          <div className="mx-auto grid w-full max-w-[92rem] grid-cols-[minmax(0,1fr)] items-center gap-4 px-5 md:px-10 lg:grid-cols-[24rem_minmax(0,1fr)] lg:gap-14">
            <div>
              <SectionHead compact id="install-title" note="nothing to memorise" lines={["One command.", "It's all inside."]} underline="var(--color-blue)" />
              <CopyCommand className="mt-7 lg:mt-10" />
              <p className="mt-4 text-base leading-normal lg:mt-7 lg:text-xl lg:leading-relaxed">Run it on your Linux server and a menu opens. Pick a number and answer a few questions. <span className="text-graphite max-lg:hidden">Run it again later to update, check or remove WebDep.</span></p>
            </div>
            <div role="img" aria-label="The installer: pick Install Both in the menu, enter the panel address, a username and a password, and the panel is running." className="sheet relative rotate-[0.4deg] p-2 md:p-3.5">
              <Tape className="-top-3 -left-7 -rotate-[38deg] max-md:hidden" />
              <PaperClip className="absolute -top-6 right-10 z-20 w-7 max-md:hidden" color="#f0392b" />
              <div className="h-[calc(100svh-24.5rem)] min-h-64 lg:h-[min(calc(100svh-9rem),39rem)]">
                <InstallerTerminal p={p} />
              </div>
            </div>
          </div>
        </div>
      </div>

      <div data-scene="" className="relative mx-auto max-w-[92rem] px-5 pt-10 pb-24 md:px-10 md:pb-36">
        <div className="flex items-end gap-4"><p data-ink="" className="hand text-4xl md:text-5xl">And you&rsquo;re in:</p><Arrow kind="curl" className="h-14 w-20 text-red" /></div>
        <ol className="mt-8 grid gap-10 lg:grid-cols-3 lg:gap-12">
          <Step number={1} title="Open your panel">The installer ends with its address.</Step>
          <Step number={2} title="Sign in">With the username and password you chose. Pressed Enter instead? The installer shows you a generated one.</Step>
          <Step number={3} title="Turn on two-factor">Or add a passkey, both in My Account. Then put your first app online.</Step>
        </ol>
        <a href={GUIDE_URL} className="link mt-6 inline-block py-2 text-lg font-semibold">Read the guide</a>
      </div>
    </section>
  );
}

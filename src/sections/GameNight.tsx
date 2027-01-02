import { useRef, useState } from "react";
import BlockWorld from "@/components/BlockWorld";
import Gamer, { type Look } from "@/components/Gamer";
import SectionHead from "@/components/sketch/SectionHead";
import { Arrow, SketchFrame, TornEdge } from "@/components/sketch/Sketch";
import { Crayon, Tape } from "@/components/sketch/Stationery";
import useBuildOnScroll from "@/hooks/useBuildOnScroll";
import useReducedMotion from "@/hooks/useReducedMotion";
import { MOTION_OK, gsap, useGSAP } from "@/lib/gsap";

/** The host comes first. */
const CREW: Look[] = [
  { name: "Sam", skin: "#d39565", shirt: "#1f4bff", hair: "#3a2018", style: "mop", glasses: true },
  { name: "Mia", skin: "#f2c6a0", shirt: "#f0392b", hair: "#d9772b", style: "bun", laughing: true },
  { name: "Jay", skin: "#7a4a2c", shirt: "#ffc917", hair: "#1c1416", style: "curls" },
  { name: "Noor", skin: "#c98a5e", shirt: "#0f9d58", hair: "#2b1b3d", style: "long", laughing: true },
  { name: "Leo", skin: "#f0b98d", shirt: "#ff7a1a", hair: "#2f6fe0", style: "cap" },
];
const PLAYERS = CREW.map(({ name, shirt, skin }) => ({ name, color: shirt, skin }));
const ADDRESS = "sam-server.example:25565";

/** Shares of the scroll. */
const START_AT = 0.1;
const JOIN_AT = [0.16, 0.27, 0.35, 0.43, 0.51];
const BUILD = { from: 0.54, to: 0.9 };

const GAMES = ["Minecraft", "Palworld", "Valheim", "Counter-Strike 2", "Rust", "ARK", "Project Zomboid", "7 Days to Die", "Satisfactory", "Squad", "Factorio"];
const LABEL_COLORS = ["#ffe27a", "#bcd0ff", "#ffc3bc", "#bfe6cf"];

const FACTS = [
  { title: "No game host bill", text: "WebDep is free. The game runs on a server you already have." },
  { title: "Send one address", text: "Friends paste it into the game. They don't need a WebDep account." },
  { title: "Live console", text: "Watch who joins and type server commands from the browser." },
  { title: "Worlds are backed up", text: "Somebody brought too much TNT? Restore yesterday's world." },
];

export default function GameNight() {
  const root = useRef<HTMLElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const [scrolled, setScrolled] = useState({ running: false, joined: 0 });
  useBuildOnScroll(root);

  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add(MOTION_OK, () => {
        const pick = (selector: string) => gsap.utils.toArray<HTMLElement>(selector);
        const tl = gsap.timeline({
          defaults: { ease: "none" },
          scrollTrigger: {
            trigger: track.current,
            start: "top top",
            end: "bottom bottom",
            scrub: 0.4,
            onUpdate: ({ progress }) => {
              const next = { running: progress >= START_AT, joined: JOIN_AT.filter((time) => progress >= time + 0.03).length };
              setScrolled((old) => (old.running === next.running && old.joined === next.joined ? old : next));
            },
          },
        });
        tl.from("[data-island]", { y: 420, duration: 0.09, ease: "back.out(1.1)" }, START_AT)
          .to("[data-off]", { autoAlpha: 0, duration: 0.03 }, START_AT)
          .fromTo("[data-press]", { scale: 1 }, { scale: 0.9, duration: 0.02, yoyo: true, repeat: 1 }, START_AT - 0.04);
        pick("[data-friend]").forEach((friend, i) => {
          if (i === 0) return;
          // The address goes out as a ticket, the friend pops up, then their player drops into the world.
          const sent = JOIN_AT[i] - 0.07;
          tl.fromTo(`[data-ticket="${i}"]`, { left: "10%", top: "55%", rotation: -20 }, { left: `${10 + i * 20}%`, top: "20%", rotation: 12, duration: 0.06 }, sent)
            .fromTo(`[data-ticket="${i}"]`, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.01 }, sent)
            .to(`[data-ticket="${i}"]`, { autoAlpha: 0, scale: 0.4, duration: 0.015 }, sent + 0.06)
            .from(friend, { yPercent: 115, rotation: i % 2 ? 14 : -14, duration: 0.06, ease: "back.out(1.5)" }, sent + 0.05);
        });
        pick("[data-avatar]").sort((a, b) => Number(a.dataset.avatar) - Number(b.dataset.avatar)).forEach((avatar, i) => {
          tl.from(avatar, { y: -330, duration: 0.05, ease: "bounce.out" }, JOIN_AT[i] + 0.02).from(avatar, { autoAlpha: 0, duration: 0.005 }, JOIN_AT[i] + 0.02);
        });
        const blocks = pick("[data-build]").sort((a, b) => Number(a.dataset.build) - Number(b.dataset.build));
        const step = (BUILD.to - BUILD.from) / blocks.length;
        blocks.forEach((block, i) => {
          tl.from(block, { y: -260, duration: 0.03, ease: "power2.in" }, BUILD.from + i * step).from(block, { autoAlpha: 0, duration: 0.005 }, BUILD.from + i * step);
        });
        tl.from("[data-gg]", { scale: 2.6, rotation: 24, autoAlpha: 0, duration: 0.03, ease: "power3.in" }, 0.93).to({}, { duration: 0.04 }, 0.96);
      });
    },
    { scope: root },
  );

  const running = reduced || scrolled.running;
  const joined = reduced ? CREW.length : scrolled.joined;
  const log = [
    running ? "Server started on port 25565" : "Press Start when you are ready",
    ...CREW.slice(0, joined).map((friend) => `${friend.name} joined the game`),
  ].slice(-4);

  return (
    <section ref={root} id="games" aria-labelledby="games-title" className="paper-arcade relative text-white">
      <TornEdge color="#2a1a5c" seed={27} />
      <div className="relative mx-auto max-w-[88rem] px-5 pt-24 md:px-10 md:pt-28">
        <span data-drift="90" className="absolute top-44 right-10 hidden w-56 rotate-[155deg] lg:block"><Crayon color="#ffc917" /></span>
        <SectionHead id="games-title" note="game servers" lines={["One friend hosts.", "Everybody plays."]} ink="#ffffff" underline="#ff7565">
          <p>Pick a game, press Start, send the address. It runs on your own server, so there is no game host to pay.</p>
        </SectionHead>
      </div>

      <div ref={track} className="relative motion-safe:h-[260svh] motion-safe:md:h-[310svh]">
        <div className="flex items-center overflow-hidden py-16 motion-safe:sticky motion-safe:top-0 motion-safe:h-svh motion-safe:pt-20 motion-safe:pb-4">
          <div className="mx-auto grid w-full max-w-[88rem] grid-cols-[minmax(0,1fr)] gap-5 px-5 md:px-10 lg:grid-cols-[19rem_minmax(0,1fr)] lg:items-center lg:gap-12">

            {/* Sam's panel */}
            <div className="relative order-last lg:order-none">
              <p className="hand mb-3 hidden -rotate-2 items-end gap-2 text-3xl text-[#ffd95a] lg:flex">Sam&rsquo;s own server <Arrow kind="down" className="h-12 w-7" /></p>
              <div className="overflow-hidden rounded-2xl border border-white/12 bg-panel-card p-4 text-panel-text shadow-[0_24px_40px_-18px_rgb(0_0_0/0.8)] md:p-5" style={{ backgroundImage: "linear-gradient(180deg, rgb(116 192 68 / .3), transparent 110px)" }}>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="flex items-center gap-2 font-display text-2xl leading-none tracking-wide uppercase md:text-3xl"><i className={`size-2.5 rounded-full transition-colors ${running ? "bg-[#3fce72]" : "bg-[#8d8f95]"}`} />Block island</p>
                    <p className="mt-1 text-sm text-panel-muted">{running ? "Running" : "Stopped"} · {joined} of 10 players</p>
                  </div>
                  <span data-press="" className={`rounded-full px-4 py-1.5 text-sm font-bold ${running ? "bg-white/10 text-white" : "bg-[#3fce72] text-night"}`}>{running ? "Stop" : "Start"}</span>
                </div>
                <p className="mt-3 truncate rounded-lg bg-white/7 px-3 py-2 font-mono text-xs md:text-sm">{ADDRESS}</p>
                <ol aria-label="Game console" className="mt-3 h-[3.25rem] overflow-hidden rounded-lg bg-[#0b0c0e] px-3 py-2 font-mono text-xs leading-[1.125rem] text-[#8fe3a4] lg:h-[5.75rem] lg:leading-5">
                  {log.slice(-4).map((line, i, shown) => <li key={line} className={i < shown.length - 2 ? "max-lg:hidden" : ""}><span className="text-white/35">&gt;</span> {line}</li>)}
                </ol>
              </div>
            </div>

            {/* The big screen and the sofa */}
            <div role="img" aria-label="Five friends with headsets play together in a block world that runs on Sam's server" className="relative">
              <div className="relative rounded-[1.25rem] bg-[#100a24] p-2 shadow-[0_30px_60px_-20px_rgb(0_0_0/0.8)] md:p-3.5">
                <div className="relative aspect-[8/5] overflow-hidden rounded-xl lg:aspect-auto lg:h-[min(54svh,34rem)]">
                  <BlockWorld players={PLAYERS} />
                  <div data-off="" className="absolute inset-0 grid place-items-center bg-[#0b0717] motion-reduce:hidden">
                    <p className="font-mono text-sm text-white/70 md:text-lg">waiting for Sam to press Start<span className="caret" /></p>
                  </div>
                  <p className="absolute top-3 left-3 rounded-lg bg-black/60 px-3 py-1.5 text-sm font-bold md:text-base">{joined} online</p>
                </div>
                <div data-gg="" className="absolute -top-6 -right-2 rotate-[8deg] bg-[#fffdf7] px-5 py-2 text-[#dd3524] md:-right-8 md:px-7 md:py-3">
                  <SketchFrame seed={71} color="#dd3524" width={4} inset={4} double />
                  <p className="headline text-3xl md:text-5xl">Good game!</p>
                </div>
              </div>
              <div className="relative z-10 -mt-7 md:-mt-14">
                {CREW.slice(1).map((friend, i) => (
                  <span key={friend.name} data-ticket={i + 1} className="invisible absolute z-20 -translate-1/2 bg-[#ffe27a] px-3 py-1.5 text-night shadow-[0_10px_16px_-8px_rgb(0_0_0/0.7)] motion-reduce:hidden">
                    <span className="hand block text-lg whitespace-nowrap md:text-2xl">join my server!</span>
                  </span>
                ))}
                <ul className="grid grid-cols-5 overflow-hidden px-[2%] pt-5">
                  {CREW.map((friend, i) => (
                    <li key={friend.name} data-friend="" className="relative">
                      <Gamer look={friend} className="mx-auto w-[92%] max-w-[9.5rem]" />
                      <span className={`relative mx-auto -mt-1 block w-fit rounded-lg px-2 text-sm font-bold md:px-4 md:py-0.5 md:text-base ${i ? "bg-[#100a24] text-white" : "bg-[#ffc917] text-night"}`}>{friend.name}{i ? "" : <span className="max-md:hidden">, the host</span>}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="relative mx-auto max-w-[88rem] px-5 pt-10 pb-32 md:px-10 md:pb-44">
        <dl className="grid gap-x-10 gap-y-8 sm:grid-cols-2 lg:grid-cols-4">
          {FACTS.map((fact) => (
            <div key={fact.title} className="border-t-2 border-dashed border-white/35 pt-4">
              <dt className="headline text-2xl md:text-3xl">{fact.title}</dt>
              <dd className="mt-2 text-lg leading-relaxed text-white/85">{fact.text}</dd>
            </div>
          ))}
        </dl>
        <div data-scene="" className="mt-16 md:mt-24">
          <h3 className="hand -rotate-1 text-3xl md:text-4xl">What are we playing?</h3>
          <ul className="mt-6 flex flex-wrap gap-x-4 gap-y-5">
            {GAMES.map((game, i) => (
              <li key={game} data-paste={i % 2 ? "right" : "left"}>
                <span className="lift relative block px-5 py-3 text-lg font-extrabold text-night [font-stretch:85%] md:text-xl" style={{ background: LABEL_COLORS[i % LABEL_COLORS.length], rotate: `${((i * 5) % 7) - 3}deg` }}>
                  <Tape className="-top-3 left-1/2 w-14 -translate-x-1/2" color="rgba(255,255,255,.55)" />
                  {game}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-10 max-w-[60ch] text-lg leading-relaxed text-white/85">Any other game with a SteamCMD server works too. Bigger games are hungry: Valheim wants about 4 GB of memory, 7 Days to Die about 8 GB.</p>
        </div>
      </div>
    </section>
  );
}

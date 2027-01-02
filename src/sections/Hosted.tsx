import { useRef, type ReactNode } from "react";
import SectionHead from "@/components/sketch/SectionHead";
import { Arrow, SketchFrame, TornEdge } from "@/components/sketch/Sketch";
import { Marker, PushPin } from "@/components/sketch/Stationery";
import { SITE_BOX, SiteFinal } from "@/components/TeaSite";
import useBuildOnScroll from "@/hooks/useBuildOnScroll";

/** An app card as the panel draws it (public/js/app_cards.js). */
function AppCard({ name, server, tone, status = "#3fce72", numbers, facts, logo }: { name: string; server: string; tone: string; status?: string; numbers: [string, string, number][]; facts: string; logo: string }) {
  return (
    <div className="relative w-full overflow-hidden rounded-2xl border border-white/10 bg-panel-card p-4 text-panel-text shadow-[0_18px_28px_-14px_rgb(0_0_0/0.7)]" style={{ backgroundImage: `linear-gradient(180deg, color-mix(in srgb, ${tone} 28%, transparent), transparent 90px)` }}>
      <span aria-hidden="true" className="absolute -top-3 right-2 font-display text-[7rem] leading-none opacity-20" style={{ color: tone }}>{logo}</span>
      <p className="flex items-center gap-2 font-display text-2xl leading-none tracking-wide uppercase"><i className="size-2 rounded-full" style={{ background: status }} />{name}</p>
      <p className="mt-1 text-xs text-panel-muted">{server}</p>
      <dl className="mt-4 grid grid-cols-3 gap-3">
        {numbers.map(([label, value, part]) => (
          <div key={label}>
            <dt className="text-xs text-panel-muted">{label}</dt>
            <dd className="font-display text-xl leading-tight">{value}</dd>
            <i aria-hidden="true" className="mt-1 block h-1 rounded-full" style={{ background: `linear-gradient(${tone}, ${tone}) 0 / ${part}% 100% no-repeat rgb(255 255 255 / .08)` }} />
          </div>
        ))}
      </dl>
      <p className="mt-3 text-xs text-panel-muted">{facts}</p>
    </div>
  );
}

const pen = { "data-draw": "", className: "redraw", pathLength: 1, fill: "none", stroke: "#23262e", strokeWidth: 3.5, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };

/** A made-up block world: an isometric island. */
function GameArt() {
  const cubes: [number, number, string, string, string][] = [
    [250, 150, "#7fce52", "#8a5a34", "#6d4425"], [310, 180, "#7fce52", "#8a5a34", "#6d4425"], [190, 180, "#7fce52", "#8a5a34", "#6d4425"], [250, 210, "#7fce52", "#8a5a34", "#6d4425"],
    [370, 210, "#4fb3e8", "#3a8fc2", "#2f78a6"], [130, 210, "#f4d27a", "#d9b257", "#bf9741"], [310, 240, "#7fce52", "#8a5a34", "#6d4425"], [190, 240, "#7fce52", "#8a5a34", "#6d4425"], [250, 270, "#7fce52", "#8a5a34", "#6d4425"],
    [250, 92, "#8a5a34", "#7a4d2b", "#63391c"], [250, 34, "#3f9a45", "#2f7c36", "#25662c"],
  ];
  return (
    <svg aria-hidden="true" viewBox="0 0 500 350" className="block h-full w-full bg-[#aee0ff]" preserveAspectRatio="xMidYMid slice">
      <circle cx="420" cy="62" r="32" fill="#ffc917" />
      {cubes.map(([x, y, top, left, right]) => (
        <g key={`${x}-${y}`}>
          <path d={`M${x} ${y}l60 30-60 30-60-30z`} fill={top} />
          <path d={`M${x - 60} ${y + 30}l60 30v58l-60-30z`} fill={left} />
          <path d={`M${x + 60} ${y + 30}l-60 30v58l60-30z`} fill={right} />
        </g>
      ))}
      <path {...pen} d="M70 240L250 332L430 240M250 34L310 64V120M190 64L250 94L310 64M250 94V150" />
    </svg>
  );
}

function BotArt() {
  return (
    <svg aria-hidden="true" viewBox="0 0 500 350" className="block h-full w-full bg-[#cfc2ff]" preserveAspectRatio="xMidYMid slice">
      <rect x="150" y="96" width="200" height="150" rx="34" fill="#8b5cff" />
      <rect x="176" y="130" width="148" height="76" rx="26" fill="#23262e" />
      <circle cx="220" cy="168" r="13" fill="#ffc917" /><circle cx="282" cy="168" r="13" fill="#ffc917" />
      <path {...pen} d="M250 96C252 76 240 66 250 46M150 160C116 164 104 196 84 176M350 160C386 158 392 124 418 138" />
      <circle cx="250" cy="42" r="11" fill="#f0392b" />
      <path d="M330 30h130a14 14 0 0 1 14 14v34a14 14 0 0 1-14 14h-98l-26 22 4-22h-10a14 14 0 0 1-14-14V44a14 14 0 0 1 14-14" fill="#fffdf7" />
      <text x="344" y="71" fontFamily="var(--font-hand)" fontWeight="700" fontSize="30" fill="#23262e">still awake</text>
      <path {...pen} d="M176 246C174 276 180 284 176 300M324 246C326 274 320 284 324 300" />
    </svg>
  );
}

function DataArt() {
  const rows = ["oolong, 4", "mint, 2", "honey, 7", "oolong, 1"];
  return (
    <svg aria-hidden="true" viewBox="0 0 500 350" className="block h-full w-full bg-[#ffdf80]" preserveAspectRatio="xMidYMid slice">
      <rect x="76" y="40" width="348" height="250" fill="#fffdf7" />
      <rect x="76" y="40" width="348" height="50" fill="#3567c9" />
      <text x="96" y="75" fontFamily="var(--font-hand)" fontWeight="700" fontSize="31" fill="#fff">orders</text>
      {rows.map((row, i) => <text key={i} x="96" y={124 + i * 48} fontFamily="var(--font-hand)" fontWeight="600" fontSize="29" fill="#23262e">{`${i + 1}.  ${row}`}</text>)}
      <path {...pen} d="M76 40H424V290H76V40M78 138H422M78 186H422M78 236H422M290 92V288" />
    </svg>
  );
}

const SITE = <svg aria-hidden="true" viewBox={SITE_BOX} className="block h-full w-full bg-[#12382c]" preserveAspectRatio="xMidYMin slice"><SiteFinal /></svg>;

interface Sheet {
  title: string;
  text: string;
  uses: string;
  note: string;
  turn: string;
  art: ReactNode;
  card: ReactNode;
  from: "left" | "right";
  place: string;
  pin: string;
}

const SHEETS: Sheet[] = [
  {
    title: "A website", text: "A shop, a blog, an API. Node, Python, Go, Rust, Java, PHP or plain static files.", uses: "Git deploys, domain, HTTPS", note: "live, with HTTPS", turn: "-1.2deg", art: SITE, from: "left", place: "md:col-span-7", pin: "#f0392b",
    card: <AppCard name="fern-kettle" server="My server" tone="#5fbf4a" logo="JS" numbers={[["CPU", "0.4%", 4], ["Memory", "86 MB", 12], ["Disk", "142 MB", 8]]} facts="fernandkettle.example · HTTPS on" />,
  },
  {
    title: "A game server", text: "Minecraft, Palworld, Valheim, Counter-Strike 2, Factorio and more, with a live console.", uses: "Game catalog, console, backups", note: "friday night!", turn: "1.6deg", art: <GameArt />, from: "right", place: "md:col-span-5 md:mt-24", pin: "#1f4bff",
    card: <AppCard name="Block island" server="My server" tone="#74c044" logo="MC" numbers={[["CPU", "18%", 18], ["Memory", "2.1 GB", 52], ["Disk", "1.3 GB", 20]]} facts="Port 25565 · open to everyone" />,
  },
  {
    title: "A database", text: "Opened in a few clicks. Your apps connect privately, and backups run on a schedule.", uses: "PostgreSQL, scheduled backups", note: "never lose an order", turn: "1.1deg", art: <DataArt />, from: "left", place: "md:col-span-5", pin: "#0f9d58",
    card: <AppCard name="orders" server="My server" tone="#6fa8dc" logo="PG" numbers={[["CPU", "0.2%", 2], ["Memory", "64 MB", 9], ["Disk", "310 MB", 14]]} facts="This server only" />,
  },
  {
    title: "A bot that never sleeps", text: "APIs, workers and chat bots that stay on, with their logs and a console in the browser.", uses: "Services, logs, uptime checks", note: "restarts itself", turn: "-1.5deg", art: <BotArt />, from: "right", place: "md:col-span-7 md:mt-16", pin: "#ff7a1a",
    card: <AppCard name="night-bot" server="Frankfurt" tone="#5b9bff" logo="PY" numbers={[["CPU", "0.1%", 1], ["Memory", "41 MB", 6], ["Disk", "58 MB", 3]]} facts="Up 99.98% in the last 30 days" />,
  },
];

export default function Hosted({ onOpenDemo }: { onOpenDemo: () => void }) {
  const root = useRef<HTMLElement>(null);
  useBuildOnScroll(root);
  return (
    <section ref={root} id="hosted" aria-labelledby="hosted-title" className="paper-kraft relative">
      <TornEdge color="var(--color-kraft)" seed={12} />
      <div className="relative mx-auto max-w-[88rem] px-5 pt-24 pb-28 md:px-10 md:pt-28 md:pb-32">
        <span data-drift="110" className="absolute top-44 right-10 hidden w-72 rotate-[145deg] lg:block"><Marker color="#0f9d58" /></span>
        <SectionHead id="hosted-title" note="room for everything" lines={["Websites, games,", "bots, databases."]} underline="#fffdf7">
          <p>Four examples, each on a sheet, with the card you would see in the panel.</p>
        </SectionHead>

        <ol className="mt-20 grid gap-x-12 gap-y-20 md:mt-28 md:grid-cols-12 md:gap-y-28">
          {SHEETS.map((sheet, i) => (
            <li key={sheet.title} data-scene="" className={`relative ${sheet.place}`}>
              <article data-paste={sheet.from} className="group relative">
                <div style={{ rotate: sheet.turn }}>
                  <div className="lift sheet relative p-3 pb-7 md:p-5 md:pb-9">
                    <PushPin color={sheet.pin} className="absolute -top-6 left-1/2 z-10 w-9 md:w-11" />
                    <div className="relative aspect-[19/12] overflow-hidden">
                      <div className="h-full transition-transform duration-700 ease-out group-hover:scale-[1.04]">{sheet.art}</div>
                    </div>
                    <div className="relative z-10 -mt-20 ml-auto w-[16.5rem] max-w-[88%] rotate-2 transition-transform duration-500 ease-out group-hover:-translate-y-4 group-hover:rotate-0 md:-mr-10 md:w-80">{sheet.card}</div>
                    <div className="mt-6 flex items-start gap-4 px-2 md:gap-6">
                      <span aria-hidden="true" className="hand shrink-0 text-6xl text-red md:text-7xl">{i + 1}</span>
                      <div>
                        <h3 className="headline text-3xl md:text-5xl">{sheet.title}</h3>
                        <p className="mt-3 max-w-[42ch] text-base leading-relaxed md:text-lg">{sheet.text}</p>
                        <p className="mt-3 font-semibold text-graphite">Uses: {sheet.uses}</p>
                      </div>
                    </div>
                  </div>
                </div>
                <div aria-hidden="true" className={`absolute -bottom-14 flex items-center gap-2 ${i % 2 ? "right-4 flex-row-reverse" : "left-8"}`}>
                  <Arrow kind="curl" className={`h-12 w-16 ${i % 2 ? "-scale-y-100" : "-scale-100"}`} />
                  <span data-ink="" className="hand -rotate-3 text-2xl md:text-3xl">{sheet.note}</span>
                </div>
              </article>
            </li>
          ))}
        </ol>

        <div data-scene="" className="mt-28 md:mt-36">
          <div className="relative mx-auto max-w-3xl px-6 py-12 text-center md:py-16">
            <SketchFrame seed={44} width={3.5} wobble={5} double />
            <p className="headline text-4xl md:text-6xl">Your app goes here.</p>
            <p data-ink="" className="mx-auto mt-4 max-w-md text-lg">See how the panel feels first. The demo runs in your browser with made-up data.</p>
            <button data-ink="" type="button" onClick={onOpenDemo} className="sticker mt-7 rotate-1 bg-yellow text-night transition-transform hover:rotate-0">Try the live demo</button>
          </div>
        </div>
      </div>
    </section>
  );
}

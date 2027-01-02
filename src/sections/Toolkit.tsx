import { useRef, type ReactNode } from "react";
import SectionHead from "@/components/sketch/SectionHead";
import { TornEdge } from "@/components/sketch/Sketch";
import { Crayon, Eraser, Marker, PaperClip, Tape } from "@/components/sketch/Stationery";
import useBuildOnScroll from "@/hooks/useBuildOnScroll";
import { roughEllipse, roughRect } from "@/lib/rough";

/** One tool: a piece of paper with a drawing. Pointing at it redraws the drawing. */
function Tool({ title, text, aside, from, className = "", art, children }: {
  title: string;
  text: string;
  aside: string;
  from: "left" | "right" | "down";
  className?: string;
  art: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div data-scene="" className={`relative ${className}`}>
      <article data-paste={from} className="group relative h-full">
        <div className="lift sheet relative flex h-full flex-col">
          <div className="lit relative overflow-hidden">{art}</div>
          <div className="px-6 pt-4 pb-6 md:px-8 md:pb-8">
            <h3 className="headline text-3xl md:text-4xl">{title}</h3>
            <p className="mt-3 max-w-[44ch] text-base leading-relaxed md:text-lg">{text}</p>
            <p className="hand mt-3 -rotate-1 text-2xl text-blue origin-left transition-[scale] duration-300 ease-out group-hover:scale-110">{aside}</p>
          </div>
        </div>
        {children}
      </article>
    </div>
  );
}

const pen = (color: string, width = 4) => ({ "data-draw": "", className: "redraw", pathLength: 1, fill: "none", stroke: color, strokeWidth: width, strokeLinecap: "round" as const, strokeLinejoin: "round" as const });
const label = { fontFamily: "var(--font-hand)", fontWeight: 600, fill: "var(--color-ink)" };

const BRANCHES = ["M30 120C160 112 300 126 430 118S660 120 740 116", "M150 118C196 112 200 56 260 52S430 58 470 54 530 112 580 117", "M300 121C340 126 350 184 400 188S600 180 690 186"];
const COMMITS: [number, number, string][] = [[96, 118, "#1f4bff"], [226, 120, "#1f4bff"], [300, 52, "#f0392b"], [420, 56, "#f0392b"], [620, 118, "#1f4bff"], [450, 187, "#0f9d58"], [560, 184, "#0f9d58"]];

function GitArt() {
  return (
    <svg aria-hidden="true" viewBox="0 0 780 240" className="paper-dots block h-auto w-full">
      <path {...pen("#1f4bff", 7)} d={BRANCHES[0]} />
      <path {...pen("#f0392b", 7)} d={BRANCHES[1]} />
      <path {...pen("#0f9d58", 7)} d={BRANCHES[2]} />
      {COMMITS.map(([x, y, color]) => <circle key={`${x}-${y}`} data-ink="" cx={x} cy={y} r="11" fill="#fffdf7" stroke={color} strokeWidth="6" />)}
      <g data-ink="" {...label} fontSize="27">
        <text x="276" y="32" fill="#f0392b">new menu page</text>
        <text x="410" y="224" fill="#0f9d58">fix the footer</text>
        <text x="660" y="94" fill="#1f4bff">main</text>
      </g>
    </svg>
  );
}

function HttpsArt() {
  return (
    <svg aria-hidden="true" viewBox="0 0 420 240" className="block h-auto w-full bg-[#bfe6cf]">
      <path {...pen("#23262e", 9)} d="M166 112C160 30 262 26 256 112" />
      <rect x="142" y="108" width="138" height="104" rx="14" fill="#0f9d58" />
      <path {...pen("#23262e", 3.5)} d={roughRect(140, 106, 142, 108, 7, 3)} />
      <path {...pen("#fffdf7", 11)} d="M178 160L202 184L246 136" />
      <text data-ink="" x="26" y="58" fontSize="28" transform="rotate(-7 26 58)" {...label}>https://</text>
      <text data-ink="" x="296" y="196" fontSize="28" transform="rotate(-5 296 196)" {...label}>your.site</text>
    </svg>
  );
}

function RollbackArt() {
  return (
    <div aria-hidden="true" className="relative aspect-[420/240] w-full bg-[#ffd0c9]">
      {[3, 2, 1, 0].map((back) => (
        <div
          key={back}
          className="absolute top-[17%] left-[28%] h-[86%] w-[46%] origin-bottom-left bg-sheet p-3 shadow-[0_2px_6px_rgb(35_38_46/0.25)] transition-transform duration-500 ease-out [transform:rotate(calc(var(--n)*-4deg))] group-hover:[transform:rotate(calc(var(--n)*-11deg))]"
          style={{ "--n": back } as React.CSSProperties}
        >
          <p className="hand text-2xl md:text-3xl">release {24 - back}</p>
          <span className={`mt-2 block h-2 w-3/4 rounded-full ${back ? "bg-ink/15" : "bg-green"}`} />
          <span className="mt-2 block h-2 w-1/2 rounded-full bg-ink/15" />
        </div>
      ))}
      <PaperClip className="absolute top-[3%] left-[34%] w-[6%]" color="#f0392b" />
    </div>
  );
}

const EXTRAS = ["File editor in the browser", "Environment variables", "Push-to-deploy webhooks", "Audit log", "Discord and Slack alerts", "One-click Node.js, Python, Java, Go and Rust", "Port manager", "Move apps between servers", "Panel themes", "Maintenance mode", "Private Git tokens", "iPhone app (build it yourself)"];

const ROLL = roughEllipse(50, 50, 46, 46, 3);

export default function Toolkit() {
  const root = useRef<HTMLElement>(null);
  useBuildOnScroll(root);
  return (
    <section ref={root} id="toolkit" aria-labelledby="toolkit-title" className="paper-graph relative">
      <TornEdge color="var(--page)" seed={61} />
      <div className="relative mx-auto max-w-[88rem] px-5 pt-24 pb-32 md:px-10 md:pt-36 md:pb-48">
        <span data-drift="90" className="absolute top-40 right-4 hidden w-72 rotate-[160deg] lg:block"><Marker color="#ff7a1a" /></span>
        <span data-drift="130" className="absolute top-72 right-28 hidden w-52 rotate-[200deg] lg:block"><Crayon color="#1f4bff" /></span>
        <SectionHead id="toolkit-title" note="the small print, in a good way" lines={["Also in", "the box."]} underline="var(--color-blue)">
          <p>All of it in one Rust program. No Docker, no extra services to look after.</p>
        </SectionHead>

        <div className="mt-20 grid gap-x-10 gap-y-16 md:mt-28 md:grid-cols-12 md:items-start md:gap-y-24">
          <Tool className="md:col-span-5" from="left" title="Deploys from Git" text="Link a repository and push. Turn on deploys for every push, or press the button yourself." aside="busy? cancel a deploy halfway" art={<GitArt />}>
            <Tape className="-top-3 left-8 -rotate-6" />
          </Tool>
          <Tool className="md:col-span-4 md:mt-10" from="down" title="HTTPS, handled" text="Point a domain at your server. Caddy gets the certificate and keeps it fresh." aside="free, for every domain" art={<HttpsArt />} />
          <Tool className="md:col-span-3 md:-mt-4" from="right" title="Easy to erase" text="Go back to an earlier release in one click." aside="the newest 5 stay" art={<RollbackArt />}>
            <span className="absolute -right-4 -bottom-6 w-28 rotate-12"><Eraser /></span>
          </Tool>
        </div>
        <div data-scene="" className="relative z-10 mt-20 md:mt-28">
          <h3 className="hand -rotate-1 text-3xl md:text-4xl">and also</h3>
          <ul className="mt-6 flex max-w-[70rem] flex-wrap gap-x-4 gap-y-4">
            {EXTRAS.map((extra, i) => <li key={extra} data-paste={i % 2 ? "right" : "left"}><span className="lift block px-4 py-2.5 text-base font-bold text-night md:text-lg" style={{ background: ["#ffe27a", "#bcd0ff", "#ffc3bc", "#bfe6cf"][i % 4], rotate: `${((i * 5) % 5) - 2}deg` }}>{extra}</span></li>)}
          </ul>
        </div>
        <svg aria-hidden="true" viewBox="0 0 100 100" className="pointer-events-none absolute right-[4%] bottom-16 w-28 opacity-25 md:w-44">
          <path d={ROLL} fill="none" stroke="#7a4b1d" strokeWidth="2.5" />
          <circle cx="50" cy="50" r="40" fill="none" stroke="#7a4b1d" strokeWidth=".8" />
        </svg>
      </div>
    </section>
  );
}

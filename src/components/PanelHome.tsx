import type { ReactNode } from "react";
import { hatch, roughLine, roughRect, smooth } from "@/lib/rough";

/**
 * The panel's Home page, drawn twice on the same measurements: a pencil wireframe and the finished screen.
 * Follows public/css/home.css and variables.css of the panel (Charcoal theme).
 */
export const PANEL_BOX = "0 0 900 580";

const KINDS = [
  { name: "Websites", tone: "#4d8dff", count: 4, icon: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20M12 2a15 15 0 0 0 0 20 15 15 0 0 0 0-20M2 12h20" },
  { name: "Services", tone: "#8b5cff", count: 3, icon: "M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3M7.5 9.5 10 12l-2.5 2.5M12.5 15h4" },
  { name: "Games", tone: "#2fd072", count: 1, icon: "M6 11h4M8 9v4M15 12h.01M18 10h.01M7 5h10a4 4 0 0 1 4 4l1 7a3 3 0 0 1-5 2l-2-2H9l-2 2a3 3 0 0 1-5-2l1-7a4 4 0 0 1 4-4" },
  { name: "Databases", tone: "#f2d21b", count: 2, icon: "M3 5a9 3 0 1 0 18 0a9 3 0 1 0-18 0M21 12c0 1.7-4 3-9 3s-9-1.3-9-3M3 5v14c0 1.7 4 3 9 3s9-1.3 9-3V5" },
];
const NAV = ["Home", "Websites", "Services", "Games", "Databases", "Uptime", "Admin"];
const METERS = [
  { label: "CPU", value: "12%", sub: "4 cores", pct: 0.12 },
  { label: "Memory", value: "38%", sub: "3.0 of 8 GB", pct: 0.38 },
  { label: "Disk free", value: "112 GB", sub: "160 GB total", pct: 0.3 },
];
const DEPLOYS = [
  { name: "fern-kettle", by: "Deploy by admin", when: "2m ago", tone: "#5fbf4a" },
  { name: "orders-api", by: "Deploy by mira", when: "1h ago", tone: "#5b9bff" },
  { name: "night-bot", by: "Deploy by admin", when: "5h ago", tone: "#d9a07a" },
  { name: "docs", by: "Rollback by mira", when: "1d ago", tone: "#4fc08d" },
];
const NET_IN = "M50 486C80 470 98 492 126 474S176 440 206 458 262 486 292 452 348 428 378 448 434 470 462 436 510 430 530 444";
const kindX = (i: number) => 28 + i * 214;

/** Only the big shapes: enough to read as a page, calm enough to sit beside the headline. */
export function PanelWireframe() {
  const line = { fill: "none", stroke: "#3a3f4b", strokeWidth: 2.2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, pathLength: 1, "data-hero-draw": "" };
  const light = { ...line, stroke: "#a9adb6" };
  const blue = { ...line, stroke: "var(--color-blue)", strokeWidth: 3 };
  const box = (x: number, y: number, w: number, h: number, seed: number) => roughRect(x, y, w, h, seed, 1, false);
  return (
    <svg aria-hidden="true" viewBox={PANEL_BOX} className="relative block h-auto w-full">
      <path {...line} d={box(5, 5, 890, 570, 2)} />
      <path {...line} d={roughLine(6, 62, 894, 62, 4, 1)} />
      <path {...light} d={roughLine(28, 34, 120, 34, 5, 1)} />
      <path {...line} d={roughLine(28, 118, 290, 118, 11, 1)} strokeWidth={5} />
      {KINDS.map((kind, i) => <path key={kind.name} {...line} d={box(kindX(i), 150, 200, 98, 20 + i)} />)}
      {KINDS.map((kind, i) => <path key={kind.name} {...light} d={roughLine(kindX(i) + 18, 180, kindX(i) + 98, 180, 30 + i, 1)} />)}
      <path {...line} d={box(28, 264, 524, 290, 61)} />
      <path {...light} d={roughLine(50, 296, 170, 296, 62, 1)} />
      <path {...blue} d={NET_IN} />
      <path {...line} d={box(568, 264, 304, 290, 80)} />
      {DEPLOYS.map((deploy, i) => <path key={deploy.name} {...light} d={roughLine(590, 346 + i * 54, 760, 346 + i * 54, 90 + i, 1)} />)}
    </svg>
  );
}

/** What the crayons fill in, in order. Same boxes and colours as the finished screen. */
const CRAYONS: [number, number, number, number, string][] = [
  [14, 14, 872, 40, "#6b7280"],
  ...KINDS.map((kind, i): [number, number, number, number, string] => [kindX(i) + 10, 161, 180, 76, kind.tone]),
  [40, 277, 500, 264, "#2bb8cf"],
  [580, 277, 280, 264, "#ff5cc8"],
];

/** Crayon colouring, to go under the pencil lines. Paper-coloured specks on top give it a waxy grain. */
export function PanelCrayon() {
  return (
    <svg aria-hidden="true" viewBox={PANEL_BOX} className="absolute inset-0 block h-full w-full motion-reduce:hidden">
      <defs>
        <pattern id="wax" width="46" height="38" patternUnits="userSpaceOnUse" patternTransform="rotate(-14)">
          <path d="M3 5h4M15 2h3M28 8h6M40 4h3M8 14h2M20 16h5M35 18h3M2 24h5M14 27h3M27 25h2M39 29h5M7 34h3M22 35h6M36 11h2M11 21h2" stroke="var(--color-sheet)" strokeWidth="1.7" strokeLinecap="round" opacity=".8" />
        </pattern>
      </defs>
      {CRAYONS.map(([x, y, w, h, color], i) => (
        <path key={i} data-crayon="" d={hatch(x, y, w, h, h > 200 ? 13 : 10, i + 3)} pathLength={1} fill="none" stroke={color} strokeWidth={h > 200 ? 15 : 12} strokeLinecap="round" strokeLinejoin="round" opacity=".82" />
      ))}
      <rect width="900" height="580" fill="url(#wax)" />
    </svg>
  );
}

/** What the code puts on the paper: when (share of the hero's scroll), the line that does it, and where it lands. */
export const PIECES: { at: number; code: string; x: number; y: number; w: number; h: number; draw: ReactNode }[] = [
  { at: 0.15, code: "<nav>Home, Websites, Games</nav>", x: 182, y: 18, w: 592, h: 32, draw: NAV.map((item, i) => <text key={item} x={12 + i * 83} y="21" fontSize="14" fontWeight={i ? 500 : 800}>{item}</text>) },
  { at: 0.19, code: "<h1>Welcome back, admin</h1>", x: 22, y: 84, w: 312, h: 52, draw: <text x="10" y="40" fontFamily="var(--font-display)" fontSize="40" letterSpacing=".8">Welcome back, <tspan fill="var(--color-blue)">admin</tspan></text> },
  ...KINDS.map((kind, i) => ({
    at: 0.24 + i * 0.04,
    code: `<article>${kind.name}: ${kind.count}</article>`,
    x: kindX(i) + 16, y: 164, w: 132, h: 70,
    draw: <><text x="12" y="28" fontFamily="var(--font-display)" fontSize="23" letterSpacing=".8">{kind.name}</text><text x="12" y="60" fontFamily="var(--font-display)" fontSize="31">{kind.count}</text><circle cx="40" cy="49" r="4.5" fill="var(--color-green)" /><text x="51" y="54" fontSize="14">running</text></>,
  })),
  { at: 0.41, code: "<h2>My server</h2>", x: 46, y: 276, w: 126, h: 34, draw: <text x="10" y="26" fontFamily="var(--font-display)" fontSize="26" letterSpacing=".8">My server</text> },
  ...METERS.map((meter, i) => ({
    at: 0.45 + i * 0.03,
    code: `<meter>${meter.label}: ${meter.value}</meter>`,
    x: 46 + i * 166, y: 322, w: 148, h: 52,
    draw: <><text x="10" y="26" fontSize="14">{meter.label}</text><text x="138" y="28" textAnchor="end" fontFamily="var(--font-display)" fontSize="27">{meter.value}</text><path d="M10 41h128" stroke="var(--color-ink)" strokeOpacity=".15" strokeWidth="5" strokeLinecap="round" /><path d={`M10 41h${128 * meter.pct}`} stroke="var(--color-green)" strokeWidth="5" strokeLinecap="round" /></>,
  })),
  { at: 0.53, code: "<h2>Last deployments</h2>", x: 584, y: 276, w: 192, h: 34, draw: <text x="10" y="26" fontFamily="var(--font-display)" fontSize="25" letterSpacing=".8">Last deployments</text> },
  ...DEPLOYS.map((deploy, i) => ({
    at: 0.55 + i * 0.02,
    code: `<li>${deploy.name}, ${deploy.when}</li>`,
    x: 584, y: 324 + i * 54, w: 272, h: 42,
    draw: <><rect x="10" y="10" width="22" height="22" rx="6" fill={deploy.tone} /><text x="44" y="27" fontSize="15" fontWeight="700">{deploy.name}</text><text x="262" y="27" textAnchor="end" fontSize="13" opacity=".7">{deploy.when}</text></>,
  })),
];

/** The pieces themselves: paper cut-outs, still without the panel's colours. Painting comes last. */
export function PanelPieces() {
  return (
    <svg aria-hidden="true" viewBox={PANEL_BOX} className="absolute inset-0 block h-full w-full motion-reduce:hidden" fontFamily="var(--font-sans)" fill="var(--color-ink)">
      {PIECES.map((piece, i) => (
        <g key={piece.code} transform={`translate(${piece.x} ${piece.y})`}>
          <g data-piece="">
            <rect x="2" y="3" width={piece.w} height={piece.h} rx="3" opacity=".16" />
            <path d={roughRect(0, 0, piece.w, piece.h, 120 + i, 1, false)} fill="var(--color-sheet)" stroke="var(--color-ink)" strokeOpacity=".3" />
            {piece.draw}
            <rect x={piece.w / 2 - 17} y="-7" width="34" height="11" transform={`rotate(${i % 2 ? 5 : -6} ${piece.w / 2} 0)`} fill="#ffd95a" opacity=".85" />
          </g>
        </g>
      ))}
    </svg>
  );
}

const SWIPES = [64, 176, 288, 400, 512];

/** Broad brush swipes, left to right and back. Used as a mask, so the screen appears where the paint goes. */
function PaintMask() {
  const swipe = (y: number, i: number, inset = 0, bend = 1) => {
    const points: [number, number][] = [[-30 + inset, y + 8 * bend], [240, y - 9 * bend], [520, y + 7 * bend], [930 - inset, y - 6 * bend]];
    return smooth(i % 2 ? points.reverse() : points);
  };
  const line = { pathLength: 1, fill: "none", stroke: "#fff" };
  return (
    <mask id="paint" maskUnits="userSpaceOnUse" x="0" y="0" width="900" height="580">
      {SWIPES.map((y, i) => (
        <g key={y}>
          <path {...line} data-swipe="" d={swipe(y, i)} strokeWidth="112" />
          {[-60, -50, 50, 60, 68].map((edge, j) => <path key={edge} {...line} data-bristle={i} d={swipe(y + edge, i, 12 + ((i * 5 + j * 7) % 6) * 7, 1.3)} strokeWidth={j % 2 ? 9 : 5} strokeLinecap="round" />)}
        </g>
      ))}
      <rect data-coat="" width="900" height="580" fill="#fff" />
    </mask>
  );
}

/** The finished screen. The paint mask only belongs to the hero; anywhere else it is `plain`. */
export function PanelScreen({ plain = false }: { plain?: boolean }) {
  const display = "var(--font-display)";
  return (
    <svg role="img" aria-label="The WebDep panel's Home page: websites, services, games and databases running, the server's CPU, memory, disk and network, and the last deployments" viewBox={PANEL_BOX} className="block h-auto w-full" fontFamily="var(--font-sans)">
      <defs>
        {plain ? null : <PaintMask />}
        {[...KINDS.map((k) => k.tone), "#22d3ee", "#ff5cc8"].map((tone) => (
          <linearGradient key={tone} id={`wash-${tone.slice(1)}`} x1="0" x2="0" y1="0" y2="1">
            <stop stopColor={tone} stopOpacity=".2" />
            <stop offset=".8" stopColor={tone} stopOpacity="0" />
          </linearGradient>
        ))}
        <linearGradient id="net-fill" x1="0" x2="0" y1="0" y2="1">
          <stop stopColor="#45b8e0" stopOpacity=".35" />
          <stop offset="1" stopColor="#45b8e0" stopOpacity="0" />
        </linearGradient>
      </defs>
      <g mask={plain ? undefined : "url(#paint)"}>
      <rect x="5" y="5" width="890" height="570" rx="16" fill="#0e0f12" />
      <image href="./images/logo.png" x="24" y="17" width="34" height="34" />
      <text x="66" y="42" fontFamily={display} fontSize="25" fill="#eceae7" letterSpacing="1">WebDep</text>
      {NAV.map((item, i) => (
        <text key={item} x={190 + i * 82} y="39" fontSize="13" fontWeight="600" fill={i ? "#a1a2a7" : "#eceae7"}>{item}</text>
      ))}
      <path d="M190 56h34" stroke="#45b8e0" strokeWidth="3" strokeLinecap="round" />
      <circle cx="862" cy="33" r="16" fill="#1e2025" />
      <text x="862" y="38" textAnchor="middle" fontSize="12" fontWeight="700" fill="#eceae7">AD</text>
      <path d="M5 62h890" stroke="#fff" strokeOpacity=".08" />
      <text x="28" y="96" fontSize="13" fill="#a1a2a7">Your server is online</text>
      <text x="28" y="132" fontFamily={display} fontSize="38" fill="#eceae7" letterSpacing=".8">
        Welcome back, <tspan fill="#45b8e0">admin</tspan>
      </text>
      {KINDS.map((kind, i) => (
        <g key={kind.name} transform={`translate(${kindX(i)} 150)`}>
          <rect width="200" height="98" rx="16" fill="#16181c" />
          <rect width="200" height="98" rx="16" fill={`url(#wash-${kind.tone.slice(1)})`} stroke="#fff" strokeOpacity=".08" />
          <path d={kind.icon} transform="translate(132 2) scale(2.7)" fill="none" stroke={kind.tone} strokeWidth="1.2" opacity=".3" />
          <text x="18" y="36" fontFamily={display} fontSize="23" fill="#eceae7" letterSpacing=".8">{kind.name}</text>
          <text x="18" y="80" fontFamily={display} fontSize="33" fill="#eceae7">{kind.count}</text>
          <circle cx="47" cy="70" r="4" fill="#3fce72" />
          <text x="58" y="75" fontSize="13" fill="#a1a2a7">running</text>
        </g>
      ))}
      <rect x="28" y="264" width="524" height="290" rx="16" fill="#16181c" />
      <rect x="28" y="264" width="524" height="290" rx="16" fill="url(#wash-22d3ee)" stroke="#fff" strokeOpacity=".08" opacity=".8" />
      <circle cx="54" cy="292" r="4.5" fill="#3fce72" />
      <text x="68" y="301" fontFamily={display} fontSize="26" fill="#eceae7" letterSpacing=".8">My server</text>
      <text x="532" y="298" textAnchor="end" fontSize="13" fill="#a1a2a7">Up 41 days</text>
      {METERS.map((meter, i) => (
        <g key={meter.label} transform={`translate(${50 + i * 166} 320)`}>
          <text y="26" fontSize="13" fill="#a1a2a7">{meter.label}</text>
          <text x="142" y="28" textAnchor="end" fontFamily={display} fontSize="29" fill="#eceae7">{meter.value}</text>
          <rect y="42" width="142" height="5" rx="2.5" fill="#fff" opacity=".08" />
          <rect y="42" width={142 * meter.pct} height="5" rx="2.5" fill="#3fce72" />
          <text y="66" fontSize="12" fill="#8d8f95">{meter.sub}</text>
        </g>
      ))}
      <text x="50" y="418" fontSize="13" fill="#a1a2a7">Network</text>
      <path d={`${NET_IN}V520H50Z`} fill="url(#net-fill)" />
      <path d={NET_IN} fill="none" stroke="#45b8e0" strokeWidth="2.5" />
      <path d="M50 506C90 500 120 510 160 500S240 498 290 504 400 488 440 496 500 490 530 494" fill="none" stroke="#a778ff" strokeWidth="2" />
      <path d="M50 520h480" stroke="#fff" strokeOpacity=".1" />
      <rect x="568" y="264" width="304" height="290" rx="16" fill="#16181c" />
      <rect x="568" y="264" width="304" height="290" rx="16" fill="url(#wash-ff5cc8)" stroke="#fff" strokeOpacity=".08" opacity=".8" />
      <text x="588" y="301" fontFamily={display} fontSize="24" fill="#eceae7" letterSpacing=".8">Last deployments</text>
      {DEPLOYS.map((deploy, i) => (
        <g key={deploy.name} transform={`translate(588 ${320 + i * 54})`}>
          <path d="M0 0h264" stroke="#fff" strokeOpacity=".08" />
          <rect x="4" y="16" width="24" height="24" rx="7" fill={deploy.tone} />
          <circle cx="48" cy="22" r="4" fill="#3fce72" />
          <text x="58" y="27" fontSize="14" fontWeight="700" fill="#eceae7">{deploy.name}</text>
          <text x="44" y="43" fontSize="12" fill="#a1a2a7">{deploy.by}</text>
          <text x="264" y="31" textAnchor="end" fontSize="12" fill="#a1a2a7">{deploy.when}</text>
        </g>
      ))}
      </g>
    </svg>
  );
}

import { clamp } from "@/components/panel/kit";
import { makeRoute } from "@/lib/route";

export type Reach = "local" | "chosen" | "public";

const GREEN = "#3fce72";
const RED = "#ff6b6b";
const BLUE = "#45b8e0";
const AMBER = "#f2b04a";

export const OUTSIDE = [
  { ip: "203.0.113.5", who: "office" },
  { ip: "203.0.113.18", who: "a friend" },
  { ip: "198.51.100.66", who: "stranger" },
  { ip: "192.0.2.44", who: "stranger" },
];
const APPS = [
  { name: "Payments API", type: "App", port: 3000, tone: "#5fbf4a" },
  { name: "Block island", type: "Game server", port: 25565, tone: "#b6d65a" },
  { name: "orders-db", type: "Database", port: 5432, tone: "#6fa8dc" },
];

const seg = (p: number, from: number, to: number) => clamp((p - from) / (to - from));
const smooth = (t: number) => t * t * (3 - 2 * t);

export interface Visit {
  /** How far the slot for this address is open, 0 to 1. */
  open: number;
  /** How far the connection has come, 0 to 1. Turned away at the gate when the slot is shut. */
  trip: number;
  /** What the address shows next to its name. */
  result: "" | "rejected" | "allowed";
}

/** One trip after another, with a pause in between. Over 1 is the pause. */
const again = (turn: number) => (turn <= 1 ? clamp(turn) : Math.min(1, turn % 1.7));

/** What each outside address is doing at `p`, for each of the three settings. */
export function visits(reach: Reach, p: number): Visit[] {
  return OUTSIDE.map((_, i) => {
    if (reach === "local") {
      // One after the other they try, and every one is turned away.
      const turn = (p - 0.1 - i * 0.16) / 0.2;
      return { open: 0, trip: again(turn), result: turn > 0.62 ? "rejected" : "" };
    }
    if (reach === "chosen") {
      // An address is typed into the list, its slot opens, it gets in. The strangers never do.
      const from = i < 2 ? 0.2 + i * 0.24 : 0.62 + (i - 2) * 0.1;
      const turn = (p - from - 0.06) / 0.18;
      const trip = again(turn);
      return { open: i < 2 ? smooth(seg(p, from, from + 0.06)) : 0, trip, result: i < 2 ? (turn > 0.3 ? "allowed" : "") : turn > 0.62 ? "rejected" : "" };
    }
    const open = i < 2 ? 1 : smooth(seg(p, 0.08 + (i - 2) * 0.08, 0.2 + (i - 2) * 0.08));
    return { open, trip: p < 0.16 ? 0 : (p * 2.6 + i * 0.27) % 1, result: open > 0.9 ? "allowed" : "" };
  });
}

/** Two drawings of the same thing: side by side, and top to bottom for phones. */
const WIDE = {
  box: "0 0 760 410",
  chip: { w: 198, h: 44 },
  ips: [70, 156, 242, 328].map((y) => ({ x: 12, y })),
  shell: { x: 336, y: 34, w: 412, h: 362 },
  slots: [92, 178, 264, 350].map((y) => ({ x: 336, y })),
  across: false,
  cards: [46, 164, 282].map((y) => ({ x: 446, y, w: 204, h: 102 })),
  bus: 699,
  tag: { x: 658, y: 200 },
  inlet: [398, 215] as [number, number],
};
const TALL = {
  box: "0 0 360 620",
  chip: { w: 164, h: 42 },
  ips: [{ x: 8, y: 30 }, { x: 188, y: 30 }, { x: 8, y: 84 }, { x: 188, y: 84 }],
  shell: { x: 8, y: 196, w: 344, h: 416 },
  slots: [34, 214, 128, 308].map((x) => ({ x, y: 196 })),
  across: true,
  cards: [262, 378, 494].map((y) => ({ x: 40, y, w: 206, h: 102 })),
  bus: 306,
  tag: { x: 265, y: 414 },
  inlet: [180, 234] as [number, number],
};

function plan(tall: boolean) {
  const L = tall ? TALL : WIDE;
  const middle = (i: number) => L.cards[i].y + L.cards[i].h / 2;
  const entry = (slot: { x: number; y: number }) => (tall ? makeRoute([slot.x, slot.y], [[slot.x, slot.y + 30], [L.inlet[0], L.inlet[1] - 24], L.inlet]) : makeRoute([slot.x, slot.y], [[slot.x + 34, slot.y], [slot.x + 24, L.inlet[1]], L.inlet]));
  const toCard = (i: number): [number, number][][] => (tall
    ? [[[110, 234], [24, 226], [24, 262]], [[24, middle(i) - 8]], [[24, middle(i)], [26, middle(i)], [40, middle(i)]]]
    : [[[L.inlet[0] + 26, L.inlet[1]], [L.inlet[0] + 18, middle(i)], [L.cards[i].x, middle(i)]]]);
  return {
    L,
    lead: L.slots.map((slot, i) => (tall ? makeRoute([slot.x, L.ips[i].y + L.chip.h], [[slot.x, slot.y]]) : makeRoute([L.ips[i].x + L.chip.w, slot.y], [[slot.x, slot.y]]))),
    entry: L.slots.map(entry),
    fan: L.cards.map((_, i) => makeRoute(L.inlet, ...toCard(i))),
    full: L.slots.map((slot, i) => {
      const start: [number, number] = tall ? [slot.x, slot.y] : [slot.x, slot.y];
      const inn: [number, number][] = tall ? [[slot.x, slot.y + 30], [L.inlet[0], L.inlet[1] - 24], L.inlet] : [[slot.x + 34, slot.y], [slot.x + 24, L.inlet[1]], L.inlet];
      return makeRoute(start, inn, ...toCard((i + (tall ? 0 : 1)) % 3));
    }),
    // Inside, every app reaches every other one: card, localhost, next card.
    inside: [[0, 2], [1, 0], [2, 1]].map(([from, to]) => makeRoute([L.cards[from].x + L.cards[from].w, middle(from)], [[L.bus, middle(from)]], [[L.bus, middle(to)]], [[L.cards[to].x + L.cards[to].w, middle(to)]])),
    branches: L.cards.map((card, i) => `M${card.x + card.w} ${middle(i)}H${L.bus}`),
    trunk: `M${L.bus} ${middle(0)}V${middle(2)}`,
  };
}
const PLANS = { wide: plan(false), tall: plan(true) };

function Pulse({ at, color, opacity = 1 }: { at: [number, number]; color: string; opacity?: number }) {
  return <g transform={`translate(${at[0]} ${at[1]})`} fill={color} opacity={opacity}><circle r="10" fillOpacity=".22" /><circle r="5" /></g>;
}

/** The server as a box, its apps inside, and the outside world at the gate. Everything follows `p`. */
export default function ReachDiagram({ reach, p, tall = false, className = "" }: { reach: Reach; p: number; tall?: boolean; className?: string }) {
  const { L, lead, entry, fan, full, inside, branches, trunk } = PLANS[tall ? "tall" : "wide"];
  const all = visits(reach, p);
  const some = Math.max(...all.map((visit) => visit.open));
  const home = reach === "local" ? 1 : 0.55;
  const tone = reach === "public" ? AMBER : reach === "chosen" ? GREEN : BLUE;
  const chosen = all.filter((visit) => visit.open > 0.9).length;
  const fact = reach === "local" ? "Only this server" : reach === "public" ? "Everyone" : chosen ? `${chosen} address${chosen > 1 ? "es" : ""}` : "Chosen addresses";
  const sans = "var(--font-sans)";
  const mono = "var(--font-mono)";
  return (
    <svg aria-hidden="true" viewBox={L.box} className={`w-full ${className}`}>
      <text x={L.ips[0].x + 2} y={tall ? 20 : 24} fontFamily={sans} fontSize="14" fontWeight="700" fill="#a1a2a7">Outside</text>
      <rect x={L.shell.x} y={L.shell.y} width={L.shell.w} height={L.shell.h} rx="20" fill={BLUE} fillOpacity={0.04 + home * 0.05} stroke={reach === "public" ? AMBER : BLUE} strokeOpacity={reach === "local" ? 0.85 : 0.5} strokeWidth="2.5" />
      <text x={tall ? 24 : L.shell.x + 8} y={tall ? 232 : 24} fontFamily={sans} fontSize="14" fontWeight="700" fill="#7fd0ec">{tall ? "" : "Inside your VPS"}</text>

      {lead.map((route, i) => <path key={i} d={route.d} fill="none" stroke="#fff" strokeOpacity=".14" strokeWidth="2" />)}
      {entry.map((route, i) => <path key={i} d={route.d} fill="none" stroke={GREEN} strokeWidth="2.5" strokeOpacity={0.6 * all[i].open} />)}
      {fan.map((route, i) => <path key={i} d={route.d} fill="none" stroke={GREEN} strokeWidth="2.5" strokeOpacity={0.6 * some} />)}

      {/* Localhost: the line every app is on */}
      <g stroke={BLUE} strokeWidth={reach === "local" ? 4 : 2.5} strokeOpacity={home} fill="none" strokeLinecap="round">{branches.map((d) => <path key={d} d={d} />)}<path d={trunk} /></g>
      {inside.map((route, i) => { const t = (p * 5 + i / 3) % 1; return <Pulse key={i} at={route.at(t)} color="#9fe0f7" opacity={clamp(Math.min(t, 1 - t) * 10) * home} />; })}

      {/* The gate */}
      {L.across ? <rect x={L.shell.x + 8} y={L.shell.y - 7} width={L.shell.w - 16} height="14" rx="7" fill="#23262d" stroke="#fff" strokeOpacity=".2" /> : <rect x={L.shell.x - 7} y={L.shell.y + 18} width="14" height={L.shell.h - 36} rx="7" fill="#23262d" stroke="#fff" strokeOpacity=".2" />}
      {L.slots.map((slot, i) => {
        const shut = 17 * (1 - all[i].open);
        const hit = all[i].result === "rejected" ? 1 : 0;
        return (
          <g key={i} transform={`translate(${slot.x} ${slot.y})${L.across ? " rotate(90)" : ""}`}>
            <rect x="-7.5" y="-17" width="15" height="34" fill="#0e0f12" />
            <rect x="-7" y="-17" width="14" height={shut} rx="2" fill={RED} /><rect x="-7" y={17 - shut} width="14" height={shut} rx="2" fill={RED} />
            {hit && all[i].open < 0.5 ? <path d="M-28-7l14 14m0-14l-14 14" stroke={RED} strokeWidth="4.5" strokeLinecap="round" /> : null}
          </g>
        );
      })}

      {/* Outside addresses */}
      {OUTSIDE.map(({ ip, who }, i) => {
        const { x, y } = L.ips[i];
        const { result } = all[i];
        const color = result === "allowed" ? GREEN : result === "rejected" ? RED : "#8d8f95";
        return (
          <g key={ip} transform={`translate(${x} ${y})`}>
            <rect width={L.chip.w} height={L.chip.h} rx="10" fill="#1e2025" stroke={result ? color : "#fff"} strokeOpacity={result ? 0.7 : 0.14} strokeWidth="1.5" />
            <circle cx="15" cy={L.chip.h / 2} r="4.5" fill={color} />
            <text x="28" y={L.chip.h / 2 - 2} fontFamily={mono} fontSize="13" fontWeight="500" fill="#eceae7">{ip}</text>
            <text x="28" y={L.chip.h / 2 + 13} fontFamily={sans} fontSize="11.5" fontWeight={result ? 700 : 400} fill={result ? color : "#a1a2a7"}>{result ? `${who}: ${result}` : who}</text>
          </g>
        );
      })}

      {/* Apps */}
      {L.cards.map((card, i) => (
        <g key={APPS[i].name} transform={`translate(${card.x} ${card.y})`}>
          <rect x="-4" y="-4" width={card.w + 8} height={card.h + 8} rx="18" fill="none" stroke={tone} strokeWidth="4" strokeOpacity=".28" />
          <rect width={card.w} height={card.h} rx="15" fill="#16181c" /><rect width={card.w} height={card.h} rx="15" fill={APPS[i].tone} fillOpacity=".13" stroke={APPS[i].tone} strokeOpacity=".45" />
          <circle cx="18" cy="24" r="4.5" fill={GREEN} />
          <text x="30" y="32" fontFamily="var(--font-display)" fontSize="24" letterSpacing=".8" fill="#fff">{APPS[i].name}</text>
          <text x="16" y="53" fontFamily={sans} fontSize="12.5" fill="#a1a2a7">{APPS[i].type} · port {APPS[i].port}</text>
          <path d={`M16 65H${card.w - 16}`} stroke="#fff" strokeOpacity=".1" />
          <text x="16" y="87" fontFamily={sans} fontSize="14" fontWeight="700" fill={tone}>{fact}</text>
        </g>
      ))}
      <g transform={`translate(${L.tag.x} ${L.tag.y})`}><rect width="82" height="30" rx="8" fill="#123340" stroke={BLUE} strokeWidth="1.5" /><text x="41" y="19.5" textAnchor="middle" fontFamily={mono} fontSize="12.5" fontWeight="500" fill="#bfe9f8">localhost</text></g>

      {/* Connections from outside, on top */}
      {all.map((visit, i) => {
        if (visit.trip <= 0 || visit.trip >= 1) return null;
        if (visit.open < 0.5) {
          const t = Math.min(1, visit.trip / 0.62);
          return <Pulse key={i} at={lead[i].at(t * 0.93)} color={visit.trip > 0.62 ? RED : "#c9ccd3"} opacity={1 - seg(visit.trip, 0.66, 0.9)} />;
        }
        const at = visit.trip < 0.35 ? lead[i].at(visit.trip / 0.35) : full[i].at((visit.trip - 0.35) / 0.65);
        return <Pulse key={i} at={at} color={GREEN} opacity={clamp(Math.min(visit.trip, 1 - visit.trip) * 12)} />;
      })}
    </svg>
  );
}

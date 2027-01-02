import { roughEllipse, roughLine, roughRect, scribble, smooth } from "@/lib/rough";

/** The example site of the story, in three layers on the same measurements: pencil, colour blocks, finished page. */
export const SITE_BOX = "0 0 1200 750";

const ARCH = "M700 500V325a215 215 0 0 1 430 0V500Z";
const BODY = "M790 466C772 380 824 332 915 332S1058 380 1040 466Q1036 484 1018 484H812Q794 484 790 466Z";
const SPOUT = "M808 446C758 438 750 392 716 364L742 344C770 370 778 396 820 402Z";
const HANDLE = "M836 346C832 226 998 226 994 346";
const CUP = "M1052 430H1116Q1116 482 1084 482T1052 430Z";
const STEAM = [smooth([[722, 330], [708, 302], [730, 276], [714, 244]]), smooth([[744, 322], [736, 296], [756, 272], [744, 238]])];
const LEAF = "M0 0C14 -22 14 -50 0 -74C-14 -50 -14 -22 0 0Z";
const SPRIG: [number, number, number][] = [[758, 214, -50], [770, 190, 22], [738, 250, -74], [1078, 236, 58], [1062, 208, -8], [1098, 274, 82]];

const TEAS = [
  { x: 50, name: "Smoked oolong", notes: "Cedar, plum, slow finish", price: "$14", tile: "#f3c14b", tea: "#8a3f14" },
  { x: 421, name: "Mint & moss", notes: "Cool, green, a bit wild", price: "$12", tile: "#9fcfae", tea: "#4f7f2a" },
  { x: 792, name: "Burnt honey", notes: "Toast, amber, spice", price: "$16", tile: "#f29a68", tea: "#b5571a" },
];

export function SitePencil() {
  const line = { fill: "none", stroke: "#3a3f4b", strokeWidth: 3.6, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, pathLength: 1, "data-pencil": "" };
  const thin = { ...line, strokeWidth: 2.4, opacity: 0.7 };
  return (
    <g className="motion-reduce:hidden">
      <path {...line} d={roughRect(10, 10, 1180, 730, 3, 4)} />
      <path {...line} d={roughLine(12, 86, 1188, 84, 4, 4)} />
      <path {...line} d={roughEllipse(68, 48, 18, 18, 5)} />
      <path {...line} d={scribble(98, 38, 120, 20, 9, 6)} />
      {[560, 650, 740].map((x, i) => <path key={x} {...line} d={roughLine(x, 48, x + 56, 47, 7 + i)} />)}
      <path {...line} d={roughRect(1036, 28, 114, 40, 10, 3)} />
      <path {...thin} d={roughRect(50, 122, 210, 34, 11, 3)} />
      <path {...line} d={scribble(50, 176, 540, 62, 17, 12)} />
      <path {...line} d={scribble(50, 268, 330, 62, 11, 13)} />
      <path {...line} d={roughLine(50, 366, 540, 365, 14)} />
      <path {...line} d={roughLine(50, 394, 470, 393, 15)} />
      <path {...line} d={roughRect(50, 428, 178, 54, 16, 3)} />
      <path {...thin} d={roughLine(262, 456, 392, 455, 17)} />
      <path {...line} d={ARCH} />
      <path {...line} d={BODY} />
      <path {...line} d={SPOUT} />
      <path {...line} d={HANDLE} />
      <path {...line} d={CUP} />
      <path {...thin} d={roughEllipse(915, 334, 62, 12, 18)} />
      {STEAM.map((d) => <path key={d} {...thin} d={d} />)}
      {SPRIG.map(([x, y, turn]) => <path key={`${x}-${y}`} {...thin} d={LEAF} transform={`translate(${x} ${y}) rotate(${turn})`} />)}
      {TEAS.map((tea, i) => (
        <g key={tea.x}>
          <path {...line} d={roughRect(tea.x, 536, 352, 172, 20 + i, 4)} />
          <path {...thin} d={roughRect(tea.x + 14, 550, 128, 144, 24 + i, 3)} />
          <path {...thin} d={roughLine(tea.x + 16, 552, tea.x + 140, 692, 28 + i)} />
          <path {...thin} d={roughLine(tea.x + 140, 552, tea.x + 16, 692, 31 + i)} />
          <path {...line} d={roughLine(tea.x + 164, 582, tea.x + 320, 581, 34 + i)} />
          <path {...thin} d={roughLine(tea.x + 164, 610, tea.x + 290, 609, 37 + i)} />
          <path {...line} d={roughEllipse(tea.x + 312, 668, 19, 19, 40 + i)} />
        </g>
      ))}
    </g>
  );
}

export function SiteColour() {
  return (
    <g>
      <rect data-block="" x="10" y="10" width="1180" height="730" rx="14" fill="#10332a" />
      <rect data-block="" data-for="nav" x="1036" y="28" width="114" height="40" rx="20" fill="#f6ecd6" />
      <path data-block="" data-for="picture" d={ARCH} fill="#f3c14b" />
      <rect data-block="" data-for="text" x="50" y="122" width="210" height="34" rx="17" fill="#1f5142" />
      <rect data-block="" data-for="title" x="50" y="170" width="560" height="74" rx="8" fill="#f6ecd6" />
      <rect data-block="" data-for="title" x="50" y="260" width="350" height="74" rx="8" fill="#f6ecd6" />
      <rect data-block="" data-for="button" x="50" y="428" width="178" height="54" rx="27" fill="#e2452f" />
      <g data-block="" data-for="picture">
        <path d={HANDLE} fill="none" stroke="#1b1f24" strokeWidth="16" strokeLinecap="round" />
        <path d={SPOUT} fill="#c93522" />
        <path d={BODY} fill="#e2452f" />
      </g>
      <path data-block="" data-for="picture" d={CUP} fill="#f6ecd6" />
      {TEAS.map((tea, i) => <rect key={tea.x} data-block="" data-for={`tea-${i}`} x={tea.x} y="536" width="352" height="172" rx="20" fill="#f6ecd6" />)}
      {TEAS.map((tea, i) => <rect key={tea.x} data-block="" data-for={`tea-${i}`} x={tea.x + 14} y="550" width="128" height="144" rx="12" fill={tea.tile} />)}
      {TEAS.map((tea, i) => <circle key={tea.x} data-block="" data-for={`tea-${i}`} cx={tea.x + 312} cy="668" r="20" fill="#10332a" />)}
    </g>
  );
}

/** A glass of tea seen from slightly above. */
function Glass({ x, tea }: { x: number; tea: string }) {
  return (
    <g transform={`translate(${x} 550)`}>
      <ellipse cx="66" cy="118" rx="42" ry="9" fill="#000" opacity=".14" />
      <path d="M30 42H98L90 104Q88 116 64 116T38 104Z" fill="#fff" opacity=".5" />
      <path d="M34 62H94L89 102Q87 112 64 112T39 102Z" fill={tea} />
      <ellipse cx="64" cy="62" rx="30" ry="6.5" fill="#fff" opacity=".28" />
      <ellipse cx="64" cy="42" rx="34" ry="7.5" fill="none" stroke="#fff" strokeWidth="3" opacity=".85" />
      <path d="M40 54L45 100" stroke="#fff" strokeWidth="4" strokeLinecap="round" opacity=".55" />
      <path d={LEAF} transform="translate(74 62) rotate(38) scale(.5)" fill="#2f6b46" />
      <path d={LEAF} transform="translate(72 63) rotate(-16) scale(.38)" fill="#3f8558" />
    </g>
  );
}

export function SiteFinal() {
  return (
    <g fontFamily="var(--font-sans)" fill="#f6ecd6">
      <defs>
        <linearGradient id="tea-page" x1="0" y1="0" x2="1" y2="1"><stop stopColor="#15402f" /><stop offset="1" stopColor="#0b2620" /></linearGradient>
        <linearGradient id="tea-sky" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#fbd774" /><stop offset=".75" stopColor="#f0a03c" /></linearGradient>
        <linearGradient id="tea-pot" x1="0" y1="0" x2="1" y2=".7"><stop stopColor="#f5664c" /><stop offset=".5" stopColor="#de412b" /><stop offset="1" stopColor="#99261a" /></linearGradient>
        <linearGradient id="tea-table" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#8a4a22" /><stop offset="1" stopColor="#67330f" /></linearGradient>
        <clipPath id="tea-arch"><path d={ARCH} /></clipPath>
      </defs>
      <rect data-part="page" x="10" y="10" width="1180" height="730" rx="14" fill="url(#tea-page)" />

      <g data-part="nav">
      <path d={LEAF} transform="translate(66 64) rotate(-28) scale(.44)" fill="#9fcfae" />
      <path d={LEAF} transform="translate(67 64) rotate(30) scale(.36)" fill="#f3c14b" />
      <text x="92" y="56" fontSize="25" fontWeight="800" letterSpacing="-.6">Fern &amp; Kettle</text>
      <g fontSize="17" fontWeight="500">
        <text x="560" y="54">Teas</text><text x="636" y="54">Teaware</text><text x="738" y="54">Visit us</text>
      </g>
      <path d="M560 64h36" stroke="#f3c14b" strokeWidth="2.5" strokeLinecap="round" />
      <rect x="1036" y="28" width="114" height="40" rx="20" fill="#f6ecd6" />
      <path d="M1058 43h16l2 14h-20zM1062 43a4 4 0 0 1 8 0" fill="none" stroke="#10332a" strokeWidth="2" strokeLinejoin="round" />
      <text x="1088" y="54" fontSize="16" fontWeight="700" fill="#10332a">Bag, 2</text>

      </g>

      <g data-part="title">
      <text fontSize="104" fontWeight="800" letterSpacing="-5">
        <tspan x="45" y="238">Tea, poured</tspan>
        <tspan x="45" y="328">slowly.</tspan>
      </text>
      </g>
      <g data-part="text">
      <rect x="50" y="122" width="210" height="34" rx="17" fill="#f6ecd6" opacity=".1" />
      <circle cx="70" cy="139" r="5" fill="#9fcfae" />
      <text x="86" y="145" fontSize="16" fontWeight="500">Spring harvest is in</text>
      <text fontSize="20" opacity=".82">
        <tspan x="50" y="372">Loose leaf from four small farms, packed by hand</tspan>
        <tspan x="50" y="400">and brewed in clay. Nowhere to be? Good.</tspan>
      </text>
      </g>
      <g data-part="button">
      <rect x="50" y="428" width="178" height="54" rx="27" fill="#e2452f" />
      <text x="139" y="461" textAnchor="middle" fontSize="18" fontWeight="700" fill="#fff">Order a pot</text>
      <text x="262" y="461" fontSize="18" fontWeight="600">Find your tea</text>
      <path d="M388 455h20m-7-7 7 7-7 7" fill="none" stroke="#f6ecd6" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />

      </g>

      <g data-part="picture">
      <path d={ARCH} fill="url(#tea-sky)" />
      <g clipPath="url(#tea-arch)">
        <circle cx="952" cy="262" r="84" fill="#fff3c9" opacity=".75" />
        <path d="M700 420C760 360 820 372 880 400S1040 372 1130 340V500H700Z" fill="#d97f2c" opacity=".5" />
        <path d="M700 446C790 404 860 424 940 430S1080 404 1130 398V500H700Z" fill="#a9561c" opacity=".45" />
        <rect x="700" y="472" width="430" height="30" fill="url(#tea-table)" />
        <rect x="700" y="472" width="430" height="3" fill="#fff" opacity=".2" />
        {SPRIG.map(([x, y, turn], i) => <path key={`${x}-${y}`} d={LEAF} transform={`translate(${x} ${y}) rotate(${turn})`} fill={i % 2 ? "#2f6b46" : "#1f5142"} />)}
      </g>
      <ellipse cx="922" cy="486" rx="142" ry="8" fill="#000" opacity=".3" />
      <path d={HANDLE} fill="none" stroke="#1b1f24" strokeWidth="16" strokeLinecap="round" />
      <path d="M846 318C850 250 940 240 966 266" fill="none" stroke="#fff" strokeOpacity=".25" strokeWidth="4" strokeLinecap="round" />
      <path d={SPOUT} fill="#c93522" />
      <path d="M736 356C760 380 768 402 808 410" fill="none" stroke="#fff" strokeOpacity=".3" strokeWidth="5" strokeLinecap="round" />
      <path d={BODY} fill="url(#tea-pot)" />
      <path d="M818 444C806 396 838 364 874 356" fill="none" stroke="#fff" strokeOpacity=".55" strokeWidth="10" strokeLinecap="round" />
      <path d="M806 462Q915 474 1026 462" fill="none" stroke="#6f170e" strokeOpacity=".45" strokeWidth="4" strokeLinecap="round" />
      <ellipse cx="915" cy="336" rx="64" ry="12" fill="#8d2115" />
      <ellipse cx="915" cy="331" rx="58" ry="11" fill="#e9543c" />
      <circle cx="915" cy="311" r="13" fill="#1b1f24" />
      <circle cx="911" cy="307" r="4" fill="#fff" opacity=".4" />
      <path d={CUP} fill="#f6ecd6" />
      <path d="M1052 430H1116Q1116 444 1113 454Q1084 462 1055 454Q1052 444 1052 430Z" fill="#000" opacity=".06" />
      <ellipse cx="1084" cy="430" rx="32" ry="7" fill="#fffaf0" />
      <ellipse cx="1084" cy="431" rx="26" ry="4.6" fill="#a4521c" />
      {STEAM.map((d, i) => <path key={d} className="steam" style={{ animationDelay: `${i * -1.3}s` }} d={d} fill="none" stroke="#fff8e6" strokeWidth="7" strokeLinecap="round" />)}

      </g>

      {TEAS.map((tea, i) => (
        <g key={tea.x} data-part={`tea-${i}`}>
          <rect x={tea.x + 4} y="544" width="344" height="172" rx="20" fill="#000" opacity=".22" />
          <rect x={tea.x} y="536" width="352" height="172" rx="20" fill="#f6ecd6" />
          <rect x={tea.x + 14} y="550" width="128" height="144" rx="12" fill={tea.tile} />
          <Glass x={tea.x + 14} tea={tea.tea} />
          <g fill="#14281f">
            <text x={tea.x + 162} y="588" fontSize="23" fontWeight="800" letterSpacing="-.6">{tea.name}</text>
            <text x={tea.x + 162} y="614" fontSize="15.5" opacity=".72">{tea.notes}</text>
            <text x={tea.x + 162} y="677" fontSize="25" fontWeight="700">{tea.price}</text>
          </g>
          <circle cx={tea.x + 312} cy="668" r="20" fill="#10332a" />
          <path d={`M${tea.x + 304} 668h16m-8-8v16`} stroke="#f6ecd6" strokeWidth="2.6" strokeLinecap="round" />
        </g>
      ))}
    </g>
  );
}

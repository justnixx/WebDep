/** A made-up block world. Blocks and players are sorted from back to front, then drawn. */
const W = 30; // half the width of a block
const H = 15; // half the depth
const Z = 32; // height
const ORIGIN = { x: 400, y: 150 };

type Shade = [top: string, left: string, right: string];
const GRASS: Shade = ["#86d657", "#8a5a34", "#6d4425"];
const SAND: Shade = ["#f6d98a", "#dbb763", "#bf9a48"];
const WATER: Shade = ["#57c0f2", "#3a95cc", "#2f7cac"];
const WOOD: Shade = ["#c98b4e", "#a86f39", "#8a582a"];
const PLANK: Shade = ["#f0cf98", "#dcb273", "#c19455"];
const ROOF: Shade = ["#ff7565", "#e2452f", "#b93322"];
const LEAF: Shade = ["#4fb457", "#37913f", "#2a7232"];
const STONE: Shade = ["#c3c9d4", "#9aa2b1", "#7c8494"];
const LAMP: Shade = ["#fff0b0", "#ffd95a", "#f0b92e"];

const at = (x: number, y: number, z: number) => ({ left: ORIGIN.x + (x - y) * W, top: ORIGIN.y + (x + y) * H - z * Z });

function Block({ x, y, z, shade }: { x: number; y: number; z: number; shade: Shade }) {
  const { left, top } = at(x, y, z);
  return (
    <>
      <path d={`M${left} ${top}l${W} ${H}l${-W} ${H}l${-W} ${-H}z`} fill={shade[0]} />
      <path d={`M${left - W} ${top + H}l${W} ${H}v${Z}l${-W} ${-H}z`} fill={shade[1]} />
      <path d={`M${left + W} ${top + H}l${-W} ${H}v${Z}l${W} ${-H}z`} fill={shade[2]} />
    </>
  );
}

/** A player in the world, in the colour of their shirt. */
function Avatar({ x, y, color, skin, name }: { x: number; y: number; color: string; skin: string; name: string }) {
  const { left, top } = at(x, y, 0);
  const foot = top + H + 2;
  return (
    <g className="avatar" style={{ animationDelay: `${(x * 7 + y * 13) % 9 * -0.13}s` }}>
      <ellipse cx={left} cy={foot} rx="13" ry="5" fill="#000" opacity=".25" />
      <path d={`M${left - 8} ${foot - 14}h7v14h-7zM${left + 1} ${foot - 14}h7v14h-7z`} fill="#2c3040" />
      <rect x={left - 11} y={foot - 36} width="22" height="23" rx="2" fill={color} />
      <rect x={left - 16} y={foot - 35} width="5" height="18" rx="2" fill={skin} /><rect x={left + 11} y={foot - 35} width="5" height="18" rx="2" fill={skin} />
      <rect x={left - 10} y={foot - 56} width="20" height="20" rx="2" fill={skin} />
      <path d={`M${left - 6} ${foot - 47}h3v4h-3zM${left + 3} ${foot - 47}h3v4h-3z`} fill="#1a1430" />
      <rect x={left - name.length * 4.2 - 7} y={foot - 78} width={name.length * 8.4 + 14} height="17" rx="4" fill="#0e0f12" opacity=".75" />
      <text x={left} y={foot - 65} textAnchor="middle" fontSize="13" fontWeight="700" fill="#fff" fontFamily="var(--font-sans)">{name}</text>
    </g>
  );
}

const SIZE = 9;
const ground: [number, number, Shade][] = [];
for (let x = 0; x < SIZE; x += 1) {
  for (let y = 0; y < SIZE; y += 1) {
    const edge = Math.hypot(x - 4, y - 4);
    if (edge > 5.1) continue;
    ground.push([x, y, x + y > 12 || edge > 4.7 ? SAND : x === 1 && y > 3 && y < 7 ? WATER : GRASS]);
  }
}

/** What the friends build together, in order. */
const BUILDS: [number, number, number, Shade][] = [
  // House
  [2, 1, 1, PLANK], [3, 1, 1, PLANK], [4, 1, 1, PLANK], [2, 2, 1, PLANK], [3, 2, 1, WOOD], [4, 2, 1, PLANK],
  [2, 1, 2, PLANK], [3, 1, 2, PLANK], [4, 1, 2, PLANK], [2, 2, 2, PLANK], [3, 2, 2, LAMP], [4, 2, 2, PLANK],
  [2, 1, 3, ROOF], [3, 1, 3, ROOF], [4, 1, 3, ROOF], [2, 2, 3, ROOF], [3, 2, 3, ROOF], [4, 2, 3, ROOF], [3, 1, 4, ROOF], [3, 2, 4, ROOF],
  // Tree
  [7, 2, 1, WOOD], [7, 2, 2, WOOD], [7, 2, 3, LEAF], [6, 2, 3, LEAF], [7, 3, 3, LEAF], [7, 1, 3, LEAF], [8, 2, 3, LEAF], [7, 2, 4, LEAF],
  // Watchtower
  [1, 7, 1, STONE], [1, 7, 2, STONE], [1, 7, 3, STONE], [1, 7, 4, STONE], [1, 7, 5, LAMP],
  // Path lights
  [8, 4, 1, LAMP], [3, 7, 1, LAMP],
];

export interface Player {
  name: string;
  color: string;
  skin: string;
}
const SPOTS: [number, number][] = [[4, 5], [6, 4], [2, 5], [5, 7], [7, 6]];

/** `data-build` blocks and `data-avatar` players carry their turn, so the scroll can drop them in one by one. */
export default function BlockWorld({ players }: { players: Player[] }) {
  const things = [
    ...BUILDS.map(([x, y, z, shade], i) => ({ depth: x + y + z * 0.01, node: <g key={`b${i}`} data-build={i}><Block x={x} y={y} z={z} shade={shade} /></g> })),
    ...players.map((player, i) => ({ depth: SPOTS[i][0] + SPOTS[i][1] + 0.5, node: <g key={player.name} data-avatar={i}><Avatar x={SPOTS[i][0]} y={SPOTS[i][1]} {...player} /></g> })),
  ].sort((a, b) => a.depth - b.depth);
  return (
    <svg aria-hidden="true" viewBox="0 0 800 500" className="block h-full w-full" preserveAspectRatio="xMidYMid slice">
      <defs>
        <linearGradient id="game-sky" x1="0" x2="0" y1="0" y2="1"><stop stopColor="#3b2a8c" /><stop offset=".55" stopColor="#c0558f" /><stop offset="1" stopColor="#ffb56b" /></linearGradient>
      </defs>
      <rect width="800" height="500" fill="url(#game-sky)" />
      <g fill="#fff">{[[60, 50], [150, 96], [250, 36], [520, 44], [610, 90], [700, 40], [750, 130], [90, 160], [660, 170]].map(([x, y]) => <rect key={x} x={x} y={y} width="4" height="4" opacity=".8" />)}</g>
      <path d="M640 60h60v60h-60z" fill="#fff3cf" />
      <g fill="#fff" opacity=".22"><path d="M40 210h90v18h-30v16H20v-18h20zM590 230h110v18h40v16H560v-18h30z" /></g>
      <g data-island="">
        {ground.map(([x, y, shade]) => <Block key={`${x}-${y}`} x={x} y={y} z={0} shade={shade} />)}
        {things.map((thing) => thing.node)}
      </g>
    </svg>
  );
}

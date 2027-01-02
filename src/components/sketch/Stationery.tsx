import type { ReactNode } from "react";

/** Desk objects. All of them are decoration, so they are hidden from screen readers. */
function Item({ box, className, children }: { box: string; className?: string; children: ReactNode }) {
  return (
    <svg aria-hidden="true" viewBox={box} className={`stationery ${className ?? ""}`}>
      {children}
    </svg>
  );
}

type Props = { color?: string; className?: string };

/** Points to the right. The lead is at 100% 50%. */
export function Pencil({ color = "#ffc917", className }: Props) {
  return (
    <Item box="0 0 300 26" className={className}>
      <rect x="0" y="2" width="26" height="22" rx="6" fill="#f58a8a" />
      <path d="M24 2h22v22H24z" fill="#c9ced6" />
      <path d="M29 2v22M35 2v22M41 2v22" stroke="#8d95a3" strokeWidth="2" />
      <path d="M46 2h204v7H46z" fill={color} />
      <path d="M46 2h204v7H46z" fill="#fff" opacity=".35" />
      <path d="M46 9h204v8H46z" fill={color} />
      <path d="M46 17h204v7H46z" fill={color} />
      <path d="M46 17h204v7H46z" fill="#000" opacity=".2" />
      <path d="M250 2 300 13 250 24c5-3 5-5 0-7 6-2 6-6 0-8 5-2 5-5 0-7z" fill="#f0cfa0" />
      <path d="M285 9.7 300 13l-15 3.3c2-2 2-4.6 0-6.6z" fill="#23262e" />
      <text x="70" y="16.5" fontSize="7.5" fontWeight="700" letterSpacing="1.5" fill="#23262e" opacity=".6">WEBDEP 2B</text>
    </Item>
  );
}

/** Felt pen, points to the right. */
export function Marker({ color = "#1f4bff", className }: Props) {
  return (
    <Item box="0 0 260 34" className={className}>
      <rect x="0" y="3" width="86" height="28" rx="6" fill={color} />
      <rect x="0" y="3" width="86" height="9" rx="4" fill="#fff" opacity=".3" />
      <rect x="8" y="0" width="58" height="5" rx="2.5" fill={color} />
      <rect x="86" y="5" width="120" height="24" fill="#fbfaf6" />
      <rect x="86" y="21" width="120" height="8" fill="#23262e" opacity=".1" />
      <rect x="100" y="11" width="70" height="11" rx="2" fill={color} opacity=".9" />
      <path d="M206 7l26 5v10l-26 5z" fill="#23262e" />
      <path d="M232 13l26 4-26 5z" fill={color} />
    </Item>
  );
}

export function Crayon({ color = "#f0392b", className }: Props) {
  return (
    <Item box="0 0 190 34" className={className}>
      <rect x="0" y="2" width="146" height="30" rx="4" fill={color} />
      <rect x="0" y="2" width="146" height="9" rx="4" fill="#fff" opacity=".28" />
      <rect x="0" y="24" width="146" height="8" rx="4" fill="#000" opacity=".14" />
      <path d="M12 2v30M20 2v30M124 2v30M132 2v30" stroke="#23262e" strokeWidth="2.5" opacity=".65" />
      <path d="M30 17c12-9 20 9 32 0s20 9 32 0 14 5 20 0" fill="none" stroke="#23262e" strokeWidth="2.5" opacity=".65" />
      <path d="M146 6l34 7q9 4 0 8l-34 7z" fill={color} />
      <path d="M146 20l36-1q0 2-3 3l-33 6z" fill="#000" opacity=".14" />
    </Item>
  );
}

/** Flat paintbrush, points to the right. The bristles end at 100% 50%. */
export function Paintbrush({ color = "#1f4bff", className }: Props) {
  return (
    <Item box="0 0 360 84" className={className}>
      <path d="M6 42C6 30 60 30 120 32L196 26V58L120 52C60 54 6 54 6 42Z" fill="#e0933f" />
      <path d="M8 38C30 31 70 33 120 34L196 29V35L120 39C70 38 30 36 8 38Z" fill="#fff" opacity=".4" />
      <circle cx="24" cy="42" r="4" fill="#23262e" opacity=".55" />
      <path d="M194 22L246 10V74L194 62Z" fill="#c9ced6" />
      <path d="M194 22L246 10V24L194 32Z" fill="#fff" opacity=".6" />
      <path d="M206 19V65M234 13V71" stroke="#8d95a3" strokeWidth="2.5" />
      <path d="M246 8C290 2 326 6 342 12C350 22 360 32 360 42S350 62 342 72C326 78 290 82 246 76Z" fill="#3a2a20" />
      <path d="M296 5C318 5 334 8 342 12C350 22 360 32 360 42S350 62 342 72C334 76 318 79 296 79C306 66 290 58 302 46S288 22 296 5Z" fill={color} />
      <path d="M252 20L330 16M252 34L348 32M252 50L350 52M252 64L332 68" stroke="#fff" strokeWidth="1.5" opacity=".22" />
    </Item>
  );
}

export function Ruler({ className, length = 620, color = "#ffd95a" }: Props & { length?: number }) {
  const ticks = Array.from({ length: Math.floor((length - 20) / 10) }, (_, i) => i);
  return (
    <Item box={`0 0 ${length} 46`} className={className}>
      <rect width={length} height="46" rx="4" fill={color} />
      <rect y="38" width={length} height="8" rx="4" fill="#000" opacity=".1" />
      <path d={ticks.map((i) => `M${10 + i * 10} 0v${i % 10 === 0 ? 18 : i % 5 === 0 ? 13 : 8}`).join("")} stroke="#23262e" strokeWidth="1.4" />
      {ticks.filter((i) => i % 10 === 0).map((i) => (
        <text key={i} x={13 + i * 10} y="31" fontSize="12" fontWeight="600" fill="#23262e">{i / 10}</text>
      ))}
    </Item>
  );
}

export function Eraser({ className }: Props) {
  return (
    <Item box="0 0 120 58" className={className}>
      <rect x="2" y="4" width="116" height="50" rx="9" fill="#fdfcf8" />
      <path d="M2 40q20 6 30 2v12H11q-9 0-9-9z" fill="#23262e" opacity=".12" />
      <rect x="34" y="4" width="84" height="50" rx="7" fill="#1f4bff" />
      <rect x="34" y="20" width="84" height="18" fill="#fff" />
      <text x="76" y="34" textAnchor="middle" fontSize="14" fontWeight="800" fill="#f0392b">ROLLBACK</text>
    </Item>
  );
}

export function PushPin({ color = "#f0392b", className }: Props) {
  return (
    <Item box="0 0 40 46" className={className}>
      <path d="M20 26l-5 19" stroke="#8d95a3" strokeWidth="2.5" strokeLinecap="round" />
      <ellipse cx="21" cy="22" rx="14" ry="8" fill={color} />
      <ellipse cx="21" cy="22" rx="14" ry="8" fill="#000" opacity=".22" />
      <path d="M14 10h15l2 11q-9 5-19 0z" fill={color} />
      <ellipse cx="21.5" cy="9" rx="11" ry="6.5" fill={color} />
      <ellipse cx="19" cy="7.5" rx="5" ry="2.5" fill="#fff" opacity=".5" />
    </Item>
  );
}

export function PaperClip({ color = "#1f4bff", className }: Props) {
  return (
    <Item box="0 0 34 84" className={className}>
      <path d="M26 22v42a9 9 0 0 1-18 0V16a7 7 0 0 1 14 0v44a3 3 0 0 1-7 0V24" fill="none" stroke={color} strokeWidth="3.5" strokeLinecap="round" />
    </Item>
  );
}

export function Tape({ className = "", color = "rgba(255, 217, 90, .72)" }: Props) {
  return <span aria-hidden="true" className={`tape ${className}`} style={{ background: color }} />;
}

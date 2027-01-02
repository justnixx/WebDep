import type { ReactNode } from "react";

const ink = { stroke: "#1a1430", strokeWidth: 3.5, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };

export interface Look {
  name: string;
  skin: string;
  shirt: string;
  hair: string;
  style: "mop" | "bun" | "curls" | "cap" | "long";
  glasses?: boolean;
  laughing?: boolean;
}

/** Hair behind the head, and in front of it. */
const HAIR: Record<Look["style"], { back?: ReactNode; front: ReactNode }> = {
  mop: {
    front: <path d="M42 84C32 42 58 24 84 28c30 0 44 24 34 56-4-10-8-16-16-20-6 6-14 4-18-2-6 8-16 8-20 2-10 4-16 10-22 20z" />,
  },
  bun: {
    back: <circle cx="80" cy="22" r="17" />,
    front: <path d="M43 82c-4-34 14-48 37-48s41 14 37 48c-6-16-18-24-37-24s-31 8-37 24z" />,
  },
  curls: {
    back: <path d="M34 96c-12-8-8-22 0-26-8-14 4-28 14-26 2-16 20-20 32-14 12-8 30 0 32 14 12-2 22 12 14 26 8 6 10 20 0 26z" />,
    front: <path d="M44 76c0-10 8-16 16-12 4-8 16-8 20-2 6-6 16-4 18 2 10-4 18 4 18 12 2-26-12-40-36-40S42 50 44 76z" />,
  },
  cap: {
    front: <path d="M42 74c0-28 16-42 38-42s38 14 38 42c-24-8-52-8-76 0zM40 76c26-12 62-10 92 0 6 4 2 10-4 8-28-8-58-10-88-2z" />,
  },
  long: {
    back: <path d="M38 78c-4-34 18-50 42-50s46 16 42 50c0 26 6 48 12 62H26c6-14 12-36 12-62z" />,
    front: <path d="M43 86c0-34 10-50 41-52 24 2 34 18 33 50-10-6-20-14-26-28-10 16-28 26-48 30z" />,
  },
};

/** A person, with a headset and a controller while `playing`. */
export default function Gamer({ look, playing = true, className = "" }: { look: Look; playing?: boolean; className?: string }) {
  const hair = HAIR[look.style];
  return (
    <svg aria-hidden="true" viewBox="0 0 160 200" className={`block overflow-visible ${className}`}>
      <g className="gamer">
        <g fill={look.hair} {...ink}>{hair.back}</g>
        <path d="M16 200c-2-46 20-66 64-66s66 20 64 66z" fill={look.shirt} {...ink} />
        <path d="M66 112h28v24q-14 12-28 0z" fill={look.skin} {...ink} />
        <rect x="43" y="40" width="74" height="82" rx="35" fill={look.skin} {...ink} />
        <ellipse cx="57" cy="99" rx="7" ry="4.5" fill="#f0392b" opacity=".28" /><ellipse cx="103" cy="99" rx="7" ry="4.5" fill="#f0392b" opacity=".28" />
        <g className="gamer-eyes" fill="#1a1430"><circle cx="66" cy="86" r="4.6" /><circle cx="94" cy="86" r="4.6" /></g>
        {look.glasses ? <path d="M54 78h23v17H54zM83 78h23v17H83zM77 84h6" fill="#fff" fillOpacity=".3" {...ink} /> : null}
        {look.laughing ? <path d="M66 100h28q-2 16-14 16t-14-16z" fill="#8d1f2b" {...ink} /> : <path d="M68 103q12 11 24 0" fill="none" {...ink} />}
        <g fill={look.hair} {...ink}>{hair.front}</g>
        {playing ? <>
        {/* Headset */}
        <path d="M39 84C38 8 122 8 121 84" fill="none" {...ink} strokeWidth="8" />
        <rect x="30" y="74" width="17" height="30" rx="8" fill="#ffc917" {...ink} /><rect x="113" y="74" width="17" height="30" rx="8" fill="#ffc917" {...ink} />
        <path d="M38 104q2 14 20 14" fill="none" {...ink} /><circle cx="60" cy="118" r="4" fill="#1a1430" />
        {/* Controller */}
        <g className="gamer-hands">
          <path d="M50 158h60c16 0 24 30 14 36-10 4-14-10-24-10H60c-10 0-14 14-24 10-10-6-2-36 14-36z" fill="#fffdf7" {...ink} />
          <path d="M58 166v12M52 172h12" {...ink} strokeWidth="4" /><circle cx="98" cy="169" r="3.6" fill="#f0392b" /><circle cx="107" cy="175" r="3.6" fill="#1f4bff" />
          <circle cx="42" cy="176" r="12" fill={look.skin} {...ink} /><circle cx="118" cy="176" r="12" fill={look.skin} {...ink} />
        </g>
        </> : null}
      </g>
    </svg>
  );
}

import Raccoon from "./Raccoon";

const INK = "#23262e";

function Tower({ x, name }: { x: number; name: string }) {
  return (
    <g transform={`translate(${x} 50)`}>
      {[0, 36, 72].map((y) => (
        <g key={y} transform={`translate(0 ${y})`}>
          <rect width="118" height="34" rx="6" fill="#fffdf7" stroke={INK} strokeWidth="3.5" />
          <circle cx="18" cy="17" r="5" fill="#0f9d58" /><circle cx="34" cy="17" r="5" fill="#ffc917" />
          <path d="M56 12h46M56 21h46" stroke="#a9adb6" strokeWidth="3.5" strokeLinecap="round" />
        </g>
      ))}
      <text x="59" y="140" textAnchor="middle" fontFamily="var(--font-hand)" fontWeight="700" fontSize="31" fill="var(--color-ink)">{name}</text>
    </g>
  );
}

/** What encryption does: the file is readable at both ends, and nonsense to whoever looks at it on the way. */
export default function SealedPipe() {
  return (
    <svg role="img" aria-label="A file leaves Mumbai, travels through a sealed tube as unreadable characters while a raccoon tries to read it, and arrives in Tokyo in one piece" viewBox="0 0 1000 340" className="block w-full overflow-visible">
      <defs><clipPath id="pipe-inside"><rect x="146" y="58" width="708" height="92" /></clipPath></defs>
      <path d="M146 62H854V146H146z" fill="#bfe6cf" opacity=".55" />
      <g clipPath="url(#pipe-inside)">
        {[0, 1, 2].map((i) => (
          <g key={i} className="pipe-file" style={{ animationDelay: `${i * -2}s` }}>
            <path d="M0 74h44l16 16v46H0z" fill="#fffdf7" stroke={INK} strokeWidth="3.5" strokeLinejoin="round" />
            <text x="30" y="103" textAnchor="middle" fontFamily="var(--font-mono)" fontSize="15" fontWeight="500" fill="#5a5f6b">{["9f#k", "x7$Q", "%b2&"][i]}</text>
            <text x="30" y="124" textAnchor="middle" fontFamily="var(--font-mono)" fontSize="15" fontWeight="500" fill="#5a5f6b">{["?zL0", "!m4@", "Vt*8"][i]}</text>
          </g>
        ))}
      </g>
      <path d="M146 62H854M146 146H854" stroke="#0f9d58" strokeWidth="7" strokeLinecap="round" />
      <path d="M170 69H830" stroke="#fff" strokeWidth="4" strokeLinecap="round" opacity=".7" strokeDasharray="120 24 40 24" />
      {[320, 680].map((x) => (
        <g key={x} transform={`translate(${x} 46)`}>
          <path d="M-13 2v-12a13 13 0 0 1 26 0V2" fill="none" stroke={INK} strokeWidth="6" />
          <rect x="-22" y="0" width="44" height="34" rx="7" fill="#ffc917" stroke={INK} strokeWidth="3.5" />
          <circle cx="0" cy="14" r="5" fill={INK} /><path d="M0 16v9" stroke={INK} strokeWidth="5" strokeLinecap="round" />
        </g>
      ))}
      <Tower x={28} name="Mumbai" /><Tower x={854} name="Tokyo" />

      <g transform="translate(446 176)"><Raccoon /></g>
      <g fill="var(--color-ink)" fontFamily="var(--font-hand)" fontWeight="700">
        <text x="632" y="238" fontSize="38" transform="rotate(-4 632 238)">9f#k?zL0 ...what?!</text>
      </g>
    </svg>
  );
}

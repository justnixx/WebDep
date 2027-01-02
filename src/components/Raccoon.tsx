const INK = "#23262e";

/** The nosy raccoon, about 190 x 165. Draw it inside an SVG. */
export default function Raccoon({ glass = true }: { glass?: boolean }) {
  return (
    <g stroke={INK} strokeWidth="3.5" strokeLinejoin="round" strokeLinecap="round">
      <path d="M100 124q44 4 48-30" fill="none" stroke="#5a5f6b" strokeWidth="22" /><path d="M122 122l8 14M140 108l15 8" strokeWidth="6" />
      <path d="M14 160C8 112 26 92 58 92s52 20 46 68z" fill="#8d95a3" />
      <path d="M22 26L16 0l26 12M94 26l6-26-26 12" fill="#5a5f6b" />
      <path d="M58 8c32 0 46 22 46 44S84 98 58 98 12 74 12 52 26 8 58 8z" fill="#b4bac5" />
      <path d="M20 48c8-12 28-10 36 4 8-14 30-16 40-4-2 18-20 24-32 18h-12c-14 6-30 0-32-18z" fill="#3a3f4b" strokeWidth="2" />
      <circle cx="38" cy="54" r="8" fill="#fff" stroke="none" /><circle cx="78" cy="54" r="8" fill="#fff" stroke="none" />
      <g className="snoop-eyes" stroke="none" fill={INK}><circle cx="38" cy="50" r="4.5" /><circle cx="78" cy="50" r="4.5" /></g>
      <path d="M52 74h12l-6 7z" fill={INK} /><path d="M46 88q12-7 24 0" fill="none" />
      <path d="M96 118q32-8 36-60" fill="none" stroke="#8d95a3" strokeWidth="15" />
      {glass ? <><path d="M134 62l6-24" strokeWidth="8" /><circle cx="146" cy="8" r="27" fill="#d8f1ff" fillOpacity=".75" strokeWidth="6" /></> : null}
      <circle cx="134" cy="60" r="9" fill="#5a5f6b" />
    </g>
  );
}

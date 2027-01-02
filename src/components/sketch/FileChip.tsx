/** A sheet of code on its way from the editor to the board. Its centre sits on its own left/top position. */
export default function FileChip({ name, className = "", ...data }: { name: string; className?: string } & Record<`data-${string}`, string>) {
  const kind = name.slice(name.lastIndexOf(".") + 1);
  const color = { html: "#f0562f", css: "#1f4bff", js: "#e0a800" }[kind] ?? "#5a5f6b";
  return (
    <span {...data} aria-hidden="true" className={`pointer-events-none absolute z-20 block size-0 motion-reduce:hidden ${className}`}>
      <svg viewBox="0 0 84 100" className="absolute w-11 -translate-1/2 drop-shadow-[0_10px_9px_rgb(0_0_0/0.35)] md:w-[4.75rem]">
        <path d="M4 4h54l22 22v70H4z" fill="#fffdf7" stroke="#23262e" strokeWidth="2.5" strokeLinejoin="round" />
        <path d="M58 4v22h22z" fill="#dcd8cc" stroke="#23262e" strokeWidth="2.5" strokeLinejoin="round" />
        <path d="M30 40 18 51l12 11M54 40l12 11-12 11M46 36l-8 30" fill="none" stroke={color} strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
        <rect x="4" y="75" width="76" height="21" fill={color} />
        <text x="42" y="90" textAnchor="middle" fontFamily="var(--font-sans)" fontSize={name.length > 11 ? 10.5 : 12.5} fontWeight="700" fill="#fff">{name}</text>
      </svg>
    </span>
  );
}

import type { ReactNode } from "react";
import { PennedUnderline } from "./PencilTip";

/** A section heading that starts as a pencil outline and is filled in with a marker. */
export default function SectionHead({ id, lines, note, ink = "var(--color-ink)", underline = "var(--color-red)", compact = false, children, className = "" }: {
  id: string;
  lines: string[];
  note?: string;
  ink?: string;
  underline?: string;
  /** Smaller, for a heading that stays on screen with its scene. */
  compact?: boolean;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <header data-scene="" className={`relative ${className}`} style={{ "--ink": ink } as React.CSSProperties}>
      {note ? <p data-ink="" className={`hand -rotate-2 text-2xl text-current opacity-80 ${compact ? "mb-3 md:mb-4 md:text-3xl" : "mb-4 md:mb-5 md:text-4xl"}`}>{note}</p> : null}
      <h2 id={id} className={`headline relative inline-block ${compact ? "text-[clamp(2.1rem,4.3vw,4.25rem)]" : "text-[clamp(2.5rem,7.2vw,6.5rem)]"}`}>
        {lines.map((line, i) => (
          <span key={line} className="block">
            <span data-marker="" className="marker-fill">{line}</span>
            {i < lines.length - 1 ? " " : null}
          </span>
        ))}
        <PennedUnderline kind="double" color={underline} className="top-full left-0 h-4 w-[72%] md:h-6" />
      </h2>
      {children ? <div data-ink="" className={`max-w-[34rem] leading-relaxed ${compact ? "mt-6 text-base md:mt-9 md:text-lg" : "mt-10 text-lg md:mt-14 md:text-xl"}`}>{children}</div> : null}
    </header>
  );
}

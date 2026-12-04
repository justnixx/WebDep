import type { ReactNode } from "react";
import { m } from "motion/react";

/** Same curve as --ease-out in index.css. */
export const EASE_OUT = [0.23, 1, 0.32, 1] as const;

/** Decelerating stagger for group entrances: later items follow closer, so the group reads as one motion. */
export function staggerDelay(i: number): number {
  return 0.11 * (1 - Math.pow(0.82, i)) / (1 - 0.82) / 1.6;
}

/** Fades and lifts its children in once, when they scroll into view. */
export default function Reveal({
  children,
  delay = 0,
  y = 16,
  className,
}: {
  children: ReactNode;
  delay?: number;
  y?: number;
  className?: string;
}) {
  return (
    <m.div
      className={className}
      initial={{ opacity: 0, y }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "-80px" }}
      transition={{ duration: 0.5, delay, ease: EASE_OUT }}
    >
      {children}
    </m.div>
  );
}

export function SectionHeading({ eyebrow, title, text }: { eyebrow: string; title: string; text?: string }) {
  return (
    <Reveal className="mx-auto max-w-2xl text-center">
      <p className="font-mono text-xs tracking-wide text-accent uppercase">{eyebrow}</p>
      <h2 className="mt-3 text-3xl font-semibold tracking-[-0.02em] text-foreground sm:text-4xl">{title}</h2>
      {text ? <p className="mt-4 text-base leading-relaxed text-muted-foreground">{text}</p> : null}
    </Reveal>
  );
}

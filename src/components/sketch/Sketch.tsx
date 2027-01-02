import { useLayoutEffect, useRef, useState, type SVGProps } from "react";
import { roughRect, smooth, tornEdge } from "@/lib/rough";

/** A path the scroll scenes can draw. */
export function Stroke({ width = 2.5, color = "currentColor", ...rest }: { width?: number; color?: string } & Omit<SVGProps<SVGPathElement>, "width" | "color">) {
  return (
    <path data-draw="" pathLength={1} fill="none" stroke={color} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" {...rest} />
  );
}

/** Pencil box around its parent (which must be positioned). Redrawn to fit when the parent changes size. */
export function SketchFrame({ seed = 1, color = "currentColor", width = 2.2, wobble = 2.5, inset = 0, double = false, className = "" }: {
  seed?: number;
  color?: string;
  width?: number;
  wobble?: number;
  inset?: number;
  double?: boolean;
  className?: string;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const svg = ref.current;
    if (!svg) return;
    const measure = () => setSize({ w: svg.clientWidth, h: svg.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(svg);
    return () => observer.disconnect();
  }, []);
  const box = (s: number) => (size.w ? roughRect(inset, inset, size.w - inset * 2, size.h - inset * 2, s, wobble) : "M0 0");
  return (
    <svg ref={ref} aria-hidden="true" className={`pointer-events-none absolute inset-0 h-full w-full overflow-visible ${className}`}>
      <Stroke d={box(seed)} color={color} width={width} />
      {double ? <Stroke d={box(seed + 50)} color={color} width={width * 0.5} opacity={0.55} /> : null}
    </svg>
  );
}

const UNDERLINES = {
  swoosh: smooth([[4, 14], [70, 7], [150, 10], [230, 5], [296, 9]]),
  double: `${smooth([[4, 8], [90, 4], [200, 8], [296, 3]])}L292 4${smooth([[292, 4], [200, 14], [90, 13], [30, 17]]).replace("M", "L")}`,
};

export function Underline({ kind = "swoosh", color = "var(--color-red)", width = 5, className = "" }: {
  kind?: keyof typeof UNDERLINES;
  color?: string;
  width?: number;
  className?: string;
}) {
  return (
    <svg aria-hidden="true" viewBox="0 0 300 20" preserveAspectRatio="none" className={`pointer-events-none absolute overflow-visible ${className}`}>
      <Stroke d={UNDERLINES[kind]} color={color} width={width} />
    </svg>
  );
}

const ARROWS = {
  curl: { box: "0 0 120 90", d: "M6 12C40 2 74 14 68 36C63 54 38 48 46 32C56 12 96 34 108 76M108 76L90 66M108 76L114 56" },
  right: { box: "0 0 130 50", d: "M5 34C36 10 82 8 122 24M122 24L104 12M122 24L106 38" },
  down: { box: "0 0 60 110", d: "M34 5C8 30 52 54 28 102M28 102L14 84M28 102L44 88" },
} as const;

export function Arrow({ kind = "right", color = "currentColor", width = 3, className = "" }: { kind?: keyof typeof ARROWS; color?: string; width?: number; className?: string }) {
  return (
    <svg aria-hidden="true" viewBox={ARROWS[kind].box} className={`overflow-visible ${className}`}>
      <Stroke d={ARROWS[kind].d} color={color} width={width} />
    </svg>
  );
}

/** The ragged top edge of the next sheet of paper. */
export function TornEdge({ color, seed = 1 }: { color: string; seed?: number }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 1200 30" preserveAspectRatio="none" className="pointer-events-none absolute inset-x-0 bottom-full z-10 -mb-px h-5 w-full md:h-7">
      <path d={tornEdge(30, seed + 3)} fill="var(--torn)" opacity=".75" transform="translate(0 -4)" />
      <path d={tornEdge(30, seed)} fill={color} />
    </svg>
  );
}

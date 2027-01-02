import type { PointerEvent, ReactNode } from "react";
import { m, useMotionValue, useSpring } from "motion/react";
import useReducedMotion from "@/hooks/useReducedMotion";

const SPRING = { stiffness: 220, damping: 14, mass: 0.5 };

/** A sticker that leans towards the pointer. Renders a link with `href`, a button without. */
export default function MagneticButton({ href, onClick, className = "", children }: { href?: string; onClick?: () => void; className?: string; children: ReactNode }) {
  const reduced = useReducedMotion();
  const x = useSpring(useMotionValue(0), SPRING);
  const y = useSpring(useMotionValue(0), SPRING);

  const shared = {
    className: `sticker ${className}`,
    style: { x, y },
    whileHover: reduced ? undefined : { rotate: 0, scale: 1.05 },
    whileTap: { scale: 0.96 },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      if (reduced || event.pointerType !== "mouse") return;
      const box = event.currentTarget.getBoundingClientRect();
      x.set((event.clientX - box.left - box.width / 2) * 0.28);
      y.set((event.clientY - box.top - box.height / 2) * 0.35);
    },
    onPointerLeave: () => {
      x.set(0);
      y.set(0);
    },
  };
  return href ? <m.a href={href} onClick={onClick} {...shared}>{children}</m.a> : <m.button type="button" onClick={onClick} {...shared}>{children}</m.button>;
}

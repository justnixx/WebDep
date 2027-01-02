import type { RefObject } from "react";
import { pencilRun } from "@/lib/pencil";
import { DRAWN, MOTION_OK, UNDRAWN, gsap, useGSAP } from "@/lib/gsap";

/**
 * Builds every `[data-scene]` inside `scope` as it scrolls into view, and un-builds it on the way back.
 * The markup is the finished page; these attributes say how each piece arrives:
 *
 * - `data-draw`   an SVG path (pathLength=1) is drawn
 * - `data-penned` an underline is traced by its own pencil
 * - `data-ink`    colour soaks in
 * - `data-marker` text is filled from left to right by a marker
 * - `data-paste`  a piece of paper is put down; the value is the side it comes from (left, right, up, down)
 * - `data-rule`   a ruler slides in
 * - `data-drift`  parallax; the value is the distance in pixels
 *
 * Pieces fade with opacity, not visibility, so the keyboard can still reach what is not built yet.
 */
export default function useBuildOnScroll(scope: RefObject<HTMLElement | null>) {
  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add({ ok: MOTION_OK, wide: "(min-width: 768px)" }, (context) => {
        const { ok, wide } = context.conditions as { ok: boolean; wide: boolean };
        if (!ok) return;
        const reach = wide ? 1 : 0.35;
        const cleanups: (() => void)[] = [];

        gsap.utils.toArray<HTMLElement>("[data-scene]", scope.current).forEach((scene) => {
          const own = (name: string) =>
            gsap.utils.toArray<HTMLElement>(`[data-${name}]`, scene).filter((el) => el.closest("[data-scene]") === scene);
          const tl = gsap.timeline({
            defaults: { ease: "none" },
            scrollTrigger: { trigger: scene, start: "top 88%", end: "clamp(top 38%)", scrub: 0.5 },
          });
          own("rule").forEach((el) => tl.from(el, { xPercent: -130, rotation: -14, ease: "power2.out", duration: 0.45 }, 0));
          const lines = own("draw").filter((el) => !el.closest("[data-penned]"));
          if (lines.length) tl.fromTo(lines, UNDRAWN, { ...DRAWN, duration: 0.5, stagger: { amount: 0.3 } }, 0.05);
          own("penned").forEach((el) => {
            const run = pencilRun([...el.querySelectorAll("path")].filter((path) => path.hasAttribute("data-draw")), el.querySelector("[data-tip]")!, 300, 20);
            const pen = { p: 0 };
            run.render(0);
            cleanups.push(run.clear);
            tl.to(pen, { p: 1, duration: 0.55, onUpdate: () => run.render(pen.p) }, 0.45);
          });
          own("marker").forEach((el, i) => tl.fromTo(el, { "--fill": "0%" }, { "--fill": "100%", duration: 0.45 }, 0.25 + i * 0.12));
          own("paste").forEach((el, i) => {
            const side = el.dataset.paste;
            tl.from(
              el,
              {
                x: side === "left" ? -260 * reach : side === "right" ? 260 * reach : 0,
                y: side === "up" ? -120 : 150 * reach,
                rotation: side === "left" ? -16 : side === "right" ? 16 : 9,
                opacity: 0,
                ease: "power2.out",
                duration: 0.55,
              },
              0.1 + Math.min(i, 5) * 0.06,
            );
          });
          const ink = own("ink");
          if (ink.length) tl.from(ink, { opacity: 0, duration: 0.3, stagger: { amount: 0.25 } }, 0.5);
        });

        if (wide) gsap.utils.toArray<HTMLElement>("[data-drift]", scope.current).forEach((el) => {
          const distance = Number(el.dataset.drift);
          gsap.fromTo(
            el,
            { y: distance, rotation: "-=5" },
            { y: -distance, rotation: "+=10", ease: "none", scrollTrigger: { trigger: el.parentElement, start: "top bottom", end: "bottom top", scrub: 0.8 } },
          );
        });
        return () => cleanups.forEach((clear) => clear());
      });
    },
    { scope },
  );
}

import { useRef, type RefObject } from "react";
import { HOLD, MOTION_OK, SMOOTH, gsap, useGSAP } from "@/lib/gsap";

/**
 * Plays a pinned scene. `track` is the tall element; its first child is pinned and holds one stage.
 *
 * `onFrame` gets how far the scene is: 0 to 1 while it plays, and on past 1 while the finished picture is held,
 * so what moves all the time can go on. The value follows the scroll with a little delay: after a fast scroll
 * the scene runs on to its new place instead of jumping there.
 *
 * The stage glides in as the scene arrives and fades away, slower than the page, as it leaves.
 */
export default function useScene(track: RefObject<HTMLElement | null>, onFrame: (q: number) => void, start = "top top") {
  const frame = useRef(onFrame);
  frame.current = onFrame;
  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      // The track has another height on phones, so everything is measured again at that width.
      mm.add({ ok: MOTION_OK, wide: "(min-width: 768px)" }, (context) => {
        const { ok, wide } = context.conditions as { ok: boolean; wide: boolean };
        const el = track.current;
        const stage = el?.firstElementChild?.firstElementChild;
        if (!ok || !el || !stage) return;

        const life = { now: 0 };
        let play: gsap.core.Tween | undefined;
        play = gsap.to(life, {
          now: 1,
          ease: "none",
          scrollTrigger: { trigger: el, start, end: "bottom bottom", scrub: SMOOTH },
          onUpdate: () => {
            // Not there yet on the first call, and gone for a moment while a resize is measured.
            const trigger = play?.scrollTrigger;
            if (!trigger) return;
            const q = life.now / (1 - (HOLD * window.innerHeight) / (trigger.end - trigger.start));
            frame.current(Math.round(q * 2000) / 2000);
          },
        });

        // In screen heights: arrive, play, hold, leave.
        const playing = el.offsetHeight / window.innerHeight - 1 - HOLD;
        const shift = wide ? 90 : 50;
        gsap
          .timeline({ defaults: { ease: "none" }, scrollTrigger: { trigger: el, start: "top bottom", end: "bottom top", scrub: SMOOTH / 2 } })
          .fromTo(stage, { y: shift, scale: 0.96, opacity: 0.2 }, { y: 0, scale: 1, opacity: 1, ease: "power1.out", duration: 1 })
          .to(stage, { y: wide ? -12 : -6, duration: HOLD }, 1 + playing)
          .to(stage, { y: shift, scale: 0.94, opacity: 0.1, ease: "power1.in", duration: 1 }, 1 + playing + HOLD);
      });
    },
    { scope: track },
  );
}

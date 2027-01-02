import { MOTION_ON } from "@/lib/motion";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useGSAP } from "@gsap/react";

gsap.registerPlugin(ScrollTrigger, useGSAP);
ScrollTrigger.config({ ignoreMobileResize: true });

/** A media query that matches when the page may move (see motion.ts), for gsap.matchMedia. */
export const MOTION_OK = MOTION_ON ? "all" : "not all";

/** How long a finished scene stays on screen before the page moves on, in screen heights. */
export const HOLD = 0.9;
/** Seconds a scene takes to catch up with the scroll. */
export const SMOOTH = 0.8;
/** Where the animation of a pinned scene ends. The track must be this much longer than the scene needs. */
export const SCENE_END = `bottom bottom+=${HOLD * 100}%`;
/** How far the page scrolls while the scene in `track` plays, without the time it is held. */
export const sceneLength = (track: HTMLElement) => track.offsetHeight - window.innerHeight * (1 + HOLD);

/** Hide a hand-drawn line so that a tween of `strokeDashoffset` to 0 draws it. Needs pathLength=1. */
export const UNDRAWN = { strokeDasharray: "1 2", strokeDashoffset: 1.001 };
export const DRAWN = { strokeDashoffset: 0 };

export { gsap, ScrollTrigger, useGSAP };

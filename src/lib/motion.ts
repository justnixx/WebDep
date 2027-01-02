/**
 * Whether the page moves. It follows the device's "reduce motion" setting until the visitor chooses here.
 * Decided once, before the first render: changing it reloads the page, so every scene starts clean.
 */
const KEY = "webdep-site-motion";

export const DEVICE_WANTS_LESS = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function choice(): "on" | "off" | null {
  try {
    const saved = window.localStorage.getItem(KEY);
    return saved === "on" || saved === "off" ? saved : null;
  } catch {
    return null; // Storage is blocked.
  }
}

export const MOTION_ON = (choice() ?? (DEVICE_WANTS_LESS ? "off" : "on")) === "on";

// The styles and Tailwind's motion-safe / motion-reduce read this (see index.css).
document.documentElement.dataset.motion = MOTION_ON ? "on" : "off";

export function setMotion(on: boolean) {
  try {
    window.localStorage.setItem(KEY, on ? "on" : "off");
  } catch {
    return; // Without storage the choice cannot survive the reload.
  }
  window.location.reload();
}

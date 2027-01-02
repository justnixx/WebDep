import { useCallback, useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { MOTION_OK } from "@/lib/gsap";

export type Theme = "light" | "dark";

const KEY = "webdep-site-theme";
const system = window.matchMedia("(prefers-color-scheme: dark)");

function saved(): Theme | null {
  try {
    const value = window.localStorage.getItem(KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null; // Storage is blocked.
  }
}

function apply(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#16181d" : "#f8f4ea");
}

const first = saved() ?? (system.matches ? "dark" : "light");
apply(first); // Before the first render, so the page never flashes in the wrong theme.

/** Follows the computer's setting until the visitor picks a theme here. */
export default function useTheme() {
  const [theme, setTheme] = useState<Theme>(first);

  useEffect(() => apply(theme), [theme]);

  useEffect(() => {
    const onSystem = () => {
      if (!saved()) setTheme(system.matches ? "dark" : "light");
    };
    system.addEventListener("change", onSystem);
    return () => system.removeEventListener("change", onSystem);
  }, []);

  const toggle = useCallback(() => {
    const next: Theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    try {
      window.localStorage.setItem(KEY, next);
    } catch {
      // Storage is blocked: the choice lasts until the page closes.
    }
    const change = () => {
      flushSync(() => setTheme(next));
      apply(next);
    };
    if ("startViewTransition" in document && window.matchMedia(MOTION_OK).matches) document.startViewTransition(change);
    else change();
  }, []);

  return { theme, toggle };
}

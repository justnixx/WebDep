import { useEffect, useState } from "react";

/**
 * Watches the page's sections. Returns the id of the one in the middle of the screen, and marks the ones
 * out of view with `data-offscreen`, which pauses their endless animations (see index.css).
 */
export default function useSections() {
  const [current, setCurrent] = useState("");
  useEffect(() => {
    const sections = [...document.querySelectorAll<HTMLElement>("main > section[id]")];
    const near = new IntersectionObserver((entries) => entries.forEach((entry) => entry.target.toggleAttribute("data-offscreen", !entry.isIntersecting)), { rootMargin: "15% 0px" });
    const middle = new IntersectionObserver((entries) => entries.forEach((entry) => entry.isIntersecting && setCurrent(entry.target.id)), { rootMargin: "-50% 0px -49.9% 0px" });
    sections.forEach((section) => {
      near.observe(section);
      middle.observe(section);
    });
    return () => {
      near.disconnect();
      middle.disconnect();
    };
  }, []);
  return current;
}

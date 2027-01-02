import { useEffect, useRef } from "react";
import { FILES } from "@/data/liveCode";
import { MOTION_OK } from "@/lib/gsap";

const RESET = "*{box-sizing:border-box;margin:0}ul{padding:0;list-style:none}img{display:block;max-width:100%}:host{display:block;height:100%;overflow:hidden;background:#fff;color:#111;font:17px/1.4 Georgia,serif}button{font:inherit;font-weight:700;cursor:pointer}";

/** Renders the finished lines of the editor for real, kept apart from the page's own styles by a shadow root. */
export default function LivePreview({ html, css, js }: { html: number; css: number; js: boolean }) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const shadow = el.shadowRoot ?? el.attachShadow({ mode: "open" });
    if (!shadow.firstChild) shadow.innerHTML = "<style></style><div></div>";
    const page = shadow.lastElementChild as HTMLElement;
    // Constant text from liveCode.ts. The browser closes the tags that are not typed yet.
    const next = document.createElement("template");
    next.innerHTML = FILES[0].lines.slice(0, html).join("\n");
    // Keep pictures that are already loaded, so they do not blink with every new line.
    const loaded = new Map([...page.querySelectorAll("img")].map((img) => [img.getAttribute("src"), img]));
    next.content.querySelectorAll("img").forEach((img) => {
      const old = loaded.get(img.getAttribute("src"));
      if (old) img.replaceWith(old);
    });
    const before = page.querySelectorAll("*").length;
    page.replaceChildren(next.content);
    if (!window.matchMedia(MOTION_OK).matches) return;
    // What the newest line added drops into place.
    [...page.querySelectorAll("*")].slice(before).forEach((added) => {
      added.animate([{ opacity: 0, transform: "translateY(-28px) scale(1.05)" }, { opacity: 1, transform: "none" }], { duration: 420, easing: "cubic-bezier(0.22, 1.4, 0.36, 1)" });
    });
  }, [html]);

  useEffect(() => {
    const style = host.current?.shadowRoot?.querySelector("style");
    if (style) style.textContent = `${RESET}\n${FILES[1].lines.slice(0, css).join("\n")}`;
  }, [css]);

  useEffect(() => {
    const book = host.current?.shadowRoot?.querySelector<HTMLButtonElement>("#book");
    if (!book) return;
    book.tabIndex = js ? 0 : -1;
    if (!js) return;
    // Same as app.js: the page's security policy does not allow running code from text.
    const onClick = () => {
      book.textContent = "Ember and Halfmoon are free";
    };
    book.addEventListener("click", onClick);
    return () => book.removeEventListener("click", onClick);
  }, [html, js]);

  return <div ref={host} className="h-full" />;
}

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, m } from "motion/react";
import { GITHUB_REPO_URL, NAV_LINKS } from "@/data/site";
import useSections from "@/hooks/useSections";
import { ScrollTrigger, gsap, useGSAP } from "@/lib/gsap";

export default function Nav({ onOpenDemo, dark, onToggleTheme }: { onOpenDemo: () => void; dark: boolean; onToggleTheme: () => void }) {
  const [open, setOpen] = useState(false);
  const current = useSections();
  const tape = useRef<HTMLSpanElement>(null);

  // A measuring tape along the bar shows how far down the page you are.
  useGSAP(() => {
    ScrollTrigger.create({ start: 0, end: "max", onUpdate: ({ progress }) => gsap.set(tape.current, { scaleX: progress }) });
  });

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <header className="fixed inset-x-0 top-0 z-50 px-3 pt-3 md:px-6">
      <div className="sheet relative mx-auto flex h-14 max-w-[88rem] items-center justify-between gap-4 pr-2 pl-4 whitespace-nowrap">
        <a href="#top" className="flex items-center gap-2.5 text-xl font-extrabold [font-stretch:80%]">
          <img src="./images/logo.png" alt="" width="30" height="30" /> WebDep
        </a>
        <nav aria-label="Main" className="hidden items-center gap-4 lg:flex xl:gap-6">
          {NAV_LINKS.slice(0, -1).map((link) => <a key={link.id} href={`#${link.id}`} aria-current={current === link.id ? "true" : undefined} className="py-2 font-semibold decoration-red decoration-wavy underline-offset-4 hover:underline aria-[current]:underline">{link.label}</a>)}
          <a href={GITHUB_REPO_URL} className="py-2 font-semibold decoration-red decoration-wavy underline-offset-4 hover:underline">GitHub</a>
        </nav>
        <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-[3px] overflow-hidden"><span ref={tape} className="block h-full origin-left scale-x-0 bg-yellow" /></span>
        <div className="flex items-center gap-1.5">
          <button type="button" onClick={onOpenDemo} className="hidden min-h-11 px-3 font-semibold decoration-red decoration-wavy underline-offset-4 hover:underline sm:block">Live demo</button>
          <button type="button" aria-pressed={dark} aria-label="Dark mode" title={dark ? "Turn the light on" : "Turn the light off"} onClick={onToggleTheme} className="group grid size-11 place-items-center">
            <svg aria-hidden="true" viewBox="0 0 24 24" className="size-6 transition-transform duration-500 group-hover:rotate-12" fill={dark ? "var(--color-yellow)" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              {dark ? <path d="M20 14.5C17 19 10 19.5 6.5 15.5S4.5 5 10 3.5C8.5 8 13 15.5 20 14.5Z" /> : <><path d="M12.2 7.5c3 0 4.5 2 4.3 4.7s-2.3 4.4-4.7 4.2-4.4-2-4.2-4.6 2-4.3 4.6-4.3Z" /><path d="M12 2v2.2M12 19.8V22M2 12.2h2.2M19.8 12H22M4.8 5l1.6 1.5M17.6 17.5 19.2 19M5 19.2l1.5-1.7M17.5 6.5 19 4.8" /></>}
            </svg>
          </button>
          <a href="#install" className="grid min-h-10 place-items-center rounded-[0.9rem_0.7rem_1rem_0.8rem] bg-ink px-4 font-bold text-paper transition-colors hover:bg-[#1f4bff] hover:text-white">Install</a>
          <button type="button" aria-expanded={open} aria-controls="menu" aria-label={open ? "Close menu" : "Open menu"} onClick={() => setOpen(!open)} className="grid size-11 place-items-center lg:hidden">
            <svg aria-hidden="true" viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
              <path d={open ? "M5 5.5 19 19M19 5 5.5 19" : "M3 7c6-1.5 12 1 18 0M3 12.5c7 1 11-1 18 0M3 18c5-1 13 1 18-.5"} />
            </svg>
          </button>
        </div>
      </div>
      <AnimatePresence>
        {open ? (
          <m.nav
            id="menu"
            aria-label="Menu"
            initial={{ opacity: 0, rotateX: -75 }}
            animate={{ opacity: 1, rotateX: 0 }}
            exit={{ opacity: 0, rotateX: -75 }}
            transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
            style={{ transformOrigin: "top", transformPerspective: 800 }}
            className="mt-1 ml-auto w-64 bg-[#ffe27a] p-5 text-night shadow-[0_22px_30px_-14px_rgb(35_38_46/0.6)] lg:hidden"
          >
            <ul className="hand text-3xl">
              {NAV_LINKS.map((link) => <li key={link.id}><a href={`#${link.id}`} onClick={() => setOpen(false)} className="block py-2">{link.label}</a></li>)}
              <li><button type="button" className="py-2" onClick={() => { setOpen(false); onOpenDemo(); }}>Live demo</button></li>
              <li><a href={GITHUB_REPO_URL} className="block py-2">GitHub</a></li>
            </ul>
          </m.nav>
        ) : null}
      </AnimatePresence>
    </header>
  );
}

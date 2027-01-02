import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Icon, type IconName } from "./kit";

const NAV: [string, IconName][] = [["Home", "home"], ["Websites", "globe"], ["Services", "terminal"], ["Games", "game"], ["Databases", "database"], ["Uptime", "pulse"], ["Admin", "shield"]];
const SIZES = { wide: { w: 1120, h: 720 }, compact: { w: 400, h: 560 } };

/**
 * The panel, drawn at its own size and scaled to the room it gets. Narrow screens get the phone layout.
 * Inside, `@min-[900px]:` is the desktop layout.
 */
export default function PanelWindow({ open, label, children }: { open: string; label: string; children: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1120);
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const wide = width >= 620;
  const size = wide ? SIZES.wide : SIZES.compact;
  const scale = width / size.w;
  return (
    <div ref={frame} role="img" aria-label={label} className="relative w-full overflow-hidden rounded-xl bg-panel" style={{ height: size.h * scale }}>
      <div className="@container absolute top-0 left-0 flex origin-top-left flex-col text-panel-text" style={{ width: size.w, height: size.h, transform: `scale(${scale})` }}>
        <div className="flex h-16 shrink-0 items-center justify-between border-b border-white/8 px-4 @min-[900px]:px-8">
          <span className="flex items-center gap-2.5"><img src="./images/logo-mark.svg" alt="" width="34" height="34" /><span><b className="block font-display text-2xl leading-none font-normal tracking-wider">WEBDEP</b><small className="block text-[0.625rem] font-semibold tracking-widest text-panel-muted">VPS MANAGER</small></span></span>
          {wide ? (
            <span className="flex h-full gap-1">
              {NAV.map(([name, icon]) => (
                <span key={name} className={`relative flex flex-col items-center justify-center gap-1 px-3 text-xs font-semibold ${name === open ? "text-white" : "text-panel-muted"}`}>
                  <Icon name={icon} className="size-5" />{name}
                  {name === open ? <i className="absolute inset-x-2 bottom-0 h-[3px] rounded-full bg-[#45b8e0]" /> : null}
                </span>
              ))}
            </span>
          ) : null}
          <span className="flex items-center gap-2"><span className="grid size-9 place-items-center rounded-xl border border-white/8 bg-white/4"><Icon name="search" /></span><span className="grid size-9 place-items-center rounded-full bg-[#33505f] text-xs font-bold">AM</span></span>
        </div>
        <div className="min-h-0 flex-1 overflow-hidden px-4 pt-5 @min-[900px]:px-8 @min-[900px]:pt-7">{children}</div>
        {wide ? null : (
          <div className="flex h-14 shrink-0 items-center justify-around border-t border-white/8 bg-panel">
            {NAV.filter(([name]) => !["Services", "Admin"].includes(name)).map(([name, icon]) => <span key={name} className={`flex flex-col items-center gap-0.5 text-[0.625rem] font-semibold ${name === open ? "text-[#7fd0ec]" : "text-panel-muted"}`}><Icon name={icon} className="size-5" />{name}</span>)}
          </div>
        )}
      </div>
    </div>
  );
}

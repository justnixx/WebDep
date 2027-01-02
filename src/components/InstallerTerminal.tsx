import type { ReactNode } from "react";
import { clamp } from "@/components/panel/kit";
import { INSTALL_RUN, MENU_HEAD, OPTIONS, type Line } from "@/data/installer";
import { INSTALL_COMMAND } from "@/data/site";

const COLOR: Record<Line["kind"], string> = { plain: "text-[#c9ccd3]", say: "text-[#e9ebf1]", good: "text-[#6fe09a]", ask: "text-white", hidden: "text-white" };
/** How much scroll a line takes, in lines. Typing an answer takes longer than printing. */
const cost = (line: Line) => (line.kind === "hidden" ? 2.4 : line.kind === "ask" ? (line.answer ? 3.2 : 2) : 1);

const Caret = () => <span className="ml-px inline-block h-[1.05em] w-[0.55em] translate-y-[0.18em] bg-[#ffe27a]" />;

function Row({ children, className = "" }: { children?: ReactNode; className?: string }) {
  return <p className={`min-h-[1.55em] whitespace-pre-wrap [overflow-wrap:anywhere] ${className}`}>{children}</p>;
}

function Answer({ text, typed }: { text: string; typed: number }) {
  // The question stands for a moment, the answer is typed, then Enter.
  const t = clamp((typed - 0.25) / 0.6);
  if (!text) return typed < 0.7 ? <Caret /> : <span className="text-white/45">&#8629; Enter</span>;
  return <><b className="font-medium text-[#ffe27a]">{text.slice(0, Math.round(t * text.length))}</b>{typed < 1 ? <Caret /> : null}</>;
}

/** Scroll marks: the command is typed, the menu is printed, option 1 is picked, and it runs to the end. */
const AT = { typed: 0.13, menu: 0.16, printed: 0.26, pick: 0.31, run: 0.35 };
const RUN_COST = INSTALL_RUN.reduce((sum, line) => sum + cost(line), 0);
const ROWS = MENU_HEAD.length + OPTIONS.length + 2;

/** The install from the first key to the address of the panel. `p` is how far it is, 0 to 1. */
export default function InstallerTerminal({ p }: { p: number }) {
  const command = INSTALL_COMMAND.slice(0, Math.round(clamp(p / AT.typed) * INSTALL_COMMAND.length));
  const printed = clamp((p - AT.menu) / (AT.printed - AT.menu)) * ROWS;
  const picked = p >= AT.pick ? "1" : "";
  let left = clamp((p - AT.run) / (1 - AT.run)) * RUN_COST;
  const shown: ReactNode[] = [];
  INSTALL_RUN.forEach((line, i) => {
    if (left <= 0) return;
    const part = clamp(left / cost(line));
    left -= cost(line);
    shown.push(
      <Row key={i} className={COLOR[line.kind]}>
        {line.kind === "say" ? <span className="text-[#5cd6e8]">[webdep] </span> : null}
        {line.text}
        {line.kind === "ask" ? <Answer text={line.answer} typed={part} /> : null}
        {line.kind === "hidden" ? (part < 0.8 ? <Caret /> : <span className="text-white/45">(hidden)</span>) : null}
      </Row>,
    );
  });

  return (
    <div aria-hidden="true" className="flex h-full flex-col overflow-hidden rounded-xl bg-[#101320] text-left ring-1 ring-white/12">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-white/10 bg-[#171b2b] px-4">
        <i className="size-3 rounded-full bg-[#ff6b6b]" /><i className="size-3 rounded-full bg-[#f2b04a]" /><i className="size-3 rounded-full bg-[#3fce72]" />
        <span className="ml-2 truncate font-mono text-xs text-white/60">you@your-server</span>
      </div>
      {/* Anchored to the bottom, so older lines roll off the top like in a real terminal. */}
      <div className="flex min-h-0 flex-1 flex-col justify-end overflow-hidden px-3 py-2.5 font-mono text-[0.72rem] leading-[1.55] md:px-5 md:py-4 md:text-[0.82rem]">
        <div className="min-h-full shrink-0">
          <Row className="text-[#e9ebf1]"><span className="text-[#ffe27a]">$ </span>{command}{p < AT.menu ? <Caret /> : null}</Row>
          {printed > 0 ? <Row /> : null}
          {MENU_HEAD.map((text, i) => (printed > i ? <p key={i} className="min-h-[1.55em] overflow-hidden whitespace-pre text-[#5cd6e8]">{text}</p> : null))}
          {OPTIONS.map((item, i) => {
            if (printed <= MENU_HEAD.length + i) return null;
            const on = item.key === picked;
            return (
              <Row key={item.key} className={on ? "rounded bg-[#ffe27a] text-[#15171c]" : picked ? "text-white/50" : "text-[#e9ebf1]"}>
                {`    ${item.key}) ${item.name.padEnd(14)}`}<span className={on ? "" : "max-md:hidden"}>- {item.hint}</span>
              </Row>
            );
          })}
          {printed > ROWS - 2 ? <Row className={picked ? "text-white/50" : "text-[#e9ebf1]"}>{"    0) Exit"}</Row> : null}
          {printed >= ROWS ? <><Row /><Row className="text-white">{"  Choose an option [1]: "}{picked ? <b className="font-medium text-[#ffe27a]">{picked}</b> : <Caret />}</Row></> : null}
          {shown}
          {p >= 1 ? <Row><span className="text-[#ffe27a]">$ </span><Caret /></Row> : null}
        </div>
      </div>
    </div>
  );
}

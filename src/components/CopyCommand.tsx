import { useEffect, useRef, useState } from "react";
import { INSTALL_COMMAND } from "@/data/site";

type CopyState = "idle" | "copied" | "failed";
const LABEL: Record<CopyState, string> = { idle: "Copy", copied: "Copied!", failed: "Selected" };

/** The install command on one line, with its button. */
export default function CopyCommand({ className = "" }: { className?: string }) {
  const code = useRef<HTMLSpanElement>(null);
  const [copy, setCopy] = useState<CopyState>("idle");

  useEffect(() => {
    if (copy === "idle") return;
    const timer = window.setTimeout(() => setCopy("idle"), 2400);
    return () => window.clearTimeout(timer);
  }, [copy]);

  const onCopy = () => {
    // Browsers have no clipboard on plain http addresses other than localhost.
    const copied = navigator.clipboard?.writeText(INSTALL_COMMAND) ?? Promise.reject(new Error("No clipboard"));
    copied.then(() => setCopy("copied"), () => {
      // No clipboard access: select the command so that one key press copies it.
      if (code.current) window.getSelection()?.selectAllChildren(code.current);
      setCopy("failed");
    });
  };

  return (
    <div className={`flex items-center gap-2 rounded-xl bg-[#101320] p-1.5 pl-4 text-[#e9ebf1] ring-1 ring-white/12 ${className}`}>
      <code className="min-w-0 flex-1 overflow-hidden font-mono text-sm text-ellipsis whitespace-nowrap"><span aria-hidden="true" className="text-[#ffe27a] select-none">$ </span><span ref={code}>{INSTALL_COMMAND}</span></code>
      <button type="button" onClick={onCopy} aria-label="Copy the install command" className="min-h-11 min-w-24 shrink-0 rounded-lg bg-[#1f4bff] px-4 font-bold text-white hover:bg-[#3d63ff]">{LABEL[copy]}</button>
      <span role="status" className="sr-only">{copy === "copied" ? "Copied" : copy === "failed" ? "The command is selected. Press copy on your keyboard." : ""}</span>
    </div>
  );
}

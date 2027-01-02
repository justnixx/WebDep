import type { ReactNode } from "react";
import { Pencil } from "./Stationery";
import { Underline } from "./Sketch";

/** A drawing tool whose tip sits exactly on its own left/top position. Hidden until an animation moves it. */
export function ToolTip({ name = "", turn = 126, className, children }: { name?: string; turn?: number; className: string; children: ReactNode }) {
  return (
    <span data-tip={name} aria-hidden="true" className="pointer-events-none invisible absolute top-0 left-0 z-10 block size-0 motion-reduce:hidden">
      <span className={`absolute top-0 right-0 block origin-right -translate-y-1/2 ${className}`} style={{ rotate: `${turn}deg` }}>{children}</span>
    </span>
  );
}

export function PencilTip({ name, className = "w-40 md:w-56" }: { name?: string; className?: string }) {
  return <ToolTip name={name} className={className}><Pencil /></ToolTip>;
}

/** An underline with the pencil that draws it. */
export function PennedUnderline({ className = "", ...line }: { kind?: "swoosh" | "double"; color?: string; className?: string }) {
  return (
    <span data-penned="" aria-hidden="true" className={`pointer-events-none absolute block ${className}`}>
      <Underline {...line} className="inset-0 h-full w-full" />
      <PencilTip className="w-36 md:w-52" />
    </span>
  );
}

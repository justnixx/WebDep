import type { PointerEvent } from "react";
import { m, useMotionValue, useReducedMotion, useSpring } from "motion/react";
import { EASE_OUT, SectionHeading, staggerDelay } from "@/components/Reveal";
import { FEATURES, type Feature } from "@/data/site";

// Decorative mouse-tracking follows a spring (it can be redirected at any moment and carries
// velocity), critically damped: the card leans toward the cursor and settles without wobbling.
const TILT_SPRING = { stiffness: 300, damping: 30, mass: 0.6 };
const MAX_TILT = 5;

function FeatureCard({ f, i }: { f: Feature; i: number }) {
  const reduce = useReducedMotion();
  const tiltX = useSpring(useMotionValue(0), TILT_SPRING);
  const tiltY = useSpring(useMotionValue(0), TILT_SPRING);

  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const rect = el.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    el.style.setProperty("--spot-x", `${x * 100}%`);
    el.style.setProperty("--spot-y", `${y * 100}%`);
    // Tilt only for a real mouse: a tap on touch would leave the card stuck leaning.
    if (reduce || e.pointerType !== "mouse") return;
    tiltX.set((0.5 - y) * MAX_TILT * 2);
    tiltY.set((x - 0.5) * MAX_TILT * 2);
  };
  const onLeave = () => {
    tiltX.set(0);
    tiltY.set(0);
  };

  return (
    <m.div
      onPointerMove={onMove}
      onPointerLeave={onLeave}
      initial={{ opacity: 0, y: 24, rotateX: 10 }}
      whileInView={{ opacity: 1, y: 0, rotateX: 0 }}
      style={{ transformPerspective: 900 }}
      viewport={{ once: true, margin: "-60px" }}
      transition={{ duration: 0.6, delay: staggerDelay(i), ease: EASE_OUT }}
      className="glass group relative overflow-hidden bg-background/80 p-7 backdrop-blur-md"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-300 group-hover:opacity-100"
        style={{
          background:
            "radial-gradient(260px circle at var(--spot-x, 50%) var(--spot-y, 50%), color-mix(in srgb, var(--accent) 12%, transparent), transparent 70%)",
        }}
      />
      <m.div className="relative" style={{ rotateX: tiltX, rotateY: tiltY, transformPerspective: 900 }}>
        <div className="grid size-10 place-items-center rounded-xl border border-border text-accent transition-[transform,border-color] duration-200 ease-[var(--ease-out)] group-hover:-translate-y-0.5 group-hover:border-accent/40">
          <f.icon className="size-[18px]" strokeWidth={1.75} />
        </div>
        <h3 className="mt-5 text-[15px] font-semibold text-foreground">{f.title}</h3>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{f.text}</p>
      </m.div>
    </m.div>
  );
}

export default function Features() {
  return (
    <section id="features" className="scroll-mt-20 border-t border-border px-4 py-24 sm:px-6">
      <SectionHeading eyebrow="Features" title="Everything a small PaaS needs" text="Built in, not bolted on." />

      <div className="mx-auto mt-14 grid max-w-5xl gap-px overflow-hidden rounded-2xl border border-border bg-border sm:grid-cols-2 lg:grid-cols-3">
        {FEATURES.map((f, i) => (
          <FeatureCard key={f.title} f={f} i={i} />
        ))}
      </div>
    </section>
  );
}

import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { AnimatePresence, LazyMotion, MotionConfig, m } from "motion/react";
import Footer from "@/components/Footer";
import Nav from "@/components/Nav";
import useSmoothScroll from "@/hooks/useSmoothScroll";
import useTheme from "@/hooks/useTheme";
import { ScrollTrigger } from "@/lib/gsap";
import { MOTION_ON } from "@/lib/motion";
import Access from "@/sections/Access";
import Hero from "@/sections/Hero";
import Hosted from "@/sections/Hosted";
import Install from "@/sections/Install";
import Isolation from "@/sections/Isolation";
import SignIn from "@/sections/SignIn";
import Reach from "@/sections/Reach";
import Toolkit from "@/sections/Toolkit";
import Tour from "@/sections/Tour";
import Worldwide from "@/sections/Worldwide";

const PanelDemo = lazy(() => import("@/components/PanelDemo"));
const loadMotionFeatures = () => import("@/lib/motionFeatures").then((mod) => mod.default);

/** The demo slides over the page like a fresh sheet; the page stays underneath, where the visitor left it. */
export default function App() {
  const [demoOpen, setDemoOpen] = useState(() => window.location.hash === "#demo");
  const { theme, toggle } = useTheme();
  useSmoothScroll(MOTION_ON && !demoOpen);

  useEffect(() => {
    const onHash = () => setDemoOpen(window.location.hash === "#demo");
    window.addEventListener("hashchange", onHash);
    // Handwriting changes the height of the page once it loads.
    void document.fonts.ready.then(() => ScrollTrigger.refresh());
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    document.body.style.overflow = demoOpen ? "hidden" : "";
  }, [demoOpen]);

  const openDemo = useCallback(() => {
    setDemoOpen(true);
    window.history.pushState(null, "", "#demo");
  }, []);
  const exitDemo = useCallback(() => {
    setDemoOpen(false);
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
  }, []);

  return (
    <LazyMotion features={loadMotionFeatures} strict>
      <MotionConfig reducedMotion={MOTION_ON ? "never" : "always"}>
        <div inert={demoOpen} className="overflow-x-clip">
          <a href="#install" className="fixed top-2 left-2 z-[70] -translate-y-20 bg-yellow px-4 py-3 font-bold text-night focus:translate-y-0">Skip to install</a>
          <Nav onOpenDemo={openDemo} dark={theme === "dark"} onToggleTheme={toggle} />
          <main>
            <Hero onOpenDemo={openDemo} />
            <Tour onOpenDemo={openDemo} />
            <Isolation />
            <Access />
            <SignIn />
            <Hosted onOpenDemo={openDemo} />
            <Reach />
            <Worldwide />
            <Toolkit />
            <Install />
          </main>
          <Footer />
        </div>
        <AnimatePresence>
          {demoOpen ? (
            <m.div
              key="demo"
              initial={{ y: "105%", rotate: 4 }}
              animate={{ y: 0, rotate: 0 }}
              exit={{ y: "105%", rotate: -3 }}
              transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
              className="fixed inset-0 z-[80] bg-paper"
            >
              <Suspense fallback={null}>
                <PanelDemo onExit={exitDemo} />
              </Suspense>
            </m.div>
          ) : null}
        </AnimatePresence>
      </MotionConfig>
    </LazyMotion>
  );
}

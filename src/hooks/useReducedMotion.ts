import { MOTION_ON } from "@/lib/motion";

/** True when the page should stand still: the device asks for it, or the visitor chose it here. */
export default function useReducedMotion() {
  return !MOTION_ON;
}

/** Gaps between strokes, as a share of the average stroke: the time the pencil is off the paper. */
const LIFT = 0.45;

const ease = (t: number) => t * t * (3 - 2 * t);

export interface PencilRun {
  /** Shows the drawing as it is at `progress` (0 to 1). Works in both directions. */
  render: (progress: number) => void;
  clear: () => void;
}

/**
 * Draws `paths` one after the other with the pencil `tip` on the line, lifted between strokes.
 * `followers[i]` are extra paths drawn in step with `paths[i]`. The tip takes the colour of its line.
 * The tip must be positioned inside a box that matches the drawing's `width` x `height` view box.
 */
export function pencilRun(paths: SVGPathElement[], tip: HTMLElement, width: number, height: number, followers: SVGPathElement[][] = []): PencilRun {
  const hold = tip.firstElementChild as HTMLElement;
  // Long lines are drawn faster than short ones, as a hand does.
  const weights = paths.map((path) => Math.sqrt(path.getTotalLength()) + 2);
  const lift = (weights.reduce((sum, w) => sum + w, 0) / paths.length) * LIFT;
  let clock = 0;
  const strokes = paths.map((path, i) => {
    const length = path.getTotalLength();
    const matrix = path.transform.baseVal.numberOfItems ? path.transform.baseVal.consolidate()?.matrix : undefined;
    const at = (share: number) => {
      const point = path.getPointAtLength(length * share);
      return matrix ? point.matrixTransform(matrix) : point;
    };
    const start = clock;
    clock += weights[i] + lift;
    return { lines: [path, ...(followers[i] ?? [])], color: path.getAttribute("stroke") ?? "", at, start, end: start + weights[i], first: at(0), last: at(1), shown: -1 };
  });
  const total = clock - lift;

  const place = (x: number, y: number, raised: number, tilt: number) => {
    tip.style.left = `${(x / width) * 100}%`;
    tip.style.top = `${(y / height) * 100}%`;
    hold.style.transform = `rotate(${tilt}deg) translateX(${-raised * 22}px)`;
  };

  return {
    render(progress) {
      const now = progress * total;
      let current = 0;
      strokes.forEach((stroke, i) => {
        const share = ease(Math.min(1, Math.max(0, (now - stroke.start) / (stroke.end - stroke.start))));
        if (now >= stroke.start) current = i;
        if (share === stroke.shown) return;
        stroke.shown = share;
        for (const line of stroke.lines) {
          line.style.strokeDasharray = share === 1 ? "none" : "1 2";
          line.style.strokeDashoffset = share === 1 ? "0" : String(1.001 - share);
        }
      });
      tip.style.visibility = progress > 0 && progress < 1 ? "visible" : "hidden";
      tip.style.opacity = String(Math.min(1, progress * 40, (1 - progress) * 40));

      const stroke = strokes[current];
      const next = strokes[current + 1];
      tip.style.color = stroke.color;
      // Leaning with the hand: upright on the left of the sheet, flatter on the right.
      const lean = (x: number) => (x / width - 0.5) * 16;
      if (now > stroke.end && next) {
        const t = ease((now - stroke.end) / (next.start - stroke.end));
        const x = stroke.last.x + (next.first.x - stroke.last.x) * t;
        place(x, stroke.last.y + (next.first.y - stroke.last.y) * t, Math.sin(Math.PI * t), lean(x));
      } else {
        const point = stroke.at(Math.max(0, stroke.shown));
        place(point.x, point.y, 0, lean(point.x) + Math.sin(stroke.shown * Math.PI * 4) * 2.5);
      }
    },
    clear() {
      strokes.flatMap((stroke) => stroke.lines).forEach((line) => {
        line.style.strokeDasharray = "";
        line.style.strokeDashoffset = "";
      });
      tip.removeAttribute("style");
      hold.style.transform = "";
    },
  };
}

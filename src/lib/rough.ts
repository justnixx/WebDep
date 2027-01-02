/** Hand-drawn SVG paths. Every shape takes a seed, so it wobbles but never changes between renders. */

function random(seed: number) {
  let a = seed * 7919 + 13;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const n = (v: number) => Math.round(v * 10) / 10;

function strokeTo(x1: number, y1: number, x2: number, y2: number, r: () => number, wobble: number) {
  const off = () => (r() - 0.5) * 2 * wobble;
  const at = (t: number) => `${n(x1 + (x2 - x1) * t + off())} ${n(y1 + (y2 - y1) * t + off())}`;
  return `C${at(0.33)} ${at(0.67)} ${n(x2)} ${n(y2)}`;
}

export function roughLine(x1: number, y1: number, x2: number, y2: number, seed = 1, wobble = 2) {
  return `M${n(x1)} ${n(y1)}${strokeTo(x1, y1, x2, y2, random(seed), wobble)}`;
}

/** One continuous rectangle. Its last corner overshoots a little, like a quick pencil box, unless `overshoot` is off. */
export function roughRect(x: number, y: number, w: number, h: number, seed = 1, wobble = 2, overshoot = true) {
  const r = random(seed);
  const j = () => (r() - 0.5) * 2 * wobble;
  const corners = [[x + w, y], [x + w, y + h], [x, y + h], [x, y]].map(([cx, cy]) => [cx + j(), cy + j()]);
  let px = x + j();
  let py = y + j();
  let d = `M${n(px)} ${n(py)}`;
  for (const [cx, cy] of corners) {
    d += strokeTo(px, py, cx, cy, r, wobble);
    [px, py] = [cx, cy];
  }
  if (!overshoot) return `${d}Z`;
  return `${d}L${n(x + Math.min(w * 0.12, 14))} ${n(y + j() * 1.5)}`;
}

/** An ellipse that goes round slightly more than once. */
export function roughEllipse(cx: number, cy: number, rx: number, ry: number, seed = 1, wobble = 0.06) {
  const r = random(seed);
  const points: [number, number][] = [];
  for (let i = 0; i <= 14; i += 1) {
    const a = -2 + (i / 12) * Math.PI * 2;
    const k = 1 + (r() - 0.5) * 2 * wobble;
    points.push([cx + Math.cos(a) * rx * k, cy + Math.sin(a) * ry * k]);
  }
  return smooth(points);
}

/** A smooth curve through points (Catmull-Rom). */
export function smooth(points: [number, number][]) {
  let d = `M${n(points[0][0])} ${n(points[0][1])}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[i - 1] ?? points[i];
    const [p1, p2] = [points[i], points[i + 1]];
    const p3 = points[i + 2] ?? p2;
    d += `C${n(p1[0] + (p2[0] - p0[0]) / 6)} ${n(p1[1] + (p2[1] - p0[1]) / 6)} ${n(p2[0] - (p3[0] - p1[0]) / 6)} ${n(p2[1] - (p3[1] - p1[1]) / 6)} ${n(p2[0])} ${n(p2[1])}`;
  }
  return d;
}

/** Zigzag used for scribbled fills and placeholder text. */
export function scribble(x: number, y: number, w: number, h: number, turns: number, seed = 1) {
  const r = random(seed);
  const points: [number, number][] = [];
  for (let i = 0; i <= turns; i += 1) {
    points.push([x + (w * i) / turns + (r() - 0.5) * 3, i % 2 ? y + h + (r() - 0.5) * 3 : y + (r() - 0.5) * 3]);
  }
  return smooth(points);
}

/** Slanted back-and-forth colouring that fills a box, as with a crayon. */
export function hatch(x: number, y: number, w: number, h: number, step: number, seed = 1) {
  const r = random(seed);
  const slant = Math.min(h * 0.22, 34);
  const jitter = () => (r() - 0.5) * step * 0.6;
  let d = `M${n(x)} ${n(y)}`;
  for (let at = 0, up = false; at <= w + slant; at += step, up = !up) {
    const px = Math.min(x + w, Math.max(x, x + at - (up ? 0 : slant)));
    d += `L${n(px)} ${n(up ? y + jitter() : y + h + jitter())}`;
  }
  return d;
}

/** A ragged edge across a 1200-wide strip. */
export function tornEdge(height: number, seed = 1) {
  const r = random(seed);
  let d = `M0 ${height}L0 ${n(height * 0.5)}`;
  for (let x = 12; x < 1200; x += 9 + r() * 16) d += `L${n(x)} ${n(height * (0.15 + r() * 0.6))}`;
  return `${d}L1200 ${n(height * 0.4)}L1200 ${height}Z`;
}

type Point = [number, number];

/** A path made of straight lines and curves that can be drawn, and followed by a dot without touching the DOM. */
export interface Route {
  d: string;
  at: (share: number) => Point;
}

/** `start`, then segments: one point is a straight line, three are a cubic curve. */
export function makeRoute(start: Point, ...segments: Point[][]): Route {
  const points: Point[] = [start];
  let d = `M${start.join(" ")}`;
  for (const segment of segments) {
    const from = points[points.length - 1];
    if (segment.length === 1) {
      d += `L${segment[0].join(" ")}`;
      points.push(segment[0]);
      continue;
    }
    const [a, b, to] = segment;
    d += `C${a.join(" ")} ${b.join(" ")} ${to.join(" ")}`;
    for (let i = 1; i <= 16; i += 1) {
      const t = i / 16;
      const u = 1 - t;
      const mix = (k: 0 | 1) => u ** 3 * from[k] + 3 * u * u * t * a[k] + 3 * u * t * t * b[k] + t ** 3 * to[k];
      points.push([mix(0), mix(1)]);
    }
  }
  const marks = [0];
  for (let i = 1; i < points.length; i += 1) marks.push(marks[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  const total = marks[marks.length - 1];
  return {
    d,
    at(share) {
      const want = Math.min(1, Math.max(0, share)) * total;
      const i = Math.max(1, marks.findIndex((mark) => mark >= want));
      const part = (want - marks[i - 1]) / (marks[i] - marks[i - 1] || 1);
      return [points[i - 1][0] + (points[i][0] - points[i - 1][0]) * part, points[i - 1][1] + (points[i][1] - points[i - 1][1]) * part];
    },
  };
}

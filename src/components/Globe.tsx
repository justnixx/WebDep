import { useEffect, useRef } from "react";
import { geoGraticule10, geoInterpolate, geoOrthographic, geoPath, geoRotation } from "d3-geo";
import { feature } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import world from "world-atlas/land-110m.json";
import { SERVERS, TRANSFERS } from "@/data/servers";
import useReducedMotion from "@/hooks/useReducedMotion";

const topology = world as unknown as Topology<{ land: GeometryCollection }>;
const LAND = feature(topology, topology.objects.land);
const GRID = geoGraticule10();
const INK = "#23262e";
const TILT = -16;
const RAD = Math.PI / 180;
const TRIP = 3.4; // seconds for a file to arrive

/** A line between two servers that rises above the ground. */
const routes = new Map<string, { along: (t: number) => [number, number]; height: number }>();
function route(from: number, to: number) {
  const key = `${from}-${to}`;
  let found = routes.get(key);
  if (!found) {
    const along = geoInterpolate(SERVERS[from].at, SERVERS[to].at);
    const [a, b] = [SERVERS[from].at, SERVERS[to].at].map(([lon, lat]) => [Math.cos(lat * RAD) * Math.cos(lon * RAD), Math.cos(lat * RAD) * Math.sin(lon * RAD), Math.sin(lat * RAD)]);
    const angle = Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
    found = { along, height: 0.05 + angle * 0.085 };
    routes.set(key, found);
  }
  return found;
}

/**
 * A turning classroom globe. `state.servers` is how many servers have joined (the first is the panel);
 * with `state.sharing` they also send each other files. It is read on every frame, so changing it needs no render.
 */
export default function Globe({ state }: { state: React.RefObject<{ servers: number; sharing: boolean }> }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const reduced = useReducedMotion();

  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    let size = 0;
    let frame = 0;
    let last = 0;
    let turn = -SERVERS[0].at[0];
    let clock = 1.6;
    const joined = SERVERS.map(() => 0); // 0 to 1, how far each server has arrived

    const resize = () => {
      const ratio = Math.min(window.devicePixelRatio, 2);
      size = el.clientWidth;
      el.width = size * ratio;
      el.height = size * ratio;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    };

    const draw = () => {
      const R = size * 0.385;
      const c = size / 2;
      const rotation: [number, number] = [turn, TILT];
      const project = geoOrthographic().scale(R).translate([c, c]).rotate(rotation).clipAngle(90);
      const path = geoPath(project, ctx);
      const spin = geoRotation(rotation);
      /** Screen position of a place `h` above the ground, and whether the globe is in front of it. */
      const point = (place: [number, number], h = 0) => {
        const [lon, lat] = spin(place);
        const reach = R * (1 + h);
        const x = Math.cos(lat * RAD) * Math.sin(lon * RAD) * reach;
        const y = -Math.sin(lat * RAD) * reach;
        const z = Math.cos(lat * RAD) * Math.cos(lon * RAD);
        return { x: c + x, y: c + y, z, seen: z > 0 || Math.hypot(x, y) > R };
      };
      const small = size < 480;

      ctx.clearRect(0, 0, size, size);
      // Shadow, sea, land
      ctx.fillStyle = "rgb(0 0 0 / 0.18)";
      ctx.beginPath();
      ctx.ellipse(c, c + R * 1.17, R * 0.62, R * 0.06, 0, 0, 7);
      ctx.fill();
      const sea = ctx.createRadialGradient(c - R * 0.4, c - R * 0.45, R * 0.1, c, c, R);
      sea.addColorStop(0, "#9bdcff");
      sea.addColorStop(0.65, "#4fb0ee");
      sea.addColorStop(1, "#3584da");
      ctx.beginPath();
      path({ type: "Sphere" });
      ctx.fillStyle = sea;
      ctx.fill();
      ctx.beginPath();
      path(GRID);
      ctx.strokeStyle = "rgb(255 255 255 / 0.28)";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.beginPath();
      path(LAND);
      ctx.fillStyle = "#9be072";
      ctx.fill();
      ctx.lineJoin = "round";
      ctx.strokeStyle = INK;
      ctx.lineWidth = small ? 1.2 : 2;
      ctx.stroke();
      const shade = ctx.createRadialGradient(c - R * 0.35, c - R * 0.4, R * 0.5, c, c, R);
      shade.addColorStop(0, "rgb(20 20 60 / 0)");
      shade.addColorStop(1, "rgb(20 20 60 / 0.16)");
      ctx.beginPath();
      path({ type: "Sphere" });
      ctx.fillStyle = shade;
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = small ? 2.5 : 4;
      ctx.stroke();

      const line = (from: number, to: number, until: number, color: string, width: number, dash: number[]) => {
        const { along, height } = route(from, to);
        ctx.beginPath();
        let down = false;
        for (let i = 0; i <= 44; i += 1) {
          const t = (i / 44) * until;
          const at = point(along(t), Math.sin(Math.PI * t) * height);
          if (at.seen) ctx[down ? "lineTo" : "moveTo"](at.x, at.y);
          down = at.seen;
        }
        ctx.setLineDash(dash);
        ctx.lineCap = "round";
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.stroke();
        ctx.setLineDash([]);
      };

      // The panel reaches every server.
      joined.forEach((share, i) => {
        if (i && share > 0) {
          line(0, i, Math.min(1, share * 1.5), "rgb(35 38 46 / 0.75)", small ? 3.5 : 5, []);
          line(0, i, Math.min(1, share * 1.5), "#ffc917", small ? 1.8 : 2.6, []);
        }
      });

      const active = TRANSFERS.filter(({ from, to }) => state.current.sharing && joined[from] > 0.9 && joined[to] > 0.9);
      active.forEach(({ from, to }) => line(from, to, 1, "#ffffff", small ? 1.6 : 2.2, [2, 7]));

      // Servers
      joined.forEach((share, i) => {
        const at = point(SERVERS[i].at);
        if (share <= 0 || at.z < 0.05) return;
        const pop = Math.min(1, share * 2);
        const s = (small ? 0.62 : 1) * (pop + Math.sin(pop * Math.PI) * 0.35) * (i ? 1 : 1.3);
        ctx.save();
        ctx.translate(at.x, at.y);
        if (share < 1) {
          ctx.beginPath();
          ctx.arc(0, 0, share * 44, 0, 7);
          ctx.strokeStyle = `rgb(255 255 255 / ${1 - share})`;
          ctx.lineWidth = 4;
          ctx.stroke();
        }
        ctx.scale(s, s);
        ctx.fillStyle = i ? "#fffdf7" : "#ffc917";
        ctx.strokeStyle = INK;
        ctx.lineWidth = 2.5;
        for (const y of [-27, -14]) {
          ctx.beginPath();
          ctx.roundRect(-16, y, 32, 13, 3);
          ctx.fill();
          ctx.stroke();
        }
        ctx.fillStyle = "#0f9d58";
        for (const y of [-20.5, -7.5]) {
          ctx.beginPath();
          ctx.arc(-9, y, 2.6, 0, 7);
          ctx.fill();
        }
        ctx.restore();
        if (small && i && i !== joined.filter((value) => value > 0).length - 1) return;
        const label = i ? SERVERS[i].name : "Your panel";
        ctx.font = `700 ${small ? 11 : 14}px "Bricolage Grotesque Variable", sans-serif`;
        const width = ctx.measureText(label).width + 14;
        ctx.globalAlpha = pop;
        ctx.fillStyle = INK;
        ctx.beginPath();
        ctx.roundRect(at.x - width / 2, at.y + 4, width, small ? 17 : 22, 5);
        ctx.fill();
        ctx.fillStyle = i ? "#fff" : "#ffc917";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(label, at.x, at.y + (small ? 13 : 15.5));
        ctx.globalAlpha = 1;
      });

      // Files, each in a sealed capsule
      active.forEach(({ from, to }, i) => {
        const t = (clock / TRIP + i * 0.37) % 1;
        const { along, height } = route(from, to);
        const at = point(along(t), Math.sin(Math.PI * t) * height);
        if (!at.seen) return;
        const s = (small ? 0.62 : 1) * Math.min(1, Math.min(t, 1 - t) * 9);
        ctx.save();
        ctx.translate(at.x, at.y);
        ctx.scale(s, s);
        ctx.beginPath();
        ctx.arc(0, 0, 20, 0, 7);
        ctx.fillStyle = "rgb(191 230 207 / 0.92)";
        ctx.fill();
        ctx.strokeStyle = "#0f9d58";
        ctx.lineWidth = 3;
        ctx.stroke();
        // Sheet
        ctx.beginPath();
        ctx.moveTo(-8, -12);
        ctx.lineTo(4, -12);
        ctx.lineTo(9, -7);
        ctx.lineTo(9, 11);
        ctx.lineTo(-8, 11);
        ctx.closePath();
        ctx.fillStyle = "#fffdf7";
        ctx.fill();
        ctx.strokeStyle = INK;
        ctx.lineWidth = 2;
        ctx.stroke();
        // Padlock
        ctx.beginPath();
        ctx.arc(0.5, -2, 3.6, Math.PI, 0);
        ctx.stroke();
        ctx.fillStyle = "#0f9d58";
        ctx.beginPath();
        ctx.roundRect(-5, -2, 11, 9, 2);
        ctx.fill();
        ctx.restore();
      });
    };

    const step = (now: number) => {
      const passed = last ? Math.min(0.05, (now - last) / 1000) : 0;
      last = now;
      clock += passed;
      const count = state.current.servers;
      joined.forEach((share, i) => {
        joined[i] = Math.min(1, Math.max(0, share + (i < count ? passed * 1.1 : -passed * 3)));
      });
      if (state.current.sharing || count <= 1) {
        turn += passed * 13;
      } else {
        // Turn so that the newest server and the panel are both in view.
        const [home, newest] = [SERVERS[0].at[0], SERVERS[count - 1].at[0]];
        const wanted = -(home + (newest - home) * 0.62);
        const gap = ((((wanted - turn) % 360) + 540) % 360) - 180;
        turn += gap * Math.min(1, passed * 2.6);
      }
      draw();
      frame = requestAnimationFrame(step);
    };

    resize();
    const sizes = new ResizeObserver(() => {
      resize();
      if (reduced) draw();
    });
    sizes.observe(el);
    if (reduced) {
      // One still picture: everybody connected, files half way.
      joined.fill(1);
      turn = -45;
      draw();
      return () => sizes.disconnect();
    }
    const view = new IntersectionObserver(([entry]) => {
      cancelAnimationFrame(frame);
      last = 0;
      if (entry.isIntersecting) frame = requestAnimationFrame(step);
    });
    view.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      view.disconnect();
      sizes.disconnect();
    };
  }, [reduced, state]);

  return <canvas ref={canvas} role="img" aria-label="A turning globe. One panel in Frankfurt is connected to seven servers on other continents, and the servers send each other files inside locked capsules." className="block aspect-square w-full" />;
}

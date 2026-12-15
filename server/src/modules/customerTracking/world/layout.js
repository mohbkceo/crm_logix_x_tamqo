import { num } from "./iso.js";

// Places the stages along one continuous road, for any number of stages and
// both reading directions. Two compositions share the same scenes:
//   tall  phones: the road zigzags down, scenes nested in its bends
//   wide  larger screens: one panorama, scenes above and below the road
//
// Road legs always follow the isometric axes (slope ½), so the truck and the
// environments sit in true perspective with it. Curves and strokes are drawn
// on the ground plane and flattened with scale(1 .5), which makes the road
// foreshorten like everything else.

export const SLAB = 64; // half height of a scene's diamond
const SAMPLES = 10;

// Rounded path through waypoints, in ground coordinates (y doubled), with
// the length travelled at every sample.
function trace(points, radius) {
  const g = points.map(([x, y]) => [x, y * 2]);
  const toward = (a, b, d) => {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const t = Math.min(d / length, 0.5);
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  };
  let d = `M${g[0].map(num).join(" ")}`;
  const samples = [{ p: g[0], s: 0, corner: 0 }];
  const push = (p, corner) => {
    const last = samples.at(-1);
    samples.push({ p, s: last.s + Math.hypot(p[0] - last.p[0], p[1] - last.p[1]), corner });
  };
  for (let i = 1; i < g.length - 1; i++) {
    const enter = toward(g[i], g[i - 1], radius * Math.SQRT2);
    const leave = toward(g[i], g[i + 1], radius * Math.SQRT2);
    d += `L${enter.map(num).join(" ")}Q${g[i].map(num).join(" ")} ${leave.map(num).join(" ")}`;
    push(enter, i);
    for (let k = 1; k <= SAMPLES; k++) {
      const t = k / SAMPLES;
      push([0, 1].map((c) => (1 - t) ** 2 * enter[c] + 2 * t * (1 - t) * g[i][c] + t * t * leave[c]), i);
    }
  }
  d += `L${g.at(-1).map(num).join(" ")}`;
  push(g.at(-1), g.length - 1);
  const total = samples.at(-1).s;
  // Share of the road travelled at a point of a straight leg.
  const shareAt = ([x, y]) => {
    let best = { distance: Infinity, s: 0 };
    for (let i = 1; i < samples.length; i++) {
      const [a, b] = [samples[i - 1], samples[i]];
      const [vx, vy] = [b.p[0] - a.p[0], b.p[1] - a.p[1]];
      const l2 = vx * vx + vy * vy || 1;
      const t = Math.max(0, Math.min(1, ((x - a.p[0]) * vx + (y * 2 - a.p[1]) * vy) / l2));
      const distance = Math.hypot(x - a.p[0] - vx * t, y * 2 - a.p[1] - vy * t);
      if (distance < best.distance) best = { distance, s: a.s + (b.s - a.s) * t };
    }
    return best.s / total;
  };
  return { d, start: g[0], end: g.at(-1), shareAt };
}

function finish({ w, h, points, radius, stages, stops, props, rtl }) {
  const flip = ([x, y]) => (rtl ? [w - x, y] : [x, y]);
  const road = trace(points.map(flip), radius);
  return {
    w,
    h,
    d: road.d,
    start: road.start,
    end: road.end,
    stages: stages.map((s) => {
      const [x, y] = flip([s.x, s.y]);
      return { ...s, x, y, side: rtl && s.side !== "top" && s.side !== "bottom" ? { start: "end", end: "start" }[s.side] : s.side };
    }),
    stops: stops.map((s) => {
      const [x, y] = flip(s.at);
      return { x, y, share: road.shareAt([x, y]), dir: rtl ? { SE: "SW", SW: "SE" }[s.dir] : s.dir };
    }),
    props: props.map((p) => {
      const [x, y] = flip([p.x, p.y]);
      return { ...p, x, y };
    }),
  };
}

export function tall(count, rtl = false) {
  const w = 390;
  const [left, right] = [14, 376];
  const step = (right - left) / 2;
  const top = 138;
  const bend = (i) => [i % 2 ? right : left, top + i * step];
  const points = [[right + 22, top - (right + 22 - left) / 2], ...Array.from({ length: count }, (_, i) => bend(i))];
  const stage = (i) => ({ x: i % 2 ? left + 132 : right - 132, y: top + i * step, side: i % 2 ? "start" : "end", depth: i * 10 });
  const stages = Array.from({ length: count }, (_, i) => stage(i));
  const along = (i, dx) => {
    const [x, y] = bend(i);
    return [x + (i % 2 ? -dx : dx), y + dx / 2];
  };
  const stops = stages.map((_, i) => ({ at: along(i, 92), dir: i % 2 ? "SW" : "SE" }));
  points.push(along(count - 1, 118));
  const props = stages.flatMap((s, i) => {
    const out = i % 2 ? -1 : 1;
    return [
      { i, kind: "pine", x: s.x + out * 104, y: s.y - 62, s: 1.05 },
      { i, kind: i % 3 ? "bush" : "tree", x: s.x + out * 122, y: s.y - 44, s: i % 3 ? 0.9 : 0.8 },
    ];
  });
  return finish({ w, h: top + (count - 1) * step + 128, points, radius: 42, stages, stops, props, rtl });
}

export function wide(count, rtl = false) {
  const leg = 150;
  const edge = 142;
  const w = edge * 2 + leg * (count - 1);
  const valley = 292;
  const peak = valley - leg / 2;
  const bend = (i) => [edge + i * leg, i % 2 ? peak : valley];
  const stages = Array.from({ length: count }, (_, i) => {
    const [x, y] = bend(i);
    return i % 2
      ? { x, y: y + SLAB + 84, side: "bottom", depth: 30 }
      : { x, y: y - SLAB - 36, side: "top", depth: 10 };
  });
  const points = [[edge - 230, valley - 115], ...stages.map((_, i) => bend(i))];
  const last = bend(count - 1);
  points.push(count % 2 ? [last[0] + 60, last[1] - 30] : [last[0] + 96, last[1] + 48]);
  // Every stop lies on a descending leg, where the truck is seen from the front.
  const stops = stages.map((_, i) => {
    const [x, y] = bend(i);
    return { at: i % 2 ? [x + 50, y + 25] : [x - 48, y - 24], dir: "SE" };
  });
  const props = stages.flatMap((s, i) => {
    const [x, y] = bend(i);
    return i % 2
      ? [{ i, kind: "bush", x: x - 58, y: y + 74, s: 0.9 }, { i, kind: "pine", x: x + 64, y: y + 84, s: 0.9 }]
      : [{ i, kind: "tree", x: x - 12, y: y + 52, s: 0.95 }, { i, kind: "pine", x: x + 12, y: y + 62, s: 1 }, { i, kind: "bush", x: x + 2, y: y + 76, s: 0.8 }];
  });
  return finish({ w, h: peak + SLAB * 2 + 84 + 88, points, radius: 38, stages, stops, props, rtl });
}

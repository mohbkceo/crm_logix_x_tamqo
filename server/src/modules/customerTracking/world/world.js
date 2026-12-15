import { bush, mix, num, palette, pine, shade, tint, tree, truck } from "./iso.js";
import { SCENE_BOX, scene } from "./scenes.js";
import { tall, wide } from "./layout.js";

// Composes the illustrated journey: ground, road, environments, stage names
// and the delivery truck, as plain HTML and SVG. It is complete without
// JavaScript; the page script only adds motion.

const pct = (v, of) => `${Math.round((v / of) * 10000) / 100}%`;
const ROAD = 50;

function roadSvg(name, l, p, current, share) {
  const paved = `stroke-dasharray="${num(share * 1000)} 2000" pathLength="1000" data-paved="${num(share * 1000)}"`;
  const path = (c, w, extra = "") => `<path d="${l.d}" stroke="${c}" stroke-width="${w}" ${extra}/>`;
  const cap = ([x, y]) => `<circle cx="${num(x)}" cy="${num(y)}" r="${ROAD / 2}" fill="#fff" stroke="none"/>`;
  const ahead = mix("#e6e0d6", p.brand, 0.05);
  const prop = ({ i, kind, x, y, s }) => {
    const lit = i <= current;
    const leaf = lit ? (i % 2 ? p.leaf : p.leafDeep) : mix("#d3d5d6", p.brand, 0.05);
    // Props are placed in screen units; the kit expects world units.
    const [wx, wy] = [y + x / 2, y - x / 2];
    return kind === "pine" ? pine(wx, wy, s, leaf) : kind === "tree" ? tree(wx, wy, s, leaf) : bush(wx, wy, s, leaf);
  };
  return `<svg class="road road-${name}" viewBox="0 0 ${l.w} ${num(l.h)}" aria-hidden="true" focusable="false">
<g transform="translate(0 7) scale(1 .5)" fill="none" stroke-linecap="round">${path(shade(ahead, 0.16), ROAD + 10)}</g>
<g transform="scale(1 .5)" fill="none" stroke-linecap="round">${path(tint(p.slab, 0.6), ROAD + 10)}${path(ahead, ROAD)}</g>
<g transform="scale(1 .5)" fill="none">${path("#ffffff", 2.4, 'stroke-dasharray="14 14" opacity=".75"')}</g>
<g transform="scale(1 .5)" fill="none"><mask id="trk-${name}" maskUnits="userSpaceOnUse" x="-300" y="-600" width="${l.w + 600}" height="${num(l.h * 2 + 1200)}">${cap(l.start)}${share === 1 ? cap(l.end) : ""}${path("#ffffff", ROAD, `class="paved" ${paved}`)}</mask><g mask="url(#trk-${name})" stroke-linecap="round">${path(mix(p.asphalt, "#ffffff", 0.35), ROAD - 5)}${path(p.asphalt, ROAD - 8)}${path(p.warmLight, 2.6, 'stroke-dasharray="14 14" stroke-linecap="butt"')}</g></g>
${l.props.map(prop).join("")}</svg>`;
}

function truckHtml(name, l, stop, depth, p, from) {
  const facing = name === "tall" ? ["SE", "SW"] : stop.dir === "SE" ? ["SE", "NE"] : ["SW", "NW"];
  return `<svg class="truck truck-${name}" viewBox="-46 -54 92 84" aria-hidden="true" focusable="false" data-from="${num(from * 1000)}" data-to="${num(stop.share * 1000)}" style="left:${pct(stop.x, l.w)};top:${pct(stop.y, l.h)};width:${pct(92, l.w)};z-index:${depth}">${facing.map((dir) => `<g data-dir="${dir}"${dir === stop.dir ? "" : " hidden"}>${truck(dir, p)}</g>`).join("")}</svg>`;
}

// `steps`: journey steps with their localized label, state text and date.
export function renderWorld({ steps, currentIndex, exception, complete, ships, rtl, colors, craft, artwork = [], text }) {
  const p = palette(colors);
  const layouts = { tall: tall(steps.length, rtl), wide: wide(steps.length, rtl) };
  const pavedTo = (l) => (complete ? 1 : l.stops[currentIndex].share);
  const key = steps[currentIndex].key;
  const onRoad = ships && (["SHIPPED", "OUT_FOR_DELIVERY"].includes(key) || exception === "RETURNING");
  const b = SCENE_BOX;
  const place = (i) =>
    Object.entries(layouts)
      .map(([name, l]) => {
        const s = l.stages[i];
        const k = name === "tall" ? "t" : "w";
        return `--${k}x:${pct(s.x, l.w)};--${k}y:${pct(s.y, l.h)};--${k}z:${s.depth};--${k}s:${pct(b.w, l.w)}`;
      })
      .join(";");
  const scenes = steps
    .map((step, i) => {
      const own = artwork.find((a) => a.stage === step.key);
      const picture = own
        ? `<img src="${text.escape(own.url)}" width="${own.width}" height="${own.height}" alt="" ${i === currentIndex ? "" : 'loading="lazy" '}decoding="async">`
        : `<svg viewBox="${b.x} ${b.y} ${b.w} ${b.h}" aria-hidden="true" focusable="false">${scene(step.key, p, { craft, complete: complete && i === currentIndex })}</svg>`;
      return `<div class="scene is-${step.state}${own ? " is-own" : ""}" data-stage="${step.key}" style="${place(i)}">${step.state === "current" ? '<i class="halo"></i>' : ""}${picture}</div>`;
    })
    .join("\n");
  const signs = steps
    .map(
      (step, i) =>
        `<li class="sign is-${step.state} tall-${layouts.tall.stages[i].side} wide-${layouts.wide.stages[i].side}" style="${place(i)}"${step.state === "current" ? ' aria-current="step"' : ""}><span class="sign-box">${step.state === "done" ? '<svg class="tick" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.4 6.4l2.4 2.4 4.8-5.2"/></svg>' : ""}<span class="sign-name">${text.escape(step.label)}</span><span class="sign-meta">${step.state === "current" && !step.date ? text.escape(step.stateText) : `<span class="sr-only">${text.escape(step.stateText)}. </span>${text.escape(step.date || "")}`}</span></span></li>`,
    )
    .join("\n");
  const vehicles = onRoad
    ? Object.entries(layouts)
        .map(([name, l]) => {
          const depth = name === "tall" ? l.stages[currentIndex].depth + 5 : 20;
          return truckHtml(name, l, l.stops[currentIndex], depth, p, l.stops[Math.max(0, currentIndex - 1)].share);
        })
        .join("")
    : "";
  return {
    palette: p,
    html: `<div class="world${exception ? " has-exception" : ""}${complete ? " is-complete" : ""}" data-index="${currentIndex}" style="--lift:${num((134 / layouts.wide.w) * 100)};--drop:${num((80 / layouts.wide.w) * 100)};--tall:${layouts.tall.w}/${num(layouts.tall.h)};--wide:${layouts.wide.w}/${num(layouts.wide.h)};--wide-max:${Math.round(layouts.wide.w * 1.06)}px">
${Object.entries(layouts).map(([name, l]) => roadSvg(name, l, p, currentIndex, pavedTo(l))).join("\n")}
${scenes}
${vehicles}
<ol class="signs" aria-label="${text.escape(text.journey)}">
${signs}
</ol>
</div>`,
  };
}

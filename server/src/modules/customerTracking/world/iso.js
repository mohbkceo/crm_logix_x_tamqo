// Isometric drawing kit of the tracking journey. Every environment, vehicle
// and tree is built from these solids, so the whole world shares one
// projection (2:1), one light (upper left) and one palette.
//
// World axes: +x runs down-right, +y runs down-left, +z is up.

export const num = (v) => String(Math.round(v * 10) / 10);
const n = num;
export const P = (x, y, z = 0) => [x - y, (x + y) / 2 - z];
const pts = (points) => points.map(([x, y, z]) => P(x, y, z).map(n).join(",")).join(" ");

// Colors ---------------------------------------------------------------------
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const toHex = (c) => "#" + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("");
export const mix = (a, b, t) => {
  const [x, y] = [rgb(a), rgb(b)];
  return toHex(x.map((v, i) => v + (y[i] - v) * t));
};
export const luminance = (color) => {
  const [r, g, b] = rgb(color).map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const hue = (color) => {
  const [r, g, b] = rgb(color).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d < 0.05) return -1;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
};
// Shadows lean to a cool violet instead of black; light leans to cream.
export const SHADE = "#2b2a55";
const LIGHT = "#fffaf0";
export const shade = (c, t) => mix(c, SHADE, t);
export const tint = (c, t) => mix(c, LIGHT, t);

export function palette({ primary, accent }) {
  // Very pale brand colors still need to read against a light world.
  const brand = luminance(primary) > 0.62 ? shade(primary, 0.3) : primary;
  const h = hue(brand);
  const warm = h >= 15 && h <= 65;
  return {
    brand,
    brandDeep: shade(brand, 0.42),
    brandSoft: mix(brand, "#ffffff", 0.62),
    brandMist: mix(brand, "#ffffff", 0.84),
    accent: accent || (warm ? "#2f9c95" : "#f5b041"),
    slab: mix("#fdf9f2", brand, 0.03),
    floor: mix("#f3e9dc", brand, 0.05),
    wall: mix("#fbf3e7", brand, 0.05),
    wallTint: mix(brand, "#fbf3e7", 0.72),
    white: "#fffdf9",
    wood: "#dba878",
    kraft: "#d9a871",
    metal: "#c7d0dc",
    dark: mix("#313a52", brand, 0.1),
    glass: "#b7dcea",
    leaf: "#6fb287",
    leafDeep: "#4c9272",
    grass: mix("#a9d3a1", "#f3e9dc", 0.22),
    asphalt: mix("#59617b", brand, 0.12),
    warmLight: "#ffd98a",
  };
}

// Solids ---------------------------------------------------------------------
const poly = (points, fill, extra = "") => `<polygon points="${pts(points)}" fill="${fill}"${extra}/>`;
// A box from its back corner (x, y, z) with width along x, depth along y.
export function box(x, y, z, w, d, h, c, { top, left, right } = {}) {
  return (
    poly([[x, y, z + h], [x + w, y, z + h], [x + w, y + d, z + h], [x, y + d, z + h]], top || tint(c, 0.28)) +
    poly([[x, y + d, z + h], [x + w, y + d, z + h], [x + w, y + d, z], [x, y + d, z]], left || c) +
    poly([[x + w, y + d, z + h], [x + w, y, z + h], [x + w, y, z], [x + w, y + d, z]], right || shade(c, 0.2))
  );
}
export const flat = (x, y, z, w, d, c, extra = "") =>
  poly([[x, y, z], [x + w, y, z], [x + w, y + d, z], [x, y + d, z]], c, extra);
// Soft shadow a solid casts on the ground, always towards the lower right.
export const cast = (x, y, w, d, h, o = 0.13) =>
  poly(
    [[x + w, y, 0], [x + w + h * 0.55, y + h * 0.12, 0], [x + w + h * 0.55, y + d + h * 0.12, 0], [x + w * 0.12, y + d + h * 0.12, 0], [x, y + d, 0], [x + w, y + d, 0]],
    SHADE,
    ` opacity="${o}"`,
  );
const round = (cx, cy, z, r) => {
  const [x, y] = P(cx, cy, z);
  return { x, y, rx: r * 1.414, ry: r * 0.707 };
};
export const disc = (cx, cy, z, r, c, extra = "") => {
  const e = round(cx, cy, z, r);
  return `<ellipse cx="${n(e.x)}" cy="${n(e.y)}" rx="${n(e.rx)}" ry="${n(e.ry)}" fill="${c}"${extra}/>`;
};
export function cyl(cx, cy, z, r, h, c, { top } = {}) {
  const a = round(cx, cy, z, r);
  const up = a.y - h;
  const mid = a.x + a.rx * 0.2;
  const my = a.ry * Math.sqrt(1 - 0.04);
  return (
    `<path d="M${n(a.x - a.rx)} ${n(up)}V${n(a.y)}A${n(a.rx)} ${n(a.ry)} 0 0 0 ${n(a.x + a.rx)} ${n(a.y)}V${n(up)}Z" fill="${c}"/>` +
    `<path d="M${n(mid)} ${n(up + my)}V${n(a.y + my)}A${n(a.rx)} ${n(a.ry)} 0 0 0 ${n(a.x + a.rx)} ${n(a.y)}V${n(up)}Z" fill="${shade(c, 0.18)}"/>` +
    disc(cx, cy, z + h, r, top || tint(c, 0.28))
  );
}
// A gable roof over a rectangle; the ridge follows x ("x") or y ("y").
export function gable(x, y, z, w, d, h, c, { wall, over = 3, ridge = "x" } = {}) {
  const [X, Y, W, D] = [x - over, y - over, w + over * 2, d + over * 2];
  if (ridge === "x") {
    const m = y + d / 2;
    return (
      (wall ? poly([[x + w, y, z], [x + w, y + d, z], [x + w, m, z + h]], shade(wall, 0.2)) : "") +
      poly([[X, Y, z], [X + W, Y, z], [X + W, m, z + h + 1], [X, m, z + h + 1]], shade(c, 0.25)) +
      poly([[X, Y + D, z - 1], [X + W, Y + D, z - 1], [X + W, m, z + h + 1], [X, m, z + h + 1]], tint(c, 0.08)) +
      poly([[X, Y + D, z - 1], [X + W, Y + D, z - 1], [X + W, Y + D, z - 3.5], [X, Y + D, z - 3.5]], shade(c, 0.1)) +
      poly([[X + W, Y + D, z - 1], [X + W, m, z + h + 1], [X + W, m, z + h - 2], [X + W, Y + D, z - 3.5]], shade(c, 0.34)) +
      poly([[X + W, Y, z - 1], [X + W, m, z + h + 1], [X + W, m, z + h - 2], [X + W, Y, z - 3.5]], shade(c, 0.34))
    );
  }
  const m = x + w / 2;
  return (
    (wall ? poly([[x, y + d, z], [x + w, y + d, z], [m, y + d, z + h]], wall) : "") +
    poly([[X, Y, z], [X, Y + D, z], [m, Y + D, z + h + 1], [m, Y, z + h + 1]], tint(c, 0.2)) +
    poly([[X + W, Y, z - 1], [X + W, Y + D, z - 1], [m, Y + D, z + h + 1], [m, Y, z + h + 1]], shade(c, 0.16)) +
    poly([[X + W, Y, z - 1], [X + W, Y + D, z - 1], [X + W, Y + D, z - 3.5], [X + W, Y, z - 3.5]], shade(c, 0.34)) +
    poly([[X, Y + D, z - 1], [m, Y + D, z + h + 1], [m, Y + D, z + h - 2], [X, Y + D, z - 3.5]], shade(c, 0.06)) +
    poly([[X + W, Y + D, z - 1], [m, Y + D, z + h + 1], [m, Y + D, z + h - 2], [X + W, Y + D, z - 3.5]], shade(c, 0.06))
  );
}

// Drawing on a surface: ordinary 2D shapes (u right, v down) laid on a wall
// facing left, a wall facing right, or the floor.
const matrix = (m, x, y, z, content, extra) => {
  const [px, py] = P(x, y, z);
  return `<g transform="matrix(${m} ${n(px)} ${n(py)})"${extra}>${content}</g>`;
};
export const onLeft = (x, y, z, content, extra = "") => matrix("1 .5 0 1", x, y, z, content, extra);
export const onRight = (x, y, z, content, extra = "") => matrix("1 -.5 0 1", x, y, z, content, extra);
export const onFloor = (x, y, z, content, extra = "") => matrix("1 .5 -1 .5", x, y, z, content, extra);
export const rect = (x, y, w, h, c, r = 0, extra = "") =>
  `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}"${r ? ` rx="${r}"` : ""} fill="${c}"${extra}/>`;
export const line = (d, c, w = 1.5, extra = "") =>
  `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"${extra}/>`;
export const at = (x, y, z, content, cls = "") => {
  const [px, py] = P(x, y, z);
  return `<g transform="translate(${n(px)} ${n(py)})">${cls ? `<g class="${cls}">${content}</g>` : content}</g>`;
};
export const group = (cls, content) => `<g class="${cls}">${content}</g>`;

// Living things --------------------------------------------------------------
export function pine(x, y, s, c) {
  const tier = (y0, w, h) =>
    `<path d="M0 ${-y0 - h}L${-w} ${-y0}Q${-w / 2} ${n(-y0 + w * 0.34)} 0 ${n(-y0 + w * 0.36)}Z" fill="${tint(c, 0.12)}"/>` +
    `<path d="M0 ${-y0 - h}L${w} ${-y0}Q${w / 2} ${n(-y0 + w * 0.34)} 0 ${n(-y0 + w * 0.36)}Z" fill="${shade(c, 0.22)}"/>`;
  return at(
    x, y, 0,
    `<g transform="scale(${s})"><ellipse cx="7" cy="2" rx="14" ry="5" fill="${SHADE}" opacity=".13"/><rect x="-1.8" y="-9" width="3.6" height="10" fill="#8d664f"/>${tier(6, 12, 18)}${tier(15, 9.5, 15)}${tier(23, 7, 14)}</g>`,
  );
}
export function tree(x, y, s, c) {
  return at(
    x, y, 0,
    `<g transform="scale(${s})"><ellipse cx="7" cy="2" rx="14" ry="5" fill="${SHADE}" opacity=".13"/><path d="M-1.6 1V-14H1.6V1Z" fill="#8d664f"/><g class="sway"><circle cy="-23" r="12.5" fill="${c}"/><path d="M4-34.8A12.5 12.5 0 0 1-5.4-11.7A15 15 0 0 0 4-34.8Z" fill="${shade(c, 0.2)}"/><circle cx="-4.5" cy="-27.5" r="4.6" fill="${tint(c, 0.3)}" opacity=".8"/></g></g>`,
  );
}
export const bush = (x, y, s, c) =>
  at(
    x, y, 0,
    `<g transform="scale(${s})"><ellipse cx="4" cy="1.5" rx="11" ry="4" fill="${SHADE}" opacity=".13"/><circle cx="-5" cy="-4.5" r="5.5" fill="${tint(c, 0.1)}"/><circle cx="4.5" cy="-4" r="5.2" fill="${shade(c, 0.18)}"/><circle cx="0" cy="-7" r="6" fill="${c}"/></g>`,
  );
export const plant = (x, y, z, s, c, pot) =>
  at(
    x, y, z,
    `<g transform="scale(${s})"><path d="M-5-8H5L3.8 1Q0 3-3.8 1Z" fill="${pot}"/><path d="M1-8H5L3.8 1Q2.6 2 1 2.3Z" fill="${shade(pot, 0.2)}"/><path d="M0-8Q-13-14-11-25Q-2-21 0-8Z" fill="${c}"/><path d="M0-8Q12-15 11-27Q1-22 0-8Z" fill="${shade(c, 0.18)}"/><path d="M0-8Q-5-24 1-32Q6-21 0-8Z" fill="${tint(c, 0.16)}"/></g>`,
  );
// A scale figure, as in architectural models: proportions, not caricature.
export function person(x, y, z, { shirt, pants = "#3d4560", skin = "#e0a580", hair = "#3b2f3a", s = 1, flip = false, arm = "" }) {
  const hand =
    arm === "up"
      ? line("M4-22.6L9.4-28.6", shirt, 2.6) + `<circle cx="10" cy="-29.4" r="1.5" fill="${skin}"/>`
      : arm === "out"
        ? line("M3.6-22L10-18.4", shade(shirt, 0.12), 2.6) + `<circle cx="11" cy="-18" r="1.5" fill="${skin}"/>`
        : line("M4.4-22L5.4-14.6", shade(shirt, 0.28), 2.4);
  const body =
    `<ellipse cx="3" cy=".6" rx="7" ry="2.6" fill="${SHADE}" opacity=".16"/>` +
    `<path d="M-3.6-13H-.2V0H-3.4Z" fill="${pants}"/><path d="M.2-13H3.6L3.4 0H.2Z" fill="${shade(pants, 0.25)}"/>` +
    `<path d="M-4.6-12.4Q-5.6-24.4-1.6-25.2H1.8Q5.6-24.4 4.6-12.4Q0-11-4.6-12.4Z" fill="${shirt}"/>` +
    `<path d="M1-25.2H1.8Q5.6-24.4 4.6-12.4Q3-11.8 1.4-11.7Z" fill="${shade(shirt, 0.2)}"/>` +
    hand +
    `<rect x="-1.3" y="-27.6" width="2.6" height="3.4" fill="${shade(skin, 0.15)}"/>` +
    `<circle cy="-30.4" r="4" fill="${skin}"/><path d="M-4.3-30Q-5-35.2 0-35.2Q5-35.2 4.2-29.6Q3.4-32.6 .8-32.8Q-2.8-32.6-4.3-30Z" fill="${hair}"/>`;
  return at(x, y, z, `<g transform="scale(${flip ? -s : s} ${s})">${body}</g>`);
}

// Parcels and the vehicle ----------------------------------------------------
export function parcel(x, y, z, w, d, h, p, { label = true, ribbon = false } = {}) {
  const tape = ribbon ? p.brand : tint(p.kraft, 0.55);
  return (
    box(x, y, z, w, d, h, p.kraft) +
    flat(x + w * 0.4, y, z + h, w * 0.2, d, tape) +
    (ribbon ? flat(x, y + d * 0.4, z + h, w, d * 0.2, tape) : "") +
    onLeft(x, y + d, z + h, rect(w * 0.4, 0, w * 0.2, ribbon ? h : h * 0.34, tape) + (label ? rect(w * 0.66, h * 0.46, w * 0.24, h * 0.34, p.white, 0.6) : "")) +
    (ribbon ? onRight(x + w, y + d, z + h, rect(d * 0.4, 0, d * 0.2, h, shade(tape, 0.2))) : "")
  );
}

// The delivery truck, built for the direction it faces so the light never
// flips. `dir`: SE, SW (seen from the front), NE, NW (from behind).
export function truck(dir, p) {
  const alongX = dir === "SE" || dir === "NW";
  const forward = dir === "SE" || dir === "SW";
  // a: along the driving axis (rear to front), b: across, la/lb: sizes.
  const B = (a, b, z, la, lb, h, c, o) => {
    const start = forward ? a : -a - la;
    return alongX ? box(start, b, z, la, lb, h, c, o) : box(b, start, z, lb, la, h, c, o);
  };
  // Side panel facing the viewer, its u axis centred on the vehicle. `su`
  // places a piece that starts at `a` and is `w` long.
  const side = (edge, z, content) => (alongX ? onLeft(0, edge, z, content) : onRight(edge, 0, z, content));
  const reversed = alongX !== forward;
  const su = (a, w) => (reversed ? -a - w : a);
  // The front or rear panel at position a.
  const end = (a, half, z, content) => {
    const s = forward ? a : -a;
    return alongX ? onRight(s, half, z, content) : onLeft(-half, s, z, content);
  };
  const cargo =
    B(-31, -10, 7, 40, 20, 29, p.white, { top: "#ffffff" }) +
    side(10, 36, rect(su(-31, 40), 19.5, 40, 4.5, p.brand) + rect(su(-24, 12), 4.5, 12, 11, p.brand, 2.6) + line(`M${n(su(-24, 12) + 3.2)} 10.2l2.2 2.2 3.8-4.6`, p.white, 1.6) + rect(su(-9, 13), 6.6, 13, 2.2, shade(p.white, 0.2), 1) + rect(su(-9, 9), 11, 9, 2.2, shade(p.white, 0.14), 1)) +
    (forward
      ? ""
      : end(-31, 10, 36, rect(2.2, 3, 7.2, 23, shade(p.white, 0.06), 0.8) + rect(10.6, 3, 7.2, 23, shade(p.white, 0.06), 0.8) + rect(1.2, 27, 3.4, 2, "#e2574c") + rect(15.4, 27, 3.4, 2, "#e2574c")));
  const cab =
    B(10, -9, 7, 15, 18, 12, p.brand) +
    B(10, -9, 19, 11.5, 18, 9, p.brand, { top: tint(p.brand, 0.22) }) +
    side(9, 28, rect(su(12, 7.6), 1.8, 7.6, 6.6, p.glass, 1)) +
    (forward
      ? end(21.5, 9, 28, rect(1.8, 1.6, 14.4, 7, p.glass, 1)) +
        end(25, 9, 19, rect(1.4, 3.4, 3.4, 2.8, p.warmLight, 1) + rect(13.2, 3.4, 3.4, 2.8, p.warmLight, 1) + rect(6, 4, 6, 2, p.brandDeep, 1))
      : "");
  const wheel = (a) =>
    `<g transform="translate(${n(su(a, 0))} 0)"><circle r="5.4" fill="#2c3145"/><circle r="2.3" fill="${p.metal}"/><path class="spin" d="M-2 0H2M0-2V2" stroke="#2c3145" stroke-width=".8"/></g>`;
  const ground = alongX ? flat(forward ? -31 : -25, -8, 0, 62, 24, SHADE, ' opacity=".18"') : flat(-8, forward ? -31 : -25, 0, 26, 58, SHADE, ' opacity=".18"');
  return `${ground}<g class="rumble">${B(-31, -9, 4, 56, 18, 4, p.dark)}${forward ? cargo + cab : cab + cargo}</g>${side(9.5, 5, wheel(-20) + wheel(16))}`;
}

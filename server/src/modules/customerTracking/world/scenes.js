import {
  at, box, bush, cast, cyl, disc, flat, gable, group, line, mix, onFloor, onLeft, onRight, P, parcel, person, pine, plant, rect, shade, SHADE, tint, tree, truck,
} from "./iso.js";

// The environments of the journey. Each one stands on the same diamond slab
// (128 × 128 units) and is drawn from back to front. Classes prefixed "a-"
// are animated by the page only while their stage is the current one.

const text = (x, y, w, c) => rect(x, y, w, 2, c, 1);
const check = (x, y, s, c, w = 2) => line(`M${x} ${y}l${s * 0.36} ${s * 0.38} ${s * 0.66}-${s * 0.82}`, c, w);

const slab = (p, floor) =>
  flat(-58, -58, -16, 134, 134, SHADE, ' opacity=".1"') +
  box(-64, -64, -9, 128, 128, 9, p.slab, { left: shade(p.slab, 0.1), right: shade(p.slab, 0.22), top: p.slab }) +
  flat(-60, -60, 0, 120, 120, floor);
// Two walls of an open room, like a doll's house.
const walls = (h, c, c2 = c) => box(-60, -60, 0, 4, 120, h, c2) + box(-56, -60, 0, 116, 4, h, c);
const windowRight = (y, z, w, h, p) =>
  onRight(
    -56, y, z,
    rect(0, 0, w, h, p.white, 1) +
      rect(2, 2, w - 4, h - 4, mix(p.glass, "#ffffff", 0.3)) +
      `<path d="M2 ${h - 2}L${w * 0.55} 2H${w * 0.8}L${w * 0.28} ${h - 2}Z" fill="#fff" opacity=".45"/>` +
      rect(w / 2 - 0.8, 2, 1.6, h - 4, p.white),
  );

// Everyday stages ------------------------------------------------------------

function received(p) {
  const slip = `<g transform="matrix(1 .5 -1 .5 0 0)">${rect(-6, -5, 13, 10, p.white, 0.8)}${text(-4, -3, 7, p.brand)}${text(-4, 0, 9, p.brandSoft)}</g>`;
  return (
    slab(p, p.floor) +
    disc(8, 24, 0, 34, p.brandMist) + disc(8, 24, 0, 29, tint(p.brandMist, 0.4)) +
    walls(62, p.wall, p.wallTint) +
    windowRight(36, 50, 46, 34, p) +
    // Wall display where the order arrives.
    onLeft(
      -34, -56, 55,
      rect(0, 0, 62, 36, p.dark, 2.5) + rect(2.4, 2.4, 57.2, 31.2, mix(p.dark, p.brand, 0.35), 1.4) + text(7, 8, 18, p.brandSoft) + text(7, 13, 12, mix(p.dark, p.brandSoft, 0.5)) +
        group("a-ping", rect(30, 7, 25, 22, p.white, 2.4) + rect(33, 10, 7, 7, p.brand, 1.6) + text(42, 10.4, 10, p.brandSoft) + text(42, 14.4, 7, p.brandMist) + rect(33, 20.4, 19, 5, p.accent, 1.6)),
    ) +
    plant(-46, 46, 0, 1.15, p.leaf, p.white) +
    cast(-14, -4, 58, 18, 22) +
    person(12, -22, 4, { shirt: p.accent, hair: "#4a3440" }) +
    // Reception desk.
    box(-14, -4, 0, 58, 18, 21, p.white) +
    onLeft(-14, 14, 21, rect(0, 4, 58, 17, p.brand) + rect(7, 9, 7, 7, p.white, 1.6) + check(8.6, 12.6, 4, p.brand, 1.3) + text(18, 10, 22, p.brandSoft) + text(18, 14, 14, mix(p.brand, "#ffffff", 0.35))) +
    onRight(44, 14, 21, rect(0, 4, 18, 17, shade(p.brand, 0.24))) +
    box(-17, -7, 21, 64, 24, 3, p.wood) +
    // Screen, and the tray where the order slip lands.
    box(20, -2, 24, 3, 14, 2, p.dark) + box(20.6, 3, 26, 1.6, 4, 5, p.dark) + box(19, -5, 30, 2.4, 20, 14, p.dark) +
    flat(-9, 0, 24.4, 19, 13, p.brandMist) +
    at(0, 6.5, 25, group("a-drop", slip)) +
    // Waiting bench.
    cast(14, 42, 36, 12, 8) + box(16, 44, 0, 3, 8, 5, p.wood) + box(44, 44, 0, 3, 8, 5, p.wood) + box(14, 42, 5, 36, 12, 4, p.brandSoft)
  );
}

function confirmed(p) {
  const row = (y, w, i) =>
    rect(9, y, 8, 8, p.brandMist, 2) + group(`a-tick a-d${i}`, check(10.8, y + 4.2, 5, p.brand, 1.8)) + text(21, y + 1.4, w, shade(p.white, 0.22)) + text(21, y + 5, w * 0.6, shade(p.white, 0.12));
  return (
    slab(p, p.floor) +
    disc(0, 0, 0, 54, mix(p.floor, p.brand, 0.1)) + disc(0, 0, 0, 48, p.floor) +
    pine(-50, -18, 0.95, p.leafDeep) + pine(-38, -44, 1.15, p.leaf) +
    // The order sheet, as tall as a building.
    cast(-32, -38, 66, 7, 60) +
    box(-32, -38, 0, 66, 7, 78, p.wood) +
    onLeft(
      -29, -31, 75,
      rect(0, 0, 60, 72, p.white, 1.5) + rect(0, 0, 60, 15, p.brand) + text(8, 5, 24, p.white) + text(8, 9, 14, p.brandSoft) + row(20, 28, 1) + row(32, 32, 2) + row(44, 24, 3) + line("M34 63q4-8 7-2t7-3 5 1", p.brandDeep, 1.5),
    ) +
    box(-12, -40, 78, 26, 10, 5, p.metal) + box(-6, -39, 83, 14, 8, 4, p.metal) +
    // A stamp pressing the approval seal.
    cast(-6, 12, 48, 40, 16) +
    box(-4, 14, 0, 44, 36, 13, p.white) + box(-6, 12, 13, 48, 40, 3, p.wood) +
    flat(2, 18, 16.2, 32, 28, p.white) +
    onFloor(18, 32, 16.4, `<circle r="9.6" fill="none" stroke="${p.brand}" stroke-width="1.8"/><circle r="7" fill="${p.brand}"/>` + check(-4, 0, 8, p.white, 2)) +
    group("a-stamp", cyl(18, 32, 40, 9.4, 7, p.brandDeep) + cyl(18, 32, 47, 3.2, 12, p.wood) + cyl(18, 32, 58, 5.4, 6, p.accent)) +
    person(52, 22, 0, { shirt: p.brand, flip: true, arm: "out", hair: "#5a3b2c" }) +
    bush(-48, 44, 1, p.leaf) + bush(-36, 52, 0.8, p.leafDeep)
  );
}

function payment(p) {
  const keys = [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => rect(7 + c * 9.6, 34 + r * 8, 7, 5, r === 2 && c === 2 ? p.accent : mix(p.dark, "#ffffff", 0.3), 1.4))).join("");
  return (
    slab(p, p.floor) +
    disc(0, 0, 0, 52, mix(p.floor, p.brand, 0.1)) +
    tree(-44, -30, 1.1, p.leaf) + tree(34, -48, 0.95, p.leafDeep) +
    cast(-20, -24, 40, 34, 60) + box(-20, -24, 0, 40, 34, 72, p.dark) +
    onLeft(
      -20, 10, 72,
      rect(5, 6, 30, 22, mix(p.glass, "#ffffff", 0.4), 2) + group("a-tick", `<circle cx="20" cy="17" r="8" fill="${p.brand}"/>` + check(15.6, 17, 8, p.white, 2)) + keys + rect(4, 62, 32, 2.6, shade(p.dark, 0.5), 1),
    ) +
    group("a-drop", box(-14, 12, 18, 28, 2.4, 18, p.accent) + onLeft(-14, 14.4, 36, rect(3, 4, 6, 5, p.white, 1) + text(3, 12, 14, tint(p.accent, 0.6)))) +
    [0, 1, 2].map((i) => cyl(40, 24, i * 4, 9, 3.4, p.accent)).join("") + cyl(26, 44, 0, 9, 3.4, p.accent) +
    person(-30, 40, 0, { shirt: p.brand })
  );
}

// What the brand makes, lying on a bed or belt around (x, y).
function product(craft, p, x, y, z, i = 0) {
  const c = i % 2 ? p.accent : p.brand;
  if (craft === "textile") return box(x - 8, y - 7, z, 16, 14, 4, c) + onFloor(x, y, z + 4.2, line("M-4-7Q0-3 4-7", p.white, 1.4));
  if (craft === "print") return box(x - 9, y - 7, z, 18, 14, 1.6, p.white) + onFloor(x, y, z + 1.8, rect(-7, -5, 14, 6, c, 0.8) + text(-7, 2.6, 9, p.brandSoft));
  if (craft === "nfc")
    return box(x - 7.5, y - 7.5, z, 15, 15, 2.6, i % 2 ? p.dark : p.brand) + onFloor(x, y, z + 2.8, '<circle cx="-3" r="1.3" fill="#fff"/>' + line("M-.6-2.8a4 4 0 0 1 0 5.6M2-4.6a6.6 6.6 0 0 1 0 9.2", "#ffffff", 1.3));
  return box(x - 7, y - 7, z, 14, 14, 9, c);
}

function preparing(p, { craft }) {
  const planks = tint(p.wood, 0.5);
  const art =
    craft === "textile"
      ? `<path d="M-16-14L-6-20Q0-14 6-20L16-14L12-4L8-6V16H-8V-6L-12-4Z" fill="${p.brand}"/>` + check(-4.6, 2, 9, p.white, 2.2)
      : rect(-15, -17, 30, 34, p.brand, 4) +
        (craft === "nfc" ? '<circle cx="-6" cy="-4" r="2" fill="#fff"/>' + line("M-2-9a6.6 6.6 0 0 1 0 10M3-12a11 11 0 0 1 0 16", "#ffffff", 2.2) : `<circle cy="-5" r="6" fill="${p.white}"/>`) +
        text(-9, 9, 18, p.brandSoft);
  return (
    slab(p, planks) +
    [0, 1, 2, 3, 4].map((i) => flat(-60, -38 + i * 22, 0.1, 120, 0.9, shade(planks, 0.07))).join("") +
    walls(64, p.wall, p.wallTint) +
    windowRight(44, 52, 40, 34, p) +
    // Moodboard.
    onLeft(
      -40, -56, 58,
      rect(0, 0, 88, 40, tint(p.wood, 0.25), 1.6) + rect(5, 5, 17, 22, p.white, 0.8) + rect(7, 7, 13, 11, p.brandSoft) + rect(26, 4, 22, 14, p.accent, 0.8) + rect(26, 21, 10, 14, p.brand, 0.8) + rect(38, 21, 10, 14, p.brandDeep, 0.8) + rect(53, 6, 14, 18, p.white, 0.8) + `<circle cx="60" cy="14" r="4.4" fill="${p.leaf}"/>` +
        [p.brandDeep, p.brand, p.brandSoft, p.accent].map((c, i) => rect(71, 6 + i * 7, 11, 5.4, c, 0.8)).join(""),
    ) +
    // Desk with a screen.
    cast(-14, -38, 62, 24, 22) +
    box(-12, -36, 0, 3, 20, 20, p.wood) + box(43, -36, 0, 3, 20, 20, p.wood) + box(-16, -40, 20, 66, 27, 3, p.white) +
    box(10, -35, 23, 14, 6, 1.6, p.metal) + box(15, -33, 24, 4, 2, 6, p.metal) + box(-5, -34, 29, 44, 3, 27, p.dark) +
    onLeft(
      -3, -31, 54,
      rect(0, 0, 40, 23, p.white) + rect(0, 0, 6, 23, p.brandMist) + [3, 8, 13].map((y) => rect(1.8, y, 2.4, 2.4, p.brandSoft, 0.6)).join("") +
        line("M12 17C14 5 22 5 25 11S33 18 35 6", p.brand, 1.7, ' class="a-draw" pathLength="100"') + line("M12 17L14 6M35 6L33 17", p.brandSoft, 0.7) +
        [[12, 17], [35, 6], [25, 11]].map(([x, y]) => rect(x - 1.3, y - 1.3, 2.6, 2.6, p.accent)).join(""),
    ) +
    plant(43, -22, 23, 0.6, p.leaf, p.accent) +
    // The artboard in front, with a pencil at work.
    cast(-46, 4, 60, 48, 6, 0.1) + box(-46, 4, 0, 60, 48, 3, p.white) +
    onFloor(-16, 28, 3.2, line("M-26-20H26M-26 20H26M-20-23V23M20-23V23", p.brandMist, 0.8) + art) +
    at(
      6, 24, 4,
      group(
        "a-pencil",
        `<g transform="rotate(28)"><path d="M0 0L-3-8H3Z" fill="${planks}"/><path d="M0 0L-1.1-3H1.1Z" fill="${p.dark}"/><rect x="-3" y="-44" width="6" height="36" fill="${p.accent}"/><rect x="1" y="-44" width="2" height="36" fill="${shade(p.accent, 0.2)}"/><rect x="-3" y="-48" width="6" height="4.4" fill="${p.metal}"/><rect x="-3" y="-53" width="6" height="5.4" rx="1.6" fill="#e88c86"/></g>`,
      ),
    ) +
    person(44, 22, 0, { shirt: p.brand, hair: "#2e2a3a", flip: true, arm: "out" })
  );
}

function production(p, { craft }) {
  const steel = (c) => mix(c, "#cfd6df", 0.35);
  // One product more than fits, so the belt can loop without a gap.
  const belt = [0, 1, 2, 3, 4].map((i) => product(craft, p, -80 + i * 34, 41, 15.4, i)).join("");
  const corner = (x, y, z) => P(x, y, z).join(" ");
  return (
    slab(p, mix("#dfe2e6", p.floor, 0.35)) +
    onFloor(-60, 21, 0.2, Array.from({ length: 10 }, (_, i) => `<path d="M${i * 12} 0h6l-4 4h-6Z" fill="${p.accent}"/>`).join("")) +
    walls(66, steel(p.wall), steel(p.wallTint)) +
    windowRight(28, 56, 22, 24, p) + windowRight(54, 56, 22, 24, p) +
    onLeft(-50, -56, 60, rect(0, 0, 34, 22, p.brandDeep, 1.5) + [5, 8, 6, 11, 9].map((h, i) => rect(4 + i * 5.6, 17 - h, 3.4, h, i === 3 ? p.accent : p.brandSoft)).join("")) +
    // Tool cabinet.
    box(38, -55, 0, 20, 12, 40, p.brandDeep) + onLeft(38, -43, 40, [0, 1, 2].map((i) => rect(2, 3 + i * 11.6, 16, 9.6, mix(p.brandDeep, "#ffffff", 0.16), 0.8) + rect(7, 6.4 + i * 11.6, 6, 1.6, p.metal, 0.8)).join("")) +
    // The machine: bed, workpieces and a travelling gantry.
    cast(-42, -40, 78, 46, 26) +
    box(-42, -40, 0, 78, 46, 20, p.white) +
    onLeft(-42, 6, 20, rect(0, 13, 78, 7, p.dark) + rect(6, 3.6, 14, 6, p.brand, 1) + [p.accent, p.leaf, p.metal].map((c, i) => `<circle cx="${60 + i * 5}" cy="6.6" r="1.7" fill="${c}"/>`).join("")) +
    onRight(36, 6, 20, rect(0, 13, 46, 7, shade(p.dark, 0.3)) + rect(8, 3, 30, 7, shade(p.white, 0.3), 1)) +
    flat(-37, -35, 20.2, 68, 36, p.dark) + flat(-34, -32, 20.4, 62, 30, mix(p.dark, "#ffffff", 0.14)) +
    product(craft, p, -18, -17, 20.4, 0) + product(craft, p, 12, -17, 20.4, 1) +
    group(
      "a-gantry",
      box(-24, -42, 20, 7, 4, 24, p.metal) + box(-25, -42, 42, 9, 50, 8, p.brand) + box(-24, 3, 20, 7, 4, 22, p.metal) +
        group("a-head", box(-27, -24, 32, 12, 13, 13, p.dark) + at(-21, -17, 32, `<path class="a-beam" d="M-2 0H2L4.6 10H-4.6Z" fill="${p.warmLight}" opacity=".9"/>`)),
    ) +
    box(26, -38, 20, 4, 4, 16, p.metal) + cyl(28, -36, 36, 2.8, 4, "#7cc48f") + cyl(28, -36, 40, 2.8, 4, p.warmLight) + cyl(28, -36, 44, 2.8, 4, "#e2776c") +
    person(50, 12, 0, { shirt: p.accent, pants: p.brandDeep, skin: "#c98a63", flip: true, arm: "out" }) +
    // Conveyor.
    cast(-60, 31, 120, 20, 12, 0.1) +
    box(-54, 34, 0, 5, 14, 10, p.metal) + box(46, 34, 0, 5, 14, 10, p.metal) +
    box(-60, 31, 10, 120, 20, 5, p.metal) + flat(-60, 33, 15.2, 120, 16, p.dark) +
    `<clipPath id="trk-belt"><path d="M${corner(-60, 51, 15)}L${corner(60, 51, 15)}L${corner(60, 31, 15)}L${corner(60, 31, 26)}L${corner(-60, 31, 26)}L${corner(-60, 51, 26)}Z"/></clipPath><g clip-path="url(#trk-belt)">${group("a-belt", belt)}</g>`
  );
}

function ready(p) {
  const arrow = (x) => `<path d="M${x} 0h5l-3 5h-5Z" fill="${p.accent}"/>`;
  return (
    slab(p, mix("#e3e4e6", p.floor, 0.4)) +
    // Dock building.
    box(-60, -60, 0, 120, 26, 60, p.wall) + box(-62, -62, 60, 124, 30, 5, p.brand) +
    onLeft(
      -60, -34, 56,
      rect(8, 14, 40, 42, p.dark, 1) + rect(10, 16, 36, 40, mix(p.dark, p.warmLight, 0.3)) + [0, 1, 2, 3].map((i) => rect(10, 16 + i * 4.4, 36, 3.4, p.metal)).join("") +
        rect(66, 3, 44, 9, p.brand, 1.5) + check(70, 7.6, 5, p.white, 1.5) + text(79, 6.6, 24, p.white) + rect(66, 18, 40, 38, p.dark, 1) + [0, 1, 2, 3, 4, 5, 6, 7].map((i) => rect(68, 20 + i * 4.6, 36, 3.6, p.metal)).join(""),
    ) +
    // Pallet of sealed parcels.
    cast(-52, -16, 46, 38, 36) +
    box(-52, -16, 0, 46, 38, 4, p.wood) +
    parcel(-50, -14, 4, 20, 16, 17, p) + parcel(-28, -14, 4, 20, 16, 14, p) + parcel(-50, 4, 4, 20, 16, 15, p) + parcel(-28, 4, 4, 20, 16, 17, p) +
    parcel(-47, -10, 21, 18, 15, 13, p) +
    group("a-hop", parcel(-26, 4, 21, 17, 15, 12, p, { ribbon: true })) +
    person(-40, 42, 0, { shirt: p.brand, pants: p.brandDeep, arm: "up" }) +
    // Waiting truck, its back to the dock.
    onFloor(14, 8, 0.2, line("M-4-30V48M34-30V48", p.white, 2.2, ' stroke-dasharray="5 5"')) +
    at(29, 14, 0, group("idle", truck("SW", p))) +
    onFloor(-20, 54, 0.2, arrow(0) + arrow(9) + arrow(18))
  );
}

function shipped(p) {
  const peak = (x, y, w, h, c) => {
    const [cx, cy] = P(x, y);
    const top = `${cx - w * 0.1} ${cy - h}`;
    const snow = h * 0.3;
    return (
      `<path d="M${cx - w} ${cy}L${top}L${cx + w * 0.12} ${cy + w * 0.24}Z" fill="${tint(c, 0.14)}"/>` +
      `<path d="M${cx + w} ${cy}L${top}L${cx + w * 0.12} ${cy + w * 0.24}Z" fill="${shade(c, 0.22)}"/>` +
      `<path d="M${top}L${cx - w * 0.37} ${cy - h + snow}L${cx - w * 0.16} ${cy - h + snow * 0.8}L${cx - w * 0.034} ${cy - h + snow}Z" fill="#fff"/>` +
      `<path d="M${top}L${cx - w * 0.034} ${cy - h + snow}L${cx + w * 0.08} ${cy - h + snow * 0.75}L${cx + w * 0.23} ${cy - h + snow}Z" fill="${shade("#ffffff", 0.14)}"/>`
    );
  };
  const rock = mix("#a3a6bd", p.brand, 0.14);
  const blade = (a) => `<path transform="rotate(${a})" d="M-1.4-2Q-3.4-14 0-31Q2.4-14 1.2-2Z" fill="${p.white}" stroke="${shade(p.white, 0.14)}" stroke-width=".5"/>`;
  return (
    slab(p, p.grass) +
    disc(18, 14, 0.1, 40, tint(p.grass, 0.25)) +
    peak(-26, -42, 50, 88, rock) + peak(8, -46, 44, 64, mix(rock, p.leafDeep, 0.2)) + peak(-44, -4, 36, 54, mix(rock, p.leafDeep, 0.12)) +
    pine(-18, -14, 1.05, p.leafDeep) + pine(-38, 18, 1.2, p.leaf) + pine(26, -30, 1, p.leaf) + pine(40, -40, 0.85, p.leafDeep) + pine(-50, 36, 0.9, p.leafDeep) +
    // Wind turbine.
    at(
      46, -14, 0,
      `<ellipse cx="6" cy="1.5" rx="12" ry="4" fill="${SHADE}" opacity=".12"/><path d="M-2.2 0L-1-64H1.2L2.4 0Z" fill="${p.white}"/><path d="M.4 0L.3-64H1.2L2.4 0Z" fill="${shade(p.white, 0.2)}"/><g transform="translate(0 -65)"><g class="a-turbine">${blade(0)}${blade(120)}${blade(240)}</g><circle r="2.6" fill="${p.brand}"/></g>`,
    ) +
    // Road sign.
    cast(-18, 40, 42, 2, 26, 0.1) +
    box(-16, 40, 0, 2.4, 2.4, 40, p.metal) + box(20, 40, 0, 2.4, 2.4, 40, p.metal) + box(-20, 41, 24, 46, 2.6, 22, p.brand) +
    onLeft(-20, 43.6, 46, rect(1.6, 1.6, 42.8, 18.8, "none", 1.6, ` stroke="${p.white}"`) + text(7, 6.4, 18, p.white) + text(7, 11.8, 12, p.brandSoft) + line("M31 11H39M35.6 7.4L39.2 11L35.6 14.6", p.white, 2)) +
    bush(44, 30, 0.9, p.leafDeep) + bush(36, 42, 0.7, p.leaf) +
    group("a-cloud", `<path d="M-84-74q2-11 13-9 5-11 17-6 12-3 12 9 9 3 5 10h-44q-9-1-3-4Z" fill="#fff"/>`)
  );
}

function house(p, x, y, w, d, h, { wall, roof, ridge = "x" }) {
  return (
    cast(x, y, w, d, h * 0.9) +
    box(x, y, 0, w, d, h, wall) +
    onLeft(
      x, y + d, h,
      rect(w * 0.12, h * 0.24, w * 0.28, h * 0.32, p.white, 0.8) + rect(w * 0.12 + 1.4, h * 0.24 + 1.4, w * 0.28 - 2.8, h * 0.32 - 2.8, p.glass) + rect(w * 0.56, h * 0.4, w * 0.26, h * 0.6, shade(roof, 0.12), 1) + `<circle cx="${w * 0.77}" cy="${h * 0.72}" r=".9" fill="${p.warmLight}"/>`,
    ) +
    onRight(x + w, y + d, h, rect(d * 0.3, h * 0.24, d * 0.38, h * 0.34, shade(p.white, 0.06), 0.8) + rect(d * 0.3 + 1.4, h * 0.24 + 1.4, d * 0.38 - 2.8, h * 0.34 - 2.8, shade(p.glass, 0.12))) +
    gable(x, y, h, w, d, h * 0.62, roof, { wall, ridge })
  );
}
const lamp = (p, x, y) =>
  at(
    x, y, 0,
    `<path d="M-.9 0V-40H.9V0Z" fill="${p.dark}"/><path d="M0-40q0-5 7-4.6" fill="none" stroke="${p.dark}" stroke-width="1.6"/><ellipse class="a-glow" cx="8" cy="-39" rx="10" ry="8" fill="${p.warmLight}" opacity=".35"/><path d="M4.4-44.6H11.6L10-41H6Z" fill="${p.warmLight}"/>`,
  );

function outForDelivery(p) {
  return (
    slab(p, p.grass) +
    // Lanes between the houses.
    flat(-60, 4, 0.1, 120, 16, p.slab) + flat(4, -60, 0.1, 15, 120, p.slab) +
    tree(-52, -50, 1.2, p.leafDeep) + tree(48, -54, 1.05, p.leaf) +
    house(p, -44, -46, 40, 34, 34, { wall: p.white, roof: p.brand, ridge: "y" }) +
    box(-16, -40, 40, 6, 6, 20, "#cf8873") +
    at(-13, -37, 62, '<g class="a-smoke"><circle cx="1" cy="-6" r="3.4" fill="#fff" opacity=".85"/><circle cx="4" cy="-14" r="4.6" fill="#fff" opacity=".6"/></g>') +
    house(p, 26, -42, 32, 32, 28, { wall: tint(p.accent, 0.6), roof: shade(p.accent, 0.16) }) +
    tree(-34, 0, 0.95, p.leaf) + bush(-50, 0, 0.9, p.leafDeep) +
    person(12, 2, 0, { shirt: p.accent, s: 0.82 }) +
    house(p, 27, 28, 29, 25, 24, { wall: p.wall, roof: "#d97f6c", ridge: "y" }) +
    house(p, -48, 29, 34, 26, 26, { wall: mix(p.white, p.brand, 0.1), roof: mix(p.brandDeep, "#8a94b5", 0.4) }) +
    lamp(p, 0, 24) + tree(-4, 50, 0.85, p.leafDeep) + bush(18, 55, 0.8, p.leaf)
  );
}

function delivered(p, { complete }) {
  const petals = [[-58, -60], [-34, -94], [2, -108], [36, -88], [64, -58], [-74, -24], [80, -20]];
  return (
    slab(p, p.grass) +
    tree(-50, -44, 1.45, p.leafDeep) + pine(42, -52, 1.3, p.leaf) +
    // The customer's home.
    cast(-34, -44, 66, 50, 46) +
    box(-34, -44, 0, 66, 50, 42, p.white) +
    onLeft(
      -34, 6, 42,
      rect(6, 9, 17, 17, shade(p.white, 0.1), 1) + rect(7.6, 10.6, 13.8, 13.8, p.warmLight, 0.6, ' class="a-window"') + rect(13.8, 10.6, 1.4, 13.8, p.white) + rect(5, 26, 19, 3, p.wood, 0.8) +
        rect(33, 8, 20, 34, shade(p.white, 0.14), 1.2) + rect(35, 10, 16, 32, p.brand, 1) + rect(37.4, 13, 11.2, 8, p.warmLight, 0.8) + `<circle cx="48" cy="28" r="1.2" fill="${p.warmLight}"/>`,
    ) +
    onRight(32, 6, 42, [8, 28].map((x) => rect(x, 10, 14, 16, shade(p.white, 0.06), 1) + rect(x + 1.6, 11.6, 10.8, 12.8, p.warmLight, 0.6, ' class="a-window"')).join("")) +
    gable(-34, -44, 42, 66, 50, 30, p.brand, { wall: p.white, over: 5 }) +
    box(14, -10, 52, 8, 8, 20, "#cf8873") +
    // Path, porch and doorstep.
    flat(2, 20, 0.1, 18, 42, p.slab) + [0, 1, 2].map((i) => flat(3, 26 + i * 12, 0.3, 16, 8, shade(p.slab, 0.07))).join("") +
    cast(-6, 6, 34, 15, 6, 0.1) + box(-6, 6, 0, 34, 15, 5, p.wood) + flat(1, 11, 5.2, 20, 8, p.accent) +
    at(0, 0, 0, group("a-arrive", parcel(5, 8, 5.2, 13, 11, 11, p, { ribbon: true, label: false }))) +
    person(-14, 22, 0, { shirt: p.accent, skin: "#d79a74", hair: "#2f2633", arm: complete ? "up" : "" }) +
    // Garden.
    box(-60, 54, 0, 54, 2, 9, p.white) + [0, 1, 2, 3, 4, 5].map((i) => box(-60 + i * 10, 55, 0, 3, 2, 13, p.white)).join("") +
    bush(-46, 26, 1.1, p.leaf) + bush(-36, 38, 0.8, p.leafDeep) + bush(46, 14, 1, p.leaf) + bush(40, 32, 0.8, p.leafDeep) +
    box(34, 50, 0, 2.4, 2.4, 16, p.wood) + box(30, 47, 16, 12, 8, 8, p.brand) +
    (complete
      ? at(-24, -20, 92, `<g class="a-seal"><circle r="17" fill="${p.white}"/><circle r="14" fill="${p.brand}"/>${check(-7.4, 0.4, 14.6, p.white, 3.2)}</g>`) +
        group("a-petals", petals.map(([x, y], i) => `<path style="--i:${i}" d="M${x} ${y}q4-5 8 0-4 5-8 0Z" fill="${i % 2 ? p.accent : p.brandSoft}"/>`).join(""))
      : "")
  );
}

// Work that is not a parcel ---------------------------------------------------

function active(p) {
  return (
    slab(p, p.floor) +
    disc(0, 0, 0, 56, p.brandMist) + disc(0, 0, 0, 44, tint(p.brandMist, 0.4)) +
    at(0, -6, 44, [1, 2].map((i) => `<circle class="a-ring a-d${i}" r="56" fill="none" stroke="${p.brandSoft}" stroke-width="1.6"/>`).join("")) +
    plant(-44, 30, 0, 1.1, p.leaf, p.white) + plant(44, -34, 0, 1.1, p.leafDeep, p.white) +
    cyl(0, 0, 0, 34, 8, p.white) + cyl(0, 0, 8, 28, 5, p.brandSoft) +
    box(-19, -6, 13, 38, 7, 80, p.dark) +
    onLeft(
      -17, 1, 91,
      rect(0, 0, 34, 76, p.white, 3) + rect(0, 0, 34, 27, p.brand, 3) + `<circle cx="17" cy="14" r="7.6" fill="${p.white}"/>` + check(12.6, 14, 8, p.brand, 2.2) + text(6, 34, 22, p.brandSoft) + text(6, 39, 15, p.brandMist) +
        rect(6, 48, 22, 11, p.leaf, 5.5) + '<circle class="a-toggle" cx="22.5" cy="53.5" r="4.2" fill="#fff"/>' + text(6, 66, 22, p.brandMist),
    ) +
    person(-30, 44, 0, { shirt: p.brand, arm: "up" })
  );
}

function completed(p) {
  return (
    slab(p, p.floor) +
    disc(0, 0, 0, 54, p.brandMist) +
    tree(-46, -34, 1.2, p.leafDeep) + tree(38, -46, 1, p.leaf) +
    cyl(0, 0, 0, 40, 6, p.white) + cyl(0, 0, 6, 32, 6, p.brandSoft) + cyl(0, 0, 12, 24, 6, p.white) +
    at(0, 0, 52, `<g class="a-seal"><circle cx="5" r="32" fill="${p.brandDeep}"/><circle r="32" fill="${p.brand}"/><circle r="26" fill="none" stroke="${p.brandSoft}" stroke-width="1.6"/>${check(-14, 1, 27, p.white, 6)}</g>`) +
    person(-34, 40, 0, { shirt: p.accent, arm: "up" }) + person(40, 32, 0, { shirt: p.brand, flip: true, arm: "up", skin: "#c98a63" }) + bush(6, 52, 0.9, p.leaf)
  );
}

function review(p) {
  return (
    slab(p, p.floor) +
    walls(60, p.wall, p.wallTint) + windowRight(34, 50, 44, 32, p) +
    onLeft(-34, -56, 54, rect(0, 0, 70, 40, p.dark, 2) + rect(2.4, 2.4, 65.2, 35.2, p.white, 1) + rect(8, 8, 24, 24, p.brand, 3) + text(38, 11, 22, p.brandSoft) + text(38, 16, 16, p.brandMist) + rect(38, 24, 20, 8, p.leaf, 4) + check(45.6, 28, 5, p.white, 1.5)) +
    disc(2, 14, 0, 34, p.brandMist) +
    person(-30, -6, 0, { shirt: p.brand, arm: "out" }) +
    cyl(4, 16, 0, 4, 16, p.metal) + cyl(4, 16, 16, 19, 3, p.wood) + flat(-4, 8, 19.4, 15, 11, p.white) +
    person(38, 10, 0, { shirt: p.accent, flip: true, arm: "out", hair: "#5a3b2c" }) +
    at(-30, -6, 46, group("a-ping", `<path d="M-13-16H13Q17-16 17-12V-3Q17 1 13 1H3L-3 7V1H-13Q-17 1-17-3V-12Q-17-16-13-16Z" fill="${p.brand}"/>${text(-10, -11, 20, p.white)}${text(-10, -6, 12, p.brandSoft)}`)) +
    plant(-46, 46, 0, 1.1, p.leaf, p.white)
  );
}

// Other endings ----------------------------------------------------------------

function returned(p) {
  return (
    slab(p, mix("#e3e4e6", p.floor, 0.4)) +
    tree(46, -50, 1.1, p.leaf) +
    cast(-52, -52, 84, 42, 44) +
    box(-52, -52, 0, 84, 42, 46, p.wall) + box(-54, -54, 46, 88, 46, 5, p.brandDeep) +
    onLeft(-52, -10, 46, rect(8, 10, 34, 36, p.dark, 1) + [0, 1, 2, 3, 4].map((i) => rect(10, 12 + i * 4.4, 30, 3.4, p.metal)).join("") + `<circle cx="62" cy="22" r="11" fill="${p.brand}"/>` + line("M57 24.6a5.6 5.6 0 1 0 1-6M57.4 14.6V19H61.8", p.white, 2)) +
    box(-40, 6, 0, 44, 34, 4, p.wood) + parcel(-37, 9, 4, 19, 15, 15, p) + parcel(-16, 10, 4, 17, 14, 12, p) + parcel(-32, 25, 4, 18, 12, 12, p) +
    person(26, 18, 0, { shirt: p.brand, flip: true }) + bush(46, 40, 1, p.leafDeep)
  );
}

function cancelled(p) {
  const red = "#d9675c";
  const stripes = Array.from({ length: 6 }, (_, i) => `<path d="M${6 + i * 14} 0h7l-5 9h-7Z" fill="${red}"/>`).join("");
  const cone = ([x, y]) =>
    box(x - 5, y - 5, 0, 10, 10, 1.6, red) + at(x, y, 1, '<path d="M-4.6 0L-1-15H1L4.6 0Q0 2.6-4.6 0Z" fill="#e8867c"/><path d="M-3.4-5L-2.4-9.4H2.4L3.4-5Q0-3.4-3.4-5Z" fill="#fff"/>');
  return (
    slab(p, mix(p.floor, "#d9d9de", 0.4)) +
    pine(-46, -40, 1.2, p.leafDeep) + pine(-28, -52, 0.9, p.leaf) + pine(48, -40, 1, p.leafDeep) +
    cast(-42, 4, 86, 4, 24, 0.12) +
    box(-38, 2, 0, 6, 8, 30, p.metal) + box(34, 2, 0, 6, 8, 30, p.metal) +
    box(-44, 10, 18, 90, 3, 9, p.white) + onLeft(-44, 13, 27, stripes) +
    cyl(-35, 6, 30, 3.4, 5, p.warmLight) + cyl(37, 6, 30, 3.4, 5, p.warmLight) +
    [[-28, 40], [12, 44], [42, 34]].map(cone).join("") +
    bush(-50, 30, 1, p.leaf)
  );
}

const SCENES = {
  RECEIVED: received,
  CONFIRMED: confirmed,
  PAYMENT: payment,
  PREPARING: preparing,
  PRODUCTION: production,
  REVIEW: review,
  READY: ready,
  SHIPPED: shipped,
  OUT_FOR_DELIVERY: outForDelivery,
  DELIVERED: delivered,
  ACTIVE: active,
  COMPLETED: completed,
  RETURN: returned,
  CANCELLED: cancelled,
};
// Space around the slab needed by the tallest environment.
export const SCENE_BOX = Object.freeze({ x: -142, y: -138, w: 284, h: 220 });
export const scene = (key, p, options = {}) => (SCENES[key] || received)(p, { craft: "generic", complete: false, ...options });

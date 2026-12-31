import { readFileSync } from "node:fs";
import { regions } from "../services/landing/regions.js";

// Algeria's 69 wilayas and 1,541 communes (law 26-06 of 4 April 2026 and
// presidential decree 26-206), names in French and Arabic. `parent` is the
// wilaya a new one (59 to 69) was separated from. Source: djazairdev/wilayas,
// transcribed from the Journal officiel, data CC0 1.0.
export const ALGERIA = JSON.parse(readFileSync(new URL("./algeria.json", import.meta.url), "utf8"));
const byCode = new Map(ALGERIA.map((w) => [w.code, w]));
export const parentWilaya = (code) => byCode.get(code)?.parent;

// Default delivery rates: ABEX's published supplier rates from Alger, read on
// 2026-12-31 at app.abex.clawdyatms.app/delivery-pricing. [home, stop desk],
// 0 = not offered. ABEX lists no rate for 33, 37, 50 and 56, and a 1 DA
// placeholder for the stop desk of 54 and 57. An agency connected to ABEX
// uses the live rates instead (see services/delivery/deliveryDefaults.js).
const RATES = {
  "01": [1200, 900], "02": [850, 450], "03": [950, 550], "04": [850, 450], "05": [900, 450], "06": [800, 450],
  "07": [950, 550], "08": [1000, 650], "09": [600, 400], 10: [800, 450], 11: [1500, 1050], 12: [900, 500],
  13: [900, 500], 14: [850, 450], 15: [750, 450], 16: [400, 300], 17: [950, 500], 18: [900, 450],
  19: [800, 450], 20: [900, 450], 21: [900, 450], 22: [900, 450], 23: [850, 450], 24: [900, 450],
  25: [800, 450], 26: [800, 450], 27: [900, 450], 28: [850, 500], 29: [900, 450], 30: [950, 600],
  31: [800, 450], 32: [1000, 600], 33: [0, 0], 34: [800, 450], 35: [700, 450], 36: [850, 450],
  37: [0, 0], 38: [900, 500], 39: [950, 600], 40: [900, 450], 41: [900, 450], 42: [700, 450],
  43: [900, 450], 44: [900, 450], 45: [950, 600], 46: [900, 450], 47: [950, 550], 48: [900, 450],
  49: [1100, 900], 50: [0, 0], 51: [950, 550], 52: [950, 900], 53: [1500, 1100], 54: [1500, 0],
  55: [950, 600], 56: [0, 0], 57: [950, 0], 58: [950, 800],
};

// Starting list of an organization. ABEX still delivers to the new wilayas as
// part of the one they were separated from, at its rate.
export const defaultWilayas = () =>
  ALGERIA.map(({ code, name, parent }) => {
    const [home, desk] = RATES[parent || code];
    return { agencyId: code, name, homeShippingPrice: home, deskShippingPrice: desk, active: home > 0 || desk > 0 };
  });

// An organization created before the 2026 law lists 58 wilayas: there, the
// communes of a new wilaya still belong to its parent.
const isCurrent = (codes) => codes.some((code) => Number(code) > 58);

export function referenceCommunes(code, codes) {
  const rows = byCode.get(code)?.communes || [];
  const moved = isCurrent(codes) ? [] : ALGERIA.filter((w) => w.parent === code).flatMap((w) => w.communes);
  return [...rows, ...moved]
    .map(([name, nameArabic]) => ({ name, nameArabic }))
    .sort((a, b) => a.name.localeCompare(b.name, "fr"));
}

// [code, Arabic name, [[id, Arabic name]]] for landing pages. Organizations
// with 58 wilayas keep the list (and commune ids) they already use.
let current;
export const regionsFor = (codes) =>
  isCurrent(codes)
    ? (current ??= ALGERIA.map((w) => [w.code, w.nameArabic, w.communes.map(([name, nameArabic]) => [name, nameArabic])]))
    : regions();

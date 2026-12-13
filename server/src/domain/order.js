import { z } from "zod";
import { assert } from "../errors.js";
import {
  PAYMENT_METHODS,
  DELIVERY_TYPES,
  TRANSITIONS,
} from "../constants.js";
export const round = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
export function normalizePhone(raw, country = "DZ") {
  if (country !== "DZ") return normalizeInternationalPhone(raw);
  let n = String(raw || "").replace(/[\s().-]/g, "");
  if (n.startsWith("00213")) n = n.slice(2);
  if (n.startsWith("+")) n = n.slice(1);
  if (/^0[5-7]\d{8}$/.test(n)) n = "213" + n.slice(1);
  assert(
    /^213[5-7]\d{8}$/.test(n),
    "Enter a valid Algerian mobile number (05, 06 or 07; 10 digits).",
  );
  return "+" + n;
}
// Organizations outside Algeria: international format, 8 to 15 digits.
export function normalizeInternationalPhone(raw) {
  let n = String(raw || "").replace(/[\s().-]/g, "");
  if (n.startsWith("00")) n = n.slice(2);
  if (n.startsWith("+")) n = n.slice(1);
  assert(/^[1-9]\d{7,14}$/.test(n), "Enter a valid phone number in international format.");
  return "+" + n;
}
const id = z.string().regex(/^[a-f\d]{24}$/i, "Invalid record ID");
// Brand code (LOGIX / TAMQO in the legacy workspace); validated against the
// organization's brands when the order is materialized.
export const brandCodeInput = z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9_]{1,29}$/, "Unknown business");
const amount = z
  .number()
  .finite()
  .min(0)
  .max(1e10)
  .refine(
    (v) => Math.abs(v * 100 - Math.round(v * 100)) < 0.0001,
    "Use at most two decimal places",
  );
export const orderInput = z.object({
  customer: z.object({
    name: z.string().trim().min(2).max(150),
    phoneA: z.string().min(1).max(30),
    phoneB: z.string().max(30).optional().default(""),
  }),
  // Required whenever an item ships (always in the legacy workspace).
  location: z
    .object({
      wilayaId: id,
      commune: z.string().trim().min(1).max(150),
      address: z.string().trim().min(3).max(500),
    })
    .optional(),
  note: z.string().max(2000).optional().default(""),
  sourceId: id.optional(),
  items: z
    .array(
      z.object({
        business: brandCodeInput,
        catalogItemId: id,
        unitPrice: amount.optional(),
        quantity: z.number().int().min(1).max(10000),
        isRenewal: z.boolean().optional().default(false),
        specifications: z.string().trim().max(1000).optional(),
      }),
    )
    .min(1)
    .max(50),
  delivery: z
    .object({
    agencyId: id.optional(),
    type: z.enum(DELIVERY_TYPES),
    exchange: z.boolean().default(false),
    pickupHubId: z
      .string()
      .regex(
        /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i,
        "Invalid pickup office",
      )
      .transform((value) => value.toLowerCase())
      .nullish(),
    pickupHubName: z.string().trim().max(200).nullish(),
  })
    .optional(),
  deliveryCharged: amount.optional(),
  payment: z.object({
    method: z.enum(PAYMENT_METHODS),
    amountPaidOnline: amount.optional().default(0),
  }),
  revision: z.number().int().min(0).optional(),
});
// Revenue per brand, in item order. Delivery is never part of it.
export function revenueAllocations(items) {
  const byBrand = new Map();
  for (const item of items) byBrand.set(item.business, round((byBrand.get(item.business) || 0) + item.subtotal));
  return [...byBrand].map(([brandCode, amount]) => ({ brandCode, amount }));
}
// `legacy`: classify with the historical Logix × Tamqo business types and
// keep their exact revenue formulas.
export function calculateFinancials(items, deliveryCharged, payment, { legacy = true } = {}) {
  const allocations = revenueAllocations(items);
  const brandCodes = allocations.map((a) => a.brandCode);
  const tamqoRevenue = round(
    items
      .filter((x) => x.business === "TAMQO")
      .reduce((s, x) => s + x.subtotal, 0),
  );
  const logixRevenue = round(
    items
      .filter((x) => x.business === "LOGIX")
      .reduce((s, x) => s + x.subtotal, 0),
  );
  const productRevenue = legacy
      ? round(tamqoRevenue + logixRevenue)
      : round(allocations.reduce((s, a) => s + a.amount, 0)),
    totalOrderValue = round(productRevenue + deliveryCharged);
  assert(
    Number.isSafeInteger(Math.round(totalOrderValue * 100)) &&
      totalOrderValue <= 1e10,
    "Order total exceeds the supported monetary limit.",
  );
  const paid = payment.amountPaidOnline;
  assert(paid <= totalOrderValue, "Online payment cannot exceed order total.");
  assert(
    payment.method !== "COD" || paid === 0,
    "COD orders cannot contain an online payment.",
  );
  assert(
    payment.method !== "ONLINE" || paid === totalOrderValue,
    "ONLINE requires the entire order to be prepaid. Use MIXED for unpaid delivery.",
  );
  assert(
    payment.method !== "MIXED" || (paid > 0 && paid < totalOrderValue),
    "MIXED requires a partial payment.",
  );
  const businesses = new Set(items.map((x) => x.business));
  return {
    tamqoRevenue,
    logixRevenue,
    brandCodes,
    revenueAllocations: allocations,
    productRevenue,
    deliveryCharged,
    totalOrderValue,
    businessType: !legacy
      ? brandCodes.length > 1
        ? "MULTI_BRAND"
        : "SINGLE_BRAND"
      : businesses.size === 2
        ? "PARTNERSHIP"
        : businesses.has("TAMQO")
          ? "TAMQO_ONLY"
          : "LOGIX_ONLY",
    payment: {
      ...payment,
      amountToCollect: round(totalOrderValue - paid),
      amountCollected: 0,
    },
  };
}
export function canTransition(from, to, businessType) {
  return (
    TRANSITIONS[from]?.includes(to) ||
    (businessType === "TAMQO_ONLY" &&
      ["CONFIRMED", "PREPARING"].includes(from) &&
      to === "DELIVERED")
  );
}
export function canProviderTransition(from, to) {
  if (["DELIVERED", "RETURNED", "CANCELLED"].includes(from)) return false;
  if (to === "CANCELLED") return true;
  // Polling can miss intermediate provider states. Record only the observed transition,
  // never invent timestamps for the stages that were not observed.
  const providerTransitions = {
    ...TRANSITIONS,
    RETURNING: ["RETURNED", "OUT_FOR_DELIVERY", "SHIPPED", "FAILED_DELIVERY", "DELIVERED"],
  };
  const seen = new Set([from]),
    queue = [from];
  while (queue.length) {
    for (const next of providerTransitions[queue.shift()] || []) {
      if (next === to) return true;
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return false;
}

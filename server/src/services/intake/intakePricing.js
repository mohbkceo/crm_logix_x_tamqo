import { currentIsLegacy } from "../../core/tenancy/context.js";
import { Wilaya } from "../../models/index.js";
import { DeliveryAgency, DeliveryRate } from "../../models/delivery.js";
import { AppError } from "../../errors.js";
import { round } from "../../domain/order.js";
import { resolveCatalogItem } from "../catalogService.js";

// The one calculation of a landing-page order: used by quotes, validation,
// tests and order creation, so a quote can never differ from the order.

// Delivery agency whose rates apply to a brand's landing-page orders.
export async function deliveryAgencyFor(business) {
  return currentIsLegacy()
    ? DeliveryAgency.findOne({ code: "ABEX" }).lean()
    : DeliveryAgency.findOne({ active: true, businesses: business }).sort({ createdAt: 1 }).lean();
}
// Delivery methods a wilaya does not offer. A fee of 0 next to a paid method
// means the agency has no such service there (see seed.js), not free delivery.
// Both at 0 stays available: a brand that delivers for free everywhere.
export const unavailableMethods = ({ homePrice, deskPrice }) =>
  homePrice > 0 && deskPrice === 0 ? ["desk"] : deskPrice > 0 && homePrice === 0 ? ["home"] : [];
// Whether an item needs a delivery address and a courier.
export function itemShips(business, catalog, mapping) {
  if (currentIsLegacy()) return business === "LOGIX";
  if (catalog?.productType === "SUBSCRIPTION" && mapping?.subscriptionShipping != null)
    return mapping.subscriptionShipping;
  return Boolean(catalog?.fulfillment?.requiresShipping);
}

export const priceMoved = (quote) =>
  Object.assign(new AppError("The price changed. Reload the offer.", 409, "INTAKE_PRICE"), { quote });
export const sameMoney = (a, b) => Math.round(a * 100) === Math.round(b * 100);

// State of one delivery method in one wilaya, with the page's own rules
// (`shipping`: configuration of an external page). A page rule can lower,
// replace or waive a fee but never opens a method the agency does not offer.
export function deliveryState({ shipping, rate, wilayaCode, method, subtotal = null }) {
  const off = (reason) => ({ state: "UNAVAILABLE", fee: null, agencyFee: null, reason });
  if (shipping?.[method] === false) return off("METHOD_DISABLED");
  if (shipping?.wilayas?.length && !shipping.wilayas.includes(wilayaCode)) return off("WILAYA_EXCLUDED");
  if (rate && unavailableMethods(rate).includes(method)) return off("NOT_OFFERED_BY_AGENCY");
  const agencyFee = rate ? (method === "desk" ? rate.deskPrice : rate.homePrice) : null;
  const own = (code) => shipping?.overrides?.find((o) => o.wilayaCode === code)?.[method];
  const fee = own(wilayaCode) ?? own("*") ?? agencyFee;
  if (fee === null || fee === undefined)
    return shipping?.unknownFee === "BLOCK" ? off("FEE_UNKNOWN") : { state: "UNKNOWN", fee: null, agencyFee: null };
  const free = shipping?.free;
  if (free?.mode === "ALWAYS" || (free?.mode === "MIN_SUBTOTAL" && subtotal !== null && subtotal >= (free.minimum || 0)))
    return { state: "FREE", fee: 0, agencyFee, reason: free.mode };
  return fee === 0 ? { state: "FREE", fee: 0, agencyFee } : { state: "AVAILABLE", fee, agencyFee };
}

export const activeVariant = (catalog, variantId) =>
  (catalog?.variants || []).find((v) => String(v._id) === String(variantId) && v.active !== false);

// ERP price of a mapped product: page price, then variant, then catalog.
export function mappedPrice(mapping, catalog) {
  const variant = mapping.variantId ? activeVariant(catalog, mapping.variantId) : null;
  const reference = variant?.price ?? catalog.price;
  return { variant, reference, price: mapping.unitPrice ?? reference };
}

const MESSAGES = {
  item: "This product is not available on this page.",
  quantity: "This quantity is not allowed.",
  price_required: "Send unitPrice for each item.",
  wilaya: "Choose a wilaya served by this page.",
  commune: "Enter the commune.",
  delivery: "This delivery method is not available in the selected wilaya.",
};

// Calculates a request. `external`: configuration of an external page
// (absent: the historical rules). `honored`: prices of a quote signed by the
// ERP. Problems are collected with the field codes of the intake contract.
export async function priceRequest({ page, external, business }, body, { lead = false, honored = null } = {}) {
  const problems = [];
  const problem = (field, code, message = MESSAGES[code], extra) => problems.push({ field, code, message, ...extra });
  const lines = [];
  const stale = [];
  for (const [index, line] of body.items.entries()) {
    const mapping = page.products.find((p) => p.key === line.key);
    const catalog =
      mapping && mapping.active !== false
        ? await resolveCatalogItem(business, String(mapping.catalogItemId), {}).catch(() => null)
        : null;
    if (!catalog || (mapping.variantId && !activeVariant(catalog, mapping.variantId))) {
      problem("product", "item", undefined, { key: line.key, path: `items.${index}.key` });
      continue;
    }
    const min = mapping.minQuantity || 1;
    const max = mapping.maxQuantity || 100;
    if (line.quantity < min || line.quantity > max)
      problem(external ? "quantity" : "product", external ? "quantity" : "item", `Quantity of ${line.key} must be between ${min} and ${max}.`, { key: line.key, path: `items.${index}.quantity`, min, max });
    const { variant, reference, price } = mappedPrice(mapping, catalog);
    let unitPrice = price;
    const kept = honored?.items?.find((i) => i.key === line.key);
    if (kept) unitPrice = kept.unitPrice;
    else if (external?.pricingOwner === "EXTERNAL") {
      if (line.unitPrice === undefined) problem("price", "price_required", undefined, { key: line.key, path: `items.${index}.unitPrice` });
      unitPrice = line.unitPrice ?? price;
    } else if (external && line.unitPrice === undefined) {
      if (external.pricingOwner === "SYNCED") problem("price", "price_required", undefined, { key: line.key, path: `items.${index}.unitPrice` });
    } else if (external && !sameMoney(line.unitPrice, price)) stale.push({ key: line.key, sent: line.unitPrice, current: price });
    lines.push({
      mapping, catalog, variant, quantity: line.quantity, unitPrice, referencePrice: reference, erpPrice: price,
      subtotal: round(unitPrice * line.quantity), ships: itemShips(business, catalog, external ? mapping : undefined),
    });
  }
  const itemsTotal = round(lines.reduce((sum, i) => sum + i.subtotal, 0));
  const listTotal = round(lines.reduce((sum, i) => sum + Math.max(i.referencePrice, i.unitPrice) * i.quantity, 0));

  // A page without ERP shipping, or a lead without an address, creates an
  // order without a delivery: the team arranges it with the customer.
  const physical = lines.some((i) => i.ships);
  const ships = physical && external?.shipping?.enabled !== false && !(lead && !body.shipping);
  const needsLocation = ships || (currentIsLegacy() && !external);
  const usesLocation = needsLocation || (currentIsLegacy() && !physical && Boolean(body.shipping));
  let wilaya = null, agency = null, delivery = null;
  if (usesLocation) {
    if (!body.shipping) {
      problem("wilaya", "wilaya", undefined, { path: "shipping.wilayaCode" });
      problem("commune", "commune", undefined, { path: "shipping.commune" });
    } else {
      wilaya = await Wilaya.findOne({ agencyId: body.shipping.wilayaCode.padStart(2, "0"), active: true }).lean();
      if (!wilaya) problem("wilaya", "wilaya", undefined, { path: "shipping.wilayaCode" });
    }
  }
  if (ships && wilaya) {
    agency = await deliveryAgencyFor(business);
    const rate = agency && (await DeliveryRate.findOne({ agencyId: agency._id, wilayaId: wilaya._id, active: true }).lean());
    delivery = deliveryState({ shipping: external?.shipping, rate, wilayaCode: wilaya.agencyId, method: body.shipping.method, subtotal: itemsTotal });
    if (delivery.state === "UNAVAILABLE") problem("method", "delivery", undefined, { path: "shipping.method", reason: delivery.reason });
    else if (honored && honored.shipping !== undefined)
      delivery = { ...delivery, fee: honored.shipping, state: honored.shipping === null ? "UNKNOWN" : honored.shipping === 0 ? "FREE" : "AVAILABLE" };
    else if (external?.pricingOwner === "EXTERNAL" && body.shipping.fee !== undefined)
      delivery = { ...delivery, fee: body.shipping.fee, state: body.shipping.fee === 0 ? "FREE" : "AVAILABLE", source: "WEBSITE" };
  }
  const shippingKnown = !ships || (delivery?.fee !== null && delivery?.fee !== undefined);
  const shippingFee = ships && shippingKnown ? delivery.fee : 0;
  return {
    problems, stale, lines, itemsTotal, listTotal, discount: round(listTotal - itemsTotal),
    physical, ships, needsLocation, wilaya, agency, delivery, shippingKnown, shippingFee,
    total: round(itemsTotal + shippingFee),
  };
}

// Compares the amounts the website displayed with the calculated ones. A
// difference is an actionable conflict: the current figures are returned.
export function checkExpected(plan, expected = {}) {
  const quote = { items: plan.itemsTotal, shipping: plan.shippingKnown ? plan.shippingFee : null, total: plan.total };
  const differs = (sent, now) => sent !== undefined && (sent === null ? now !== null : now === null || !sameMoney(sent, now));
  if (plan.stale.length || differs(expected?.items, quote.items) || differs(expected?.shipping, quote.shipping) || differs(expected?.total, quote.total))
    throw priceMoved({ ...quote, ...(plan.stale.length ? { prices: plan.stale } : {}) });
}

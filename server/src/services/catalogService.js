import { LogixProduct, TamqoPlan } from "../models/index.js";
import { CatalogItem } from "../modules/catalog/model.js";
import { assert } from "../errors.js";
import { currentIsLegacy } from "../core/tenancy/context.js";
import { LEGACY_BRAND_CODES } from "../core/tenancy/legacy.js";

// Legacy catalog adapter: inside the legacy workspace the LOGIX and TAMQO
// brands keep resolving to their historical collections (same identifiers,
// prices and administration screens). Every other brand uses the universal
// catalog.
export const isLegacyCatalog = (business) => currentIsLegacy() && LEGACY_BRAND_CODES.includes(business);

export const catalogModelFor = (business) =>
  isLegacyCatalog(business) ? (business === "TAMQO" ? TamqoPlan : LogixProduct) : CatalogItem;

// Brand-scoped catalog filter for the model returned by catalogModelFor.
export const catalogFilter = (business) => (isLegacyCatalog(business) ? {} : { brandCode: business });

export async function resolveCatalogItem(
  business,
  catalogItemId,
  {
    session,
    allowInactive = false,
    message = "Select an active product or plan.",
  } = {},
) {
  const query = catalogModelFor(business).findOne({ _id: catalogItemId, ...catalogFilter(business) });
  if (session) query.session(session);
  const item = await query;
  assert(item && (item.active || allowInactive), message);
  return item;
}

// Commercial snapshot of a catalog item stored on an order item. Legacy items
// keep exactly their historical shape.
export function itemSnapshot(business, catalog) {
  if (isLegacyCatalog(business))
    return { type: business === "TAMQO" ? "PLAN" : "PRODUCT", durationDays: catalog.durationDays, legacy: true };
  return {
    type: catalog.productType === "SUBSCRIPTION" ? "PLAN" : "PRODUCT",
    durationDays: catalog.subscription?.durationDays,
    productType: catalog.productType,
    sku: catalog.sku || undefined,
    unitCost: catalog.costPrice ?? undefined,
    requiresShipping: Boolean(catalog.fulfillment?.requiresShipping),
    requiresProduction: Boolean(catalog.fulfillment?.requiresProduction),
  };
}

// Uniform catalog view (universal items plus, in the legacy workspace, the
// adapted Logix products and Tamqo plans).
export async function listCatalog({ includeInactive = false } = {}) {
  const active = includeInactive ? {} : { active: true };
  const items = await CatalogItem.find(active).sort({ brandCode: 1, sortOrder: 1, name: 1 }).lean();
  if (!currentIsLegacy()) return items.map((i) => ({ ...i, legacy: false }));
  const [products, plans] = await Promise.all([
    LogixProduct.find(active).sort({ sortOrder: 1, name: 1 }).lean(),
    TamqoPlan.find(active).sort({ sortOrder: 1, name: 1 }).lean(),
  ]);
  const adapt = (brandCode, productType, extra) => (row) => ({
    _id: row._id,
    brandCode,
    name: row.name,
    productType,
    price: row.price,
    currency: "DZD",
    active: row.active,
    sortOrder: row.sortOrder,
    fulfillment: extra.fulfillment,
    ...(row.durationDays ? { subscription: { durationDays: row.durationDays, renewable: true } } : {}),
    legacy: true,
  });
  return [
    ...products.map(adapt("LOGIX", "CUSTOMIZED", { fulfillment: { requiresShipping: true, requiresProduction: true } })),
    ...plans.map(adapt("TAMQO", "SUBSCRIPTION", { fulfillment: { requiresShipping: false, requiresProduction: false } })),
    ...items.map((i) => ({ ...i, legacy: false })),
  ];
}

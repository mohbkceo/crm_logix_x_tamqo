import { withOrganization } from "../../../core/tenancy/context.js";
import { Brand, Organization } from "../../../core/tenancy/models.js";
import { Wilaya } from "../../../models/index.js";
import { DeliveryRate } from "../../../models/delivery.js";
import { workspaceBrand } from "../../../models/meta.js";
import { config } from "../../../config.js";
import { AppError } from "../../../errors.js";
import { resolveCatalogItem } from "../../../services/catalogService.js";
import { activeVariant, deliveryAgencyFor, deliveryState, itemShips, mappedPrice } from "../../../services/intake/intakePricing.js";
import { API_PATH } from "../../../services/intake/intakeContract.js";
import { trackingProfile } from "../../../services/intake/intakeService.js";
import { regionsFor } from "../../../data/algeria.js";
import { moduleEnabled } from "../../../../../shared/modules.js";
import { eventsOwnedBy, TRACKING_EVENTS } from "../../../../../shared/externalLanding.js";

// Public address of the ERP API, from the deployment's own configuration.
// Never derived from a request header, which a caller could choose.
export function apiOrigin() {
  const raw = process.env.INTAKE_PUBLIC_ORIGIN || config.clientUrl;
  try {
    return new URL(String(raw).trim()).origin;
  } catch {
    return "http://127.0.0.1:4000";
  }
}
export const apiBaseUrl = () => apiOrigin() + API_PATH;
export const environmentName = () => (config.production && apiOrigin().startsWith("https://") ? "production" : "development");

// Rules applied when a page connected before external pages existed uses the
// newer endpoints: everything the organization offers, ERP prices.
const DEFAULTS = {
  objective: "PHYSICAL", checkoutOwner: "ERP", pricingOwner: "ERP", currency: "DZD",
  shipping: { enabled: true, home: true, desk: true, wilayas: [], overrides: [], free: { mode: "NONE" }, unknownFee: "CONFIRM" },
  fields: { shop: "OPTIONAL", email: "HIDDEN", address: "HIDDEN", notes: "OPTIONAL", custom: [] },
  tracking: { choice: "SKIPPED", ownership: "ERP", consentRequired: true, events: [] },
};

// Everything the endpoints, the documentation and the prompt need to know
// about one page. Runs inside the page's organization.
export function loadContext(found) {
  return withOrganization(found.workspace.organizationId, async () => {
    const { workspace, page, landing, trackingWorkspace } = found;
    const settings = found.external || { ...DEFAULTS, ...(landing?.external || {}), shipping: landing?.external?.shipping || DEFAULTS.shipping, fields: DEFAULTS.fields };
    const brandCode = workspaceBrand(workspace);
    const organizationId = workspace.organizationId || landing?.organizationId;
    const [organization, brand, products] = await Promise.all([
      Organization.findById(organizationId).lean(),
      Brand.findOne({ code: brandCode }).lean(),
      loadProducts(brandCode, page, settings),
    ]);
    const physical = products.some((p) => p.available && p.requiresShipping) && settings.shipping.enabled !== false;
    const agency = physical ? await deliveryAgencyFor(brandCode) : null;
    const profile = settings.tracking.choice === "CONNECTED" || !found.external ? trackingProfile(workspace, page, trackingWorkspace) : null;
    const ctx = {
      found: { ...found, country: organization?.country || "DZ" },
      organization, brand: brand || { code: brandCode, name: brandCode }, brandCode, landing, page, settings,
      products, agency, profile, currency: settings.currency || organization?.currency || "DZD",
      adopted: Boolean(landing) && !found.external,
    };
    ctx.capabilities = capabilitiesOf(ctx, physical);
    return ctx;
  });
}

async function loadProducts(brandCode, page, settings) {
  return Promise.all(
    (page.products || []).map(async (mapping) => {
      const item = await resolveCatalogItem(brandCode, String(mapping.catalogItemId), { allowInactive: true }).catch(() => null);
      const variantMissing = Boolean(item && mapping.variantId && !activeVariant(item, mapping.variantId));
      const available = Boolean(item?.active) && mapping.active !== false && !variantMissing;
      const { variant, reference, price } = item ? mappedPrice(mapping, item) : { reference: null, price: mapping.unitPrice ?? null };
      return {
        key: mapping.key,
        name: mapping.label || item?.name || mapping.key,
        description: mapping.description || item?.description || "",
        images: mapping.images?.length ? mapping.images : (item?.images || []).map((i) => i.url).filter(Boolean),
        variant: variant?.name || null,
        price,
        compareAtPrice: reference !== null && price !== null && reference > price ? reference : null,
        currency: item?.currency || settings.currency || "DZD",
        minQuantity: mapping.minQuantity || 1,
        maxQuantity: mapping.maxQuantity || 100,
        requiresShipping: Boolean(item) && itemShips(brandCode, item) && settings.shipping?.enabled !== false,
        ships: Boolean(item) && itemShips(brandCode, item),
        type: item?.productType || (item?.durationDays ? "SUBSCRIPTION" : "PHYSICAL"),
        durationDays: item?.subscription?.durationDays || item?.durationDays || null,
        available,
        unavailableReason: available ? null : !item ? "MISSING" : !item.active ? "INACTIVE_IN_CATALOG" : variantMissing ? "VARIANT_UNAVAILABLE" : "DISABLED",
        catalogItemId: String(mapping.catalogItemId),
      };
    }),
  );
}

// What the page may use. Derived from the configuration, never stored.
function capabilitiesOf(ctx, shipping) {
  const { settings, products, agency, adopted } = ctx;
  const owner = settings.checkoutOwner;
  const leadsOnly = settings.objective === "LEAD";
  const erpOrders = adopted || (owner !== "EXTERNAL" && !leadsOnly);
  return {
    orders: erpOrders,
    leads: !adopted && ["LEAD", "SERVICE", "MIXED"].includes(settings.objective),
    sync: !adopted && owner !== "ERP" && !leadsOnly,
    shipping,
    // Pickup offices exist only where the courier API can list them.
    desks: Boolean(shipping && settings.shipping.desk !== false && agency?.active && agency.apiProvider === "ABEX" && agency.credentialsConfigured),
    tracking: Boolean(ctx.profile),
    subscriptions: !adopted && products.some((p) => p.type === "SUBSCRIPTION" && p.available),
    statistics: true,
  };
}

export function assertUsable(ctx) {
  if (!ctx.landing) throw new AppError("This page is not registered in Marketing → Landing pages.", 403, "NOT_AVAILABLE");
  if (ctx.landing.status === "ARCHIVED") throw new AppError("This integration is archived.", 403, "INTAKE_ARCHIVED");
  if (ctx.organization?.status !== "ACTIVE" || !moduleEnabled(ctx.organization, "marketing"))
    throw new AppError("Landing pages are not enabled for this organization.", 403, "MODULE_DISABLED");
}

// Wilayas of the page with the state of each method. `subtotal` applies the
// free delivery rule of a cart.
export async function deliveryTable(ctx, { subtotal = null } = {}) {
  const { settings, agency } = ctx;
  const [wilayas, rates] = await Promise.all([
    Wilaya.find({ active: true }).sort({ agencyId: 1 }).lean(),
    agency ? DeliveryRate.find({ agencyId: agency._id, active: true }).lean() : [],
  ]);
  const byWilaya = new Map(rates.map((r) => [String(r.wilayaId), r]));
  const names = new Map(regionsFor(wilayas.map((w) => w.agencyId)).map(([code, name]) => [code, name]));
  const publicState = ({ state, fee }) => ({ state, fee });
  return wilayas
    .map((w) => {
      const of = (method) => publicState(deliveryState({ shipping: settings.shipping, rate: byWilaya.get(String(w._id)), wilayaCode: w.agencyId, method, subtotal }));
      return { code: w.agencyId, name: w.name, nameArabic: names.get(w.agencyId) || null, home: of("home"), desk: of("desk"), wilayaId: w._id };
    })
    .filter((w) => w.home.state !== "UNAVAILABLE" || w.desk.state !== "UNAVAILABLE");
}

export const freeShippingRule = (settings) => {
  const free = settings.shipping?.free;
  return free?.mode === "ALWAYS" ? { mode: "ALWAYS" } : free?.mode === "MIN_SUBTOTAL" ? { mode: "MIN_SUBTOTAL", minimum: free.minimum || 0 } : null;
};

// Who sends what to Meta, in the words the website needs.
export function trackingView(ctx) {
  const { settings, profile, page } = ctx;
  const tracking = settings.tracking;
  if (!profile) return { enabled: false };
  const mine = eventsOwnedBy(tracking, "ERP");
  const browser = mine.filter((n) => ["BROWSER", "BOTH"].includes(TRACKING_EVENTS[n].channel));
  const pixel = page.enabled && profile.browserEnabled && /^\d+$/.test(profile.pixelId || "") && browser.length ? profile.pixelId : null;
  const server = profile.serverEnabled && profile.hasCapiToken
    ? mine.filter((n) => TRACKING_EVENTS[n].channel !== "BROWSER" && (!TRACKING_EVENTS[n].subscriptionOnly || ctx.capabilities.subscriptions))
    : [];
  return {
    enabled: Boolean(pixel || server.length),
    ownership: tracking.ownership,
    consentRequired: tracking.consentRequired !== false,
    pixelId: pixel,
    // Fired by the website with the ERP's Pixel.
    browserEvents: pixel ? browser : [],
    // Sent by the ERP through the Conversions API. The website must not send them.
    serverEvents: server,
    // Sent by the website's own tracking. The ERP never sends them.
    websiteEvents: eventsOwnedBy(tracking, "EXTERNAL"),
  };
}

export const publicProduct = (p) => ({
  key: p.key, name: p.name, description: p.description, images: p.images, variant: p.variant,
  price: p.price, compareAtPrice: p.compareAtPrice, currency: p.currency,
  minQuantity: p.minQuantity, maxQuantity: p.maxQuantity, type: p.type, requiresShipping: p.requiresShipping,
  ...(p.durationDays ? { durationDays: p.durationDays } : {}),
});

// Form fields the page must collect.
export function formFields(ctx) {
  const { fields } = ctx.settings;
  const list = [
    { path: "customer.name", label: "Full name", type: "TEXT", required: true },
    { path: "customer.phone", label: "Phone", type: "PHONE", required: true },
  ];
  const add = (mode, field) => mode && mode !== "HIDDEN" && list.push({ ...field, required: mode === "REQUIRED" });
  if (ctx.capabilities.shipping)
    list.push(
      { path: "shipping.wilayaCode", label: "Wilaya", type: "WILAYA", required: true },
      { path: "shipping.commune", label: "Commune", type: "COMMUNE", required: true },
      { path: "shipping.method", label: "Delivery method", type: "SELECT", required: true, options: ["home", "desk"].filter((m) => ctx.settings.shipping[m] !== false) },
    );
  if (ctx.capabilities.shipping) add(fields.address, { path: "shipping.address", label: "Street address", type: "TEXT" });
  add(fields.shop, { path: "customer.shop", label: "Shop or company", type: "TEXT" });
  add(fields.email, { path: "customer.email", label: "Email", type: "EMAIL" });
  add(fields.notes, { path: "notes", label: "Note", type: "TEXT" });
  for (const f of fields.custom || [])
    list.push({ path: `fields.${f.key}`, label: f.label, type: f.type, required: Boolean(f.required), ...(f.type === "SELECT" ? { options: f.options } : {}) });
  return list;
}

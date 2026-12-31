// Form logic of external landing pages, without React: what the forms edit,
// what they send, and what must be corrected first. The server validates
// everything again.
import {
  CUSTOMER_FIELDS, DEFAULT_TRACKING_EVENTS, FIELD_MODES, integrationKey, INTEGRATION_KEY, normalizePageUrl, TRACKING_EVENT_NAMES, TRACKING_EVENTS,
} from "../../../../../shared/externalLanding.js";

export const amount = (value, currency = "DZD") =>
  value === null || value === undefined || value === ""
    ? "—"
    : `${new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2 }).format(value)} ${currency === "DZD" ? "DA" : currency}`;

// An empty number input means "not set", never zero.
export const toNumber = (value) => {
  if (value === "" || value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const invalidNumber = (value) => value !== "" && value !== null && value !== undefined && !(Number(value) >= 0);

// ---------------------------------------------------------------------------
// General information

export const emptyGeneral = (brandCode = "", currency = "") => ({ brandCode, name: "", url: "", description: "", language: "ar-DZ", currency, objective: "PHYSICAL" });
export const readGeneral = ({ page }) => ({
  name: page.name, url: page.external.url, description: page.external.description || "", language: page.language,
  currency: page.external.currency || "DZD", objective: page.external.objective,
});
export function generalProblems(g) {
  const problems = {};
  if ((g.name || "").trim().length < 2) problems.name = "Enter a name.";
  const address = normalizePageUrl(g.url);
  if (address.error) problems.url = address.error;
  if (g.currency && !/^[A-Za-z]{3}$/.test(g.currency.trim())) problems.currency = "Use a 3-letter code such as DZD.";
  return problems;
}
export const generalPatch = (g) => ({
  name: g.name.trim(), url: g.url.trim(), description: g.description.trim(), language: g.language, objective: g.objective,
  ...(g.currency?.trim() ? { currency: g.currency.trim().toUpperCase() } : {}),
});

// ---------------------------------------------------------------------------
// Products, checkout and fulfillment

const text = (value) => (value === null || value === undefined ? "" : String(value));
export function newProduct(item, products) {
  return {
    key: integrationKey(item.name, products.map((p) => p.key)),
    catalogItemId: String(item._id), subscriptionShipping: null, variantId: "", label: "", description: "", images: [], unitPrice: "", minQuantity: "", maxQuantity: "", active: true, shopifyVariantId: "",
  };
}
export const readCommerce = ({ page, record }) => {
  const ext = page.external;
  const s = ext.shipping || {};
  return {
    products: record.products.map((p) => ({
      key: p.key, catalogItemId: String(p.catalogItemId), subscriptionShipping: p.subscriptionShipping ?? null, variantId: text(p.variantId), label: p.label || "", description: p.description || "", images: p.images || [],
      unitPrice: text(p.unitPrice), minQuantity: text(p.minQuantity), maxQuantity: text(p.maxQuantity), active: p.active !== false, shopifyVariantId: p.shopifyVariantId || "",
    })),
    checkoutOwner: ext.checkoutOwner || "ERP", pricingOwner: ext.pricingOwner || "ERP",
    shipping: {
      enabled: s.enabled !== false, home: s.home !== false, desk: s.desk !== false, wilayas: s.wilayas || [],
      overrides: (s.overrides || []).map((o) => ({ wilayaCode: o.wilayaCode, home: text(o.home), desk: text(o.desk) })),
      free: { mode: s.free?.mode || "NONE", minimum: text(s.free?.minimum) }, unknownFee: s.unknownFee || "CONFIRM",
    },
    fields: {
      ...Object.fromEntries(Object.keys(CUSTOMER_FIELDS).map((k) => [k, FIELD_MODES[ext.fields?.[k]] ? ext.fields[k] : "HIDDEN"])),
      custom: (ext.fields?.custom || []).map((c) => ({ key: c.key, label: c.label, type: c.type, required: Boolean(c.required), options: (c.options || []).join(", ") })),
    },
    routing: {
      sourceId: text(record.sourceId), assigneeId: text(ext.confirmationAssignee?.userId), telegramDestinationIds: [...(record.telegramDestinationIds || [])],
      shopifyEnabled: Boolean(record.shopifyEnabled),
    },
  };
};
export const splitOptions = (value) => [...new Set(String(value || "").split(/[,\n]/).map((o) => o.trim()).filter(Boolean))];
export const fieldKey = (label, taken = []) => {
  const base = integrationKey(label).replace(/-/g, "_").replace(/^[^a-z]+/, "").slice(0, 36) || "field";
  let key = base;
  for (let i = 2; taken.includes(key); i++) key = `${base}_${i}`;
  return key;
};
export function commerceProblems(c, { required = false } = {}) {
  const problems = [];
  if (required && !c.products.length) problems.push("Select at least one product.");
  const keys = c.products.map((p) => p.key);
  for (const p of c.products) {
    const name = p.label || p.key || "A product";
    if (!INTEGRATION_KEY.test(p.key)) problems.push(`${name}: use letters, digits and dashes in the integration key.`);
    else if (keys.filter((k) => k === p.key).length > 1) problems.push(`The integration key “${p.key}” is used twice.`);
    if (invalidNumber(p.unitPrice)) problems.push(`${name}: enter a valid page price, or leave it empty.`);
    if ([p.minQuantity, p.maxQuantity].some((q) => q !== "" && !(Number.isInteger(Number(q)) && Number(q) >= 1))) problems.push(`${name}: quantities are whole numbers from 1.`);
    else if ((toNumber(p.minQuantity) || 1) > (toNumber(p.maxQuantity) || 100)) problems.push(`${name}: the minimum quantity cannot exceed the maximum${p.maxQuantity ? "" : " (100 by default)"}.`);
  }
  const s = c.shipping;
  if (s.enabled && !s.home && !s.desk) problems.push("Offer at least one delivery method, or turn shipping off.");
  if (s.free.mode === "MIN_SUBTOTAL" && !(toNumber(s.free.minimum) > 0)) problems.push("Enter the amount above which delivery is free.");
  if (s.overrides.some((o) => invalidNumber(o.home) || invalidNumber(o.desk))) problems.push("Enter valid page fees, or leave them empty.");
  if (new Set(s.overrides.map((o) => o.wilayaCode)).size !== s.overrides.length) problems.push("Each wilaya can have one page fee.");
  for (const f of c.fields.custom) {
    if (!f.label.trim()) problems.push("Name each additional field.");
    else if (f.type === "SELECT" && splitOptions(f.options).length < 2) problems.push(`${f.label}: add at least two choices.`);
  }
  return [...new Set(problems)];
}
export const commercePatch = (c) => ({
  products: c.products.map((p) => ({
    key: p.key, catalogItemId: p.catalogItemId, subscriptionShipping: p.subscriptionShipping ?? null, variantId: p.variantId || null, label: p.label.trim(), description: p.description.trim(),
    images: p.images, unitPrice: toNumber(p.unitPrice), minQuantity: toNumber(p.minQuantity), maxQuantity: toNumber(p.maxQuantity), active: p.active, shopifyVariantId: p.shopifyVariantId.trim(),
  })),
  checkoutOwner: c.checkoutOwner, pricingOwner: c.pricingOwner,
  shipping: {
    ...c.shipping, free: { mode: c.shipping.free.mode, minimum: c.shipping.free.mode === "MIN_SUBTOTAL" ? toNumber(c.shipping.free.minimum) : null },
    overrides: c.shipping.overrides.map((o) => ({ wilayaCode: o.wilayaCode, home: toNumber(o.home), desk: toNumber(o.desk) })).filter((o) => o.home !== null || o.desk !== null),
  },
  fields: { ...c.fields, custom: c.fields.custom.map((f) => ({ ...f, label: f.label.trim(), options: f.type === "SELECT" ? splitOptions(f.options) : [] })) },
  routing: { ...c.routing, sourceId: c.routing.sourceId || null, assigneeId: c.routing.assigneeId || null },
});
// Shipping settings are irrelevant when nothing selected can be shipped.
export const shipsAnything = (c, catalog) => c.products.some((p) => {
  const item = catalog.find((i) => String(i._id) === p.catalogItemId);
  return p.active !== false && item && (p.subscriptionShipping ?? item.requiresShipping);
});
export const referencePrice = (item, variantId) => item?.variants.find((v) => String(v._id) === variantId)?.price ?? item?.price ?? null;

// ---------------------------------------------------------------------------
// Meta

export const readTracking = ({ page, record }) => {
  const t = page.external.tracking || {};
  const connected = t.choice === "CONNECTED" || Boolean(record.profileId);
  return {
    choice: connected ? "CONNECTED" : "SKIPPED",
    dataset: connected && record.profileId ? `${record.profileWorkspaceId}|${record.profileId}` : "",
    ownership: t.ownership || "ERP", consentRequired: t.consentRequired !== false,
    events: TRACKING_EVENT_NAMES.map((name) => {
      const e = t.events?.find((x) => x.name === name);
      return { name, enabled: e ? e.enabled !== false : DEFAULT_TRACKING_EVENTS.includes(name), owner: e?.owner || "ERP" };
    }),
  };
};
export const trackingProblems = (t) => (t.choice === "CONNECTED" && !t.dataset ? ["Choose a Meta connection, or skip this step."] : []);
export const trackingPatch = (t) => {
  const [profileWorkspaceId, profileId] = t.dataset ? t.dataset.split("|") : [null, null];
  return {
    choice: t.choice, ownership: t.ownership, consentRequired: t.consentRequired, events: t.events,
    ...(t.choice === "CONNECTED" ? { profileId, profileWorkspaceId } : {}),
  };
};
export const visibleEvents = (sellsSubscription) => TRACKING_EVENT_NAMES.filter((name) => sellsSubscription || !TRACKING_EVENTS[name].subscriptionOnly);

// ---------------------------------------------------------------------------
// Integration Center

export const environmentText = (connection, pageId, secret) =>
  [`LOGIX_ERP_URL=${connection.origin}`, `LOGIX_ERP_PAGE_ID=${pageId}`, `LOGIX_ERP_PAGE_SECRET=${secret || "YOUR_PRIVATE_SECRET"}`].join("\n");
export const configurationText = ({ page, organization, brand, connection, products, capabilities }) =>
  JSON.stringify({
    organization: { id: organization._id, name: organization.name }, brand: { id: brand._id, code: brand.code, name: brand.name },
    landingPage: { id: page._id, name: page.name, url: page.url },
    api: { baseUrl: connection.baseUrl, version: connection.apiVersion, authentication: "HMAC-SHA256", environment: connection.environment },
    currency: page.external.currency, checkout: page.external.checkoutOwner, pricing: page.external.pricingOwner,
    products: products.map((p) => ({ key: p.key, name: p.name, price: p.price, requiresShipping: p.requiresShipping })),
    capabilities: Object.keys(capabilities).filter((k) => capabilities[k]),
  }, null, 2);
export const CAPABILITY_LABELS = {
  orders: "Cash-on-delivery orders", leads: "Contact requests", sync: "Paid order synchronization", shipping: "Shipping", desks: "Pickup offices",
  tracking: "Meta tracking", subscriptions: "Subscription activation", statistics: "Page statistics",
};
// The text shown in the prompt editor, and what the buttons may do.
export const promptState = (data, draft) => {
  const saved = data.custom ?? data.generated;
  const value = draft ?? saved;
  return { value, saved, dirty: value !== saved, custom: data.custom !== null, characters: value.length };
};

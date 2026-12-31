import { randomUUID } from "node:crypto";
import { withOrganization } from "../../../core/tenancy/context.js";
import { AppError } from "../../../errors.js";
import { TelegramSetting } from "../../../models/telegram.js";
import { scopedKey } from "../../../core/tenancy/context.js";
import { Wilaya } from "../../../models/index.js";
import { providerFor } from "../../../services/delivery/deliveryProviderFactory.js";
import { shopifyAvailable } from "../../../services/shopify/shopifySync.js";
import { regionsFor } from "../../../data/algeria.js";
import {
  API_VERSION, endpointById, eventsBody, intakeBody, leadBody, quoteBody, shippingQuoteBody, STATISTIC_EVENTS, subscriptionBody, syncBody, testOrderBody,
} from "../../../services/intake/intakeContract.js";
import {
  createIntakeOrder, frozenTracking, intakeReceipt, invalidRequest, parseIntake, prepareIntake, publicIntakeConfig, requireLiveIntake, submissionEvents,
} from "../../../services/intake/intakeService.js";
import { checkExpected, priceRequest } from "../../../services/intake/intakePricing.js";
import { countStatistics, isAutomatedAgent } from "../counters.js";
import { activateSubscription, preparePaidOrder, syncOrder } from "./sync.js";
import { signQuote } from "./quoteToken.js";
import { assertUsable, deliveryTable, environmentName, formFields, freeShippingRule, loadContext, publicProduct, trackingView } from "./context.js";
import { connectionStatus } from "../../../../../shared/externalLanding.js";

// Courier directory (communes, pickup offices). Replaced in tests.
export const courier = { providerFor };

// Configuration and shipping lists are read often and change rarely. The key
// contains the versions of both records, so a saved change applies at once;
// catalog prices follow within 30 seconds. Orders and quotes never use it.
const CACHE_MS = 30000;
const cache = new Map();
export const clearContextCache = () => cache.clear();
async function contextFor(found, { fresh = false } = {}) {
  const key = `${found.page._id}:${found.workspace.__v}:${+new Date(found.landing?.updatedAt || 0)}:${found.trackingWorkspace?.__v}`;
  const hit = cache.get(key);
  if (!fresh && hit && hit.at > Date.now() - CACHE_MS) return { ...hit.ctx, found: { ...found, country: hit.ctx.found.country }, page: found.page };
  const ctx = await loadContext(found);
  if (cache.size > 200) cache.clear();
  if (!fresh) cache.set(key, { at: Date.now(), ctx });
  return ctx;
}

const notFound = (message, code) => new AppError(message, 404, code);
const pad = (code) => String(code || "").padStart(2, "0");
const activeProducts = (ctx) => ctx.products.filter((p) => p.available);
const publicWilaya = ({ code, name, nameArabic, home, desk }) => ({ code, name, nameArabic, home, desk });

async function wilayaRow(ctx, code, options) {
  const row = (await deliveryTable(ctx, options)).find((w) => w.code === pad(code));
  if (!row) throw notFound("This page does not deliver to this wilaya.", "WILAYA_NOT_FOUND");
  return row;
}

export function configView(ctx) {
  const { settings, page, landing, organization, brand } = ctx;
  return {
    // The two first keys and `products[].key/label` are the historical contract.
    ...publicIntakeConfig(ctx.found),
    apiVersion: API_VERSION,
    live: Boolean(page.intakeEnabled),
    status: connectionStatus({ page: landing, record: page }),
    organization: { name: organization?.name || "" },
    brand: { code: brand.code, name: brand.name },
    objective: settings.objective,
    language: landing.language,
    currency: ctx.currency,
    checkout: { owner: settings.checkoutOwner, cashOnDelivery: ctx.capabilities.orders, onlinePayment: ctx.capabilities.sync, leads: ctx.capabilities.leads },
    pricing: { owner: settings.pricingOwner },
    products: activeProducts(ctx).map((p) => ({ label: p.name, ...publicProduct(p) })),
    fields: formFields(ctx),
    shipping: ctx.capabilities.shipping
      ? { enabled: true, methods: ["home", "desk"].filter((m) => settings.shipping[m] !== false), pickupOffices: ctx.capabilities.desks, freeShipping: freeShippingRule(settings), unknownFee: settings.shipping.unknownFee }
      : { enabled: false },
    tracking: trackingView(ctx),
  };
}

export const quoteView = (ctx, plan) => ({
  currency: ctx.currency,
  items: plan.lines.map((l) => ({
    key: l.mapping.key, name: l.mapping.label || l.catalog.name, quantity: l.quantity, unitPrice: l.unitPrice,
    ...(l.referencePrice > l.unitPrice ? { compareAtPrice: l.referencePrice } : {}), subtotal: l.subtotal,
  })),
  discount: plan.discount,
  subtotal: plan.itemsTotal,
  shipping: plan.ships
    ? { required: true, wilayaCode: plan.wilaya.agencyId, state: plan.delivery.state, fee: plan.delivery.fee }
    : { required: false, state: "NOT_REQUIRED", fee: 0 },
  total: plan.total,
  // The delivery fee is not included when it is unknown.
  totalIsFinal: plan.shippingKnown,
});

const orderReceipt = (ctx, { order, created }) => ({
  ...intakeReceipt({ order, created }),
  status: "PENDING_PHONE_CONFIRMATION",
  shippingState: order.requiresShipping === false || !order.location ? "NOT_REQUIRED" : /Delivery fee to confirm/.test(order.note || "") ? "UNKNOWN" : order.deliveryCharged === 0 ? "FREE" : "AVAILABLE",
  // Browser Pixel events to send once, with these event IDs.
  pixelEvents: submissionEvents(ctx.found, order),
});
export const syncReceipt = ({ order, created }) => ({
  reference: order.orderNumber,
  externalOrderId: order.acquisition.externalOrder?.id,
  created,
  items: order.productRevenue,
  shipping: order.deliveryCharged,
  total: order.totalOrderValue,
  currency: order.acquisition.currency,
  payment: { status: order.acquisition.externalOrder?.paymentStatus, amount: order.payment.amountPaidOnline, refundedAmount: order.refundedAmount || 0 },
  orderStatus: order.status,
  subscription: { activatedAt: order.acquisition.subscription?.activatedAt || null, expiresAt: order.acquisition.subscription?.expiresAt || null },
});

// The office is checked with the courier. If the courier does not answer the
// order is still accepted and the request is written on it.
async function resolveDesk(ctx, body) {
  const deskId = body.shipping?.method === "desk" ? body.shipping.deskId : null;
  if (!deskId || !ctx.capabilities.desks) return body;
  try {
    const { hubs } = await desksOf(ctx, body.shipping.wilayaCode, body.shipping.commune);
    const desk = hubs.find((h) => h.id === deskId.toLowerCase());
    if (!desk) throw invalidRequest([{ field: "desk", code: "desk", message: "Choose an office returned by the desks endpoint.", path: "shipping.deskId" }]);
    return { ...body, desk };
  } catch (error) {
    if (error.code === "INTAKE_INVALID") throw error;
    return { ...body, notes: [body.notes, `Requested pickup office: ${deskId}`].filter(Boolean).join("\n").slice(0, 500) };
  }
}
async function desksOf(ctx, code, commune) {
  const wilaya = await Wilaya.findOne({ agencyId: pad(code), active: true }).select("agencyId name").lean();
  if (!wilaya) throw notFound("This wilaya is not served.", "WILAYA_NOT_FOUND");
  const provider = await courier.providerFor(ctx.agency._id);
  return provider.pickupHubOptions(wilaya, commune);
}

function leadAsOrder(ctx, lead) {
  const product = lead.product || activeProducts(ctx)[0]?.key || "";
  const { product: _p, quantity, ...rest } = lead;
  return { ...rest, items: [{ key: product, quantity }] };
}

// What an accepted request would trigger, for tests. Read-only.
async function simulatedEffects(ctx, type, body, plan) {
  const telegram = await TelegramSetting.findById(scopedKey("telegram")).select("enabled destinations._id destinations.name destinations.enabled").lean();
  const routed = (telegram?.destinations || []).filter((d) => d.enabled !== false && (!ctx.page.telegramDestinationIds?.length || ctx.page.telegramDestinationIds.includes(String(d._id))));
  const tracking = frozenTracking(ctx.found);
  const milestone = type === "PAID_ORDER" ? "PAYMENT_VERIFIED" : "SUBMITTED";
  const consent = body.consent === true || (ctx.settings.tracking.consentRequired === false && body.consent !== false);
  return {
    phoneConfirmation: type !== "PAID_ORDER",
    delivery: plan.ships ? plan.delivery.state : "NOT_REQUIRED",
    telegram: telegram?.enabled ? routed.map((d) => d.name) : [],
    shopify: type === "ORDER" && Boolean(ctx.page.shopifyEnabled) && shopifyAvailable(),
    metaEvents: consent ? (tracking?.rules || []).filter((r) => r.enabled && r.milestone === milestone).map((r) => r.eventName) : [],
    purchaseLater: type !== "PAID_ORDER" && (tracking?.rules || []).some((r) => r.enabled && r.eventName === "Purchase"),
  };
}

async function testOrder(ctx, raw, { idempotencyKey }) {
  const { type: chosen, ...rest } = parseIntake(testOrderBody, raw);
  const { orders, sync, leads } = ctx.capabilities;
  const accepted = [orders && "ORDER", sync && "PAID_ORDER", leads && "LEAD"].filter(Boolean);
  const type = chosen || accepted[0];
  if (!accepted.includes(type)) throw new AppError(`This page does not accept ${type || "this type of order"}.`, 403, "NOT_AVAILABLE");
  let body, plan;
  if (type === "PAID_ORDER") {
    body = await resolveDesk(ctx, parseIntake(syncBody, rest));
    ({ plan } = await preparePaidOrder(ctx, body));
  } else {
    body = type === "LEAD" ? leadAsOrder(ctx, parseIntake(leadBody, rest)) : parseIntake(intakeBody, rest);
    body = await resolveDesk(ctx, body);
    ({ plan } = await prepareIntake(ctx.found, body, { intent: type === "LEAD" ? "LEAD" : "ORDER" }));
  }
  return {
    test: true,
    created: false,
    type,
    reference: `TEST-${randomUUID().slice(0, 8).toUpperCase()}`,
    items: plan.itemsTotal,
    shipping: plan.shippingFee,
    total: plan.total,
    currency: ctx.currency,
    wouldTrigger: await simulatedEffects(ctx, type, body, plan),
    warnings: type !== "PAID_ORDER" && !/^[a-f\d-]{36}$/i.test(idempotencyKey || "") ? ["Real orders need an Idempotency-Key header containing a UUID."] : [],
  };
}

// One function per endpoint of the contract.
const HANDLERS = {
  health: (ctx) => ({
    ok: true, apiVersion: API_VERSION, environment: environmentName(),
    page: { id: String(ctx.page._id), name: ctx.page.name }, live: Boolean(ctx.page.intakeEnabled),
    status: connectionStatus({ page: ctx.landing, record: ctx.page }), serverTime: new Date().toISOString(),
  }),
  config: (ctx) => configView(ctx),
  products: (ctx) => ({ currency: ctx.currency, products: activeProducts(ctx).map(publicProduct) }),
  product: (ctx, { params }) => {
    const product = activeProducts(ctx).find((p) => p.key === params.key);
    if (!product) throw notFound("No active product of this page has this key.", "PRODUCT_NOT_FOUND");
    return publicProduct(product);
  },
  wilayas: async (ctx) => ({ currency: ctx.currency, wilayas: (await deliveryTable(ctx)).map(publicWilaya) }),
  communes: async (ctx, { params, query }) => {
    const row = await wilayaRow(ctx, params.code);
    const method = query.method === "desk" ? "desk" : "home";
    let source = "REFERENCE", communes;
    // The courier's own list, when it can be read, is the exact one.
    if (!ctx.offline && ctx.agency?.apiProvider === "ABEX" && ctx.agency.credentialsConfigured)
      try {
        const provider = await courier.providerFor(ctx.agency._id);
        communes = await provider.communeOptions({ _id: row.wilayaId, agencyId: row.code }, method === "desk" ? "STOP_DESK" : "HOME");
        source = "COURIER";
      } catch {
        communes = null;
      }
    communes ??= (regionsFor(await Wilaya.distinct("agencyId")).find(([code]) => code === row.code)?.[2] || []).map(([, name]) => ({ name }));
    return { wilaya: { code: row.code, name: row.name }, method, source, communes: communes.map(({ name, nameArabic }) => ({ name, ...(nameArabic ? { nameArabic } : {}) })) };
  },
  rates: async (ctx) => ({
    currency: ctx.currency, freeShipping: freeShippingRule(ctx.settings),
    rates: (await deliveryTable(ctx)).map(({ code, home, desk }) => ({ wilayaCode: code, home, desk })),
  }),
  rate: async (ctx, { params }) => {
    const { code, name, home, desk } = await wilayaRow(ctx, params.wilayaCode);
    return { currency: ctx.currency, freeShipping: freeShippingRule(ctx.settings), wilayaCode: code, wilaya: name, home, desk };
  },
  desks: async (ctx, { params, query }) => {
    const commune = String(query.commune || "").trim().slice(0, 150);
    if (!commune) throw invalidRequest([{ field: "commune", code: "commune", message: "Send the commune query parameter.", path: "commune" }]);
    const row = await wilayaRow(ctx, params.wilayaCode);
    let result;
    try {
      result = await desksOf(ctx, row.code, commune);
    } catch (error) {
      if (error.code === "WILAYA_NOT_FOUND") throw error;
      throw new AppError("The courier did not answer. Try again later.", 503, "DESKS_UNAVAILABLE");
    }
    return {
      wilayaCode: row.code, commune, suggestedDeskId: result.suggestedHubId,
      desks: result.hubs.map(({ id, name, district, street, openingHours, inCommune }) => ({ id, name, district, street, openingHours, inCommune })),
    };
  },
  shippingQuote: async (ctx, { body: raw }) => {
    const body = parseIntake(shippingQuoteBody, raw);
    let subtotal = null;
    if (body.items) {
      const plan = await priceRequest({ page: ctx.page, external: ctx.settings, business: ctx.brandCode }, { items: body.items }, { lead: true });
      const problems = plan.problems.filter((p) => ["product", "quantity"].includes(p.field));
      if (problems.length) throw invalidRequest(problems);
      if (!plan.physical) return { currency: ctx.currency, required: false, wilayaCode: pad(body.wilayaCode), subtotal: plan.itemsTotal, home: null, desk: null, freeShipping: null };
      subtotal = plan.itemsTotal;
    }
    const { code, home, desk } = await wilayaRow(ctx, body.wilayaCode, { subtotal });
    return { currency: ctx.currency, required: true, wilayaCode: code, subtotal, home, desk, freeShipping: freeShippingRule(ctx.settings) };
  },
  checkoutQuote: async (ctx, { body: raw }) => {
    const body = parseIntake(quoteBody, raw);
    const plan = await priceRequest({ page: ctx.page, external: ctx.settings, business: ctx.brandCode }, body);
    // A quote needs the wilaya, not the full address.
    const problems = plan.problems.filter((p) => p.field !== "commune");
    if (problems.length) throw invalidRequest(problems);
    checkExpected(plan, body.expected);
    return { ...quoteView(ctx, plan), quote: signQuote({ pageId: ctx.page._id, plan, body }), quoteExpiresAt: new Date(Date.now() + 86400000).toISOString() };
  },
  validateOrder: async (ctx, { body: raw }) => {
    const body = await resolveDesk(ctx, parseIntake(intakeBody, raw));
    const { plan } = await prepareIntake(ctx.found, body);
    return { valid: true, ...quoteView(ctx, plan) };
  },
  createOrder: async (ctx, { body: raw, idempotencyKey }) => {
    const body = await resolveDesk(ctx, parseIntake(intakeBody, raw));
    const result = await createIntakeOrder(ctx.found, body, idempotencyKey, { prepared: true });
    return { status: result.created ? 201 : 200, body: orderReceipt(ctx, result) };
  },
  createLead: async (ctx, { body: raw, idempotencyKey }) => {
    const body = await resolveDesk(ctx, leadAsOrder(ctx, parseIntake(leadBody, raw)));
    const result = await createIntakeOrder(ctx.found, body, idempotencyKey, { prepared: true, intent: "LEAD" });
    return { status: result.created ? 201 : 200, body: { reference: result.order.orderNumber, created: result.created, status: "PENDING_PHONE_CONFIRMATION", pixelEvents: submissionEvents(ctx.found, result.order) } };
  },
  syncOrder: async (ctx, { body: raw }) => {
    const result = await syncOrder(ctx, await resolveDesk(ctx, parseIntake(syncBody, raw)));
    return { status: result.created ? 201 : 200, body: syncReceipt(result) };
  },
  testOrder: (ctx, request) => testOrder(ctx, request.body, request),
  trackingConfig: (ctx) => trackingView(ctx),
  events: async (ctx, { body: raw }) => {
    const { events, userAgent } = parseIntake(eventsBody, raw);
    const refused = events.find((e) => !STATISTIC_EVENTS[e.name]);
    if (refused)
      throw new AppError(`${refused.name.slice(0, 40)} cannot be reported as a page event. Only ${Object.keys(STATISTIC_EVENTS).join(", ")} are accepted.`, 403, "EVENT_NOT_ALLOWED");
    if (userAgent && isAutomatedAgent(userAgent)) return { status: 202, body: { counted: 0 } };
    const counts = {};
    for (const e of events) {
      counts[STATISTIC_EVENTS[e.name]] = (counts[STATISTIC_EVENTS[e.name]] || 0) + 1;
      if (e.newSession && e.name === "PageView") counts.sessions = (counts.sessions || 0) + 1;
    }
    await countStatistics(ctx.page._id, counts);
    return { status: 202, body: { counted: events.length } };
  },
  subscriptionActivated: async (ctx, { body: raw }) => {
    const { order, created } = await activateSubscription(ctx, parseIntake(subscriptionBody, raw));
    return { reference: order.orderNumber, activated: true, created, activatedAt: order.acquisition.subscription.activatedAt, expiresAt: order.acquisition.subscription.expiresAt || null };
  },
};
for (const id of Object.keys(endpointById)) if (!HANDLERS[id]) throw new Error(`Intake endpoint without a handler: ${id}`);

// Runs one endpoint for an authenticated page, inside its organization.
export async function executeEndpoint(id, found, { params = {}, query = {}, body = {}, idempotencyKey } = {}) {
  const endpoint = endpointById[id];
  const legacyContract = !found.external && ["config", "createOrder"].includes(id);
  if (legacyContract) {
    requireLiveIntake(found);
    if (id === "config") return { status: 200, body: publicIntakeConfig(found) };
    const result = await createIntakeOrder(found, body, idempotencyKey);
    return { status: result.created ? 201 : 200, body: intakeReceipt(result) };
  }
  const ctx = await contextFor(found, { fresh: endpoint.method !== "GET" });
  assertUsable(ctx);
  if (!endpoint.available(ctx.capabilities)) throw new AppError("This endpoint is not enabled by the configuration of this page.", 403, "NOT_AVAILABLE");
  if (endpoint.live === true) requireLiveIntake(found);
  const result = await withOrganization(found.workspace.organizationId, () => HANDLERS[id](ctx, { params, query, body, idempotencyKey }));
  return result && Number.isInteger(result.status) && result.body ? result : { status: endpoint.successStatus, body: result };
}

// Example answers for the documentation: this page's configuration run
// through the same handlers and receipt builders. Nothing is written, the
// courier is not contacted, and changing values (time, state, signature) are
// fixed so the documentation only changes with the configuration.
export async function exampleResponse(id, source, request) {
  const page = { ...source.page, intakeEnabled: true };
  const ctx = { ...source, page, found: { ...source.found, page }, offline: true };
  const fixed = (body) => ({ ...body, ...("status" in body ? { status: "ACTIVE" } : {}), ...("live" in body ? { live: true } : {}) });
  if (id === "health") return { ...fixed(HANDLERS.health(ctx)), environment: "production", serverTime: "2026-01-15T10:30:00.000Z" };
  if (id === "config") return fixed(HANDLERS.config(ctx));
  if (id === "desks")
    return {
      wilayaCode: request.params.wilayaCode, commune: request.query.commune, suggestedDeskId: "office-id",
      desks: [{ id: "office-id", name: "Office name", district: request.query.commune, street: "Street", openingHours: "08:00-17:00", inCommune: true }],
    };
  if (id === "events") return { counted: request.body.events.length };
  if (id === "subscriptionActivated")
    return { reference: "ORD-10001", activated: true, created: true, activatedAt: request.body.activatedAt, expiresAt: request.body.expiresAt };
  if (id === "testOrder") {
    const answer = await testOrder(ctx, request.body, { idempotencyKey: "00000000-0000-4000-8000-000000000000" });
    return { ...answer, reference: "TEST-1A2B3C4D", wouldTrigger: { ...answer.wouldTrigger, telegram: [], shopify: false } };
  }
  if (id === "checkoutQuote") return { ...(await HANDLERS.checkoutQuote(ctx, request)), quote: "SIGNED_QUOTE_VALUE", quoteExpiresAt: "2026-01-16T10:30:00.000Z" };
  if (["createOrder", "createLead", "syncOrder"].includes(id)) {
    const paid = id === "syncOrder", lead = id === "createLead";
    const body = lead ? leadAsOrder(ctx, parseIntake(leadBody, request.body)) : parseIntake(paid ? syncBody : intakeBody, request.body);
    const { plan } = paid ? await preparePaidOrder(ctx, body) : await prepareIntake(ctx.found, body, { intent: lead ? "LEAD" : "ORDER" });
    const order = {
      _id: "ORDER_ID", orderNumber: "ORD-10001", status: paid ? "CONFIRMED" : "NEW", productRevenue: plan.itemsTotal, deliveryCharged: plan.shippingFee, totalOrderValue: plan.total,
      requiresShipping: plan.ships, location: plan.ships ? {} : undefined, note: plan.shippingKnown ? "" : "Delivery fee to confirm", payment: { amountPaidOnline: plan.total },
      acquisition: { channel: paid ? "EXTERNAL_CHECKOUT" : "LANDING_PAGE", currency: ctx.currency, tracking: frozenTracking(ctx.found), externalOrder: { id: body.externalOrderId, paymentStatus: "PAID" } },
    };
    if (paid) return syncReceipt({ order, created: true });
    const receipt = orderReceipt(ctx, { order, created: true });
    return lead ? { reference: receipt.reference, created: true, status: receipt.status, pixelEvents: receipt.pixelEvents } : receipt;
  }
  return HANDLERS[id](ctx, { params: {}, query: {}, ...request });
}

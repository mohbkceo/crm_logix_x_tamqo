import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { withOrganization } from "../../core/tenancy/context.js";
import { z } from "zod";
import { Order, Wilaya } from "../../models/index.js";
import { DeliveryAgency, DeliveryRate } from "../../models/delivery.js";
import { MetaSecret, MetaWorkspace, workspaceBrand } from "../../models/meta.js";
import { AppError, assert } from "../../errors.js";
import { encryptCredentials, decryptCredentials } from "../delivery/credentials.js";
import { normalizePhone, round } from "../../domain/order.js";
import { resolveCatalogItem } from "../catalogService.js";
import { createOrder } from "../orderService.js";
import { matchingFromIntake, MATCHING_RETENTION_MS } from "../meta/metaEvents.js";
import { shopifyConfigured } from "../shopify/shopifySync.js";
import { DEFAULT_CONVERSION_RULES } from "../../../../shared/confirmation.js";

// Server-to-server intake for connected landing pages. The landing page's own
// server signs every request with the page secret issued by the ERP; the
// browser never reaches this API and never chooses prices or Meta events.
export const SIGNATURE_WINDOW_S = 300;
const sha256hex = (value) => createHash("sha256").update(value).digest("hex");

export function signIntake(secret, { timestamp, method, path, body = "" }) {
  return createHmac("sha256", secret)
    .update(`${timestamp}.${method.toUpperCase()}.${path}.${sha256hex(body)}`)
    .digest("hex");
}

export async function issueIntakeSecret(business, pageId) {
  const secret = "lpk_" + randomBytes(32).toString("base64url");
  await MetaSecret.updateOne(
    { _id: String(pageId) },
    { $set: { kind: "INTAKE_SECRET", business, encrypted: encryptCredentials({ secret }) } },
    { upsert: true },
  );
  return secret;
}

export async function findPage(pageId) {
  const workspace = await MetaWorkspace.findOne({ "pages._id": pageId }).lean();
  const page = workspace?.pages.find((p) => String(p._id) === String(pageId));
  return page ? { workspace, page } : null;
}

const denied = () => new AppError("Integration authentication failed.", 401, "INTAKE_UNAUTHORIZED");

// Verifies page id, timestamp freshness and the HMAC over method, path and
// the exact body bytes. CORS and Origin are irrelevant here.
export async function authenticateIntake(req) {
  const pageId = String(req.get("X-Logix-Page") || "");
  const timestamp = Number(req.get("X-Logix-Timestamp"));
  const signature = String(req.get("X-Logix-Signature") || "");
  if (!/^[a-f\d]{24}$/i.test(pageId) || !/^[a-f\d]{64}$/i.test(signature)) throw denied();
  if (!Number.isInteger(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > SIGNATURE_WINDOW_S) throw denied();
  const [found, secretDoc] = await Promise.all([
    findPage(pageId),
    MetaSecret.findOne({ _id: pageId, kind: "INTAKE_SECRET" }).lean(),
  ]);
  if (!found || !secretDoc) throw denied();
  const { secret } = decryptCredentials(secretDoc.encrypted);
  const body = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : "";
  const expected = Buffer.from(signIntake(secret, { timestamp, method: req.method, path: req.baseUrl + req.path, body }), "hex");
  const given = Buffer.from(signature, "hex");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw denied();
  if (!found.page.intakeEnabled) throw new AppError("This landing page connection is disabled.", 403, "INTAKE_DISABLED");
  return found;
}

export function trackingProfile(workspace, page) {
  const profile = workspace.profiles.find((p) => String(p._id) === String(page.profileId));
  return profile && !profile.disabled ? profile : null;
}

// The dataset an order reports to. A verified session assignment (issued when
// the visitor opened the page) wins over the page's current profile, so a
// profile switch never moves an open checkout to another dataset. It is used
// only while that profile still exists, is enabled and still points to the
// same dataset; otherwise the page's current profile applies.
export function orderTrackingProfile(workspace, page, pinned) {
  if (pinned) {
    const profile = workspace.profiles.find((p) => String(p._id) === String(pinned.profileId));
    if (profile && !profile.disabled && String(profile.pixelId) === String(pinned.datasetId)) return profile;
  }
  return trackingProfile(workspace, page);
}

// Public configuration for the page server: only what a browser may see.
export function publicIntakeConfig({ workspace, page }) {
  const profile = trackingProfile(workspace, page);
  return {
    page: { id: String(page._id), name: page.name, url: page.url, landingVersion: page.landingVersion || null },
    pixel: page.enabled && profile?.browserEnabled && /^\d+$/.test(profile.pixelId || "")
      ? { pixelId: profile.pixelId, events: (page.events || []).filter((e) => ["PageView", "ViewContent", "InitiateCheckout", "Lead"].includes(e)), consentRequired: true }
      : null,
    products: (page.products || []).map(({ key, label }) => ({ key, label })),
  };
}

const short = (max) => z.string().trim().max(max).optional().catch(undefined);
export const intakeBody = z.object({
  items: z.array(z.object({ key: z.string().trim().min(1).max(80), quantity: z.number().int().min(1).max(100) })).min(1).max(10),
  customer: z.object({
    name: z.string().trim().min(2).max(100),
    phone: z.string().trim().min(6).max(30),
    shop: z.string().trim().max(100).optional().default(""),
  }),
  shipping: z.object({
    wilayaCode: z.string().trim().regex(/^\d{1,2}$/),
    commune: z.string().trim().min(1).max(150),
    method: z.enum(["home", "desk"]),
  }),
  notes: z.string().trim().max(500).optional().default(""),
  expected: z.object({ items: z.number().finite().min(0).optional() }).optional(),
  consent: z.boolean().optional().default(false),
  attribution: z.object({
    utm_source: short(250), utm_medium: short(250), utm_campaign: short(250), utm_content: short(250), utm_term: short(250),
    fbclid: short(500), campaign_id: z.string().regex(/^\d{1,32}$/).optional().catch(undefined),
    adset_id: z.string().regex(/^\d{1,32}$/).optional().catch(undefined), ad_id: z.string().regex(/^\d{1,32}$/).optional().catch(undefined),
    fbp: short(200), fbc: short(600), eventSourceUrl: short(2048),
  }).optional().default({}),
  client: z.object({ ip: short(45), userAgent: short(500) }).optional().default({}),
  landingVersion: short(50),
});

const fieldError = (errors) => Object.assign(new AppError("Invalid order request.", 422, "INTAKE_INVALID"), { errors });

// Creates (or returns) the canonical ERP order for one landing-page request.
// Canonical intake entry point: runs inside the organization that owns the
// landing page, resolved from the authenticated page record (never from the
// request body).
export function createIntakeOrder(found, rawBody, idempotencyKey, options) {
  return withOrganization(found.workspace.organizationId, () =>
    createIntakeOrderInOrganization(found, rawBody, idempotencyKey, options),
  );
}

async function createIntakeOrderInOrganization({ workspace, page }, rawBody, idempotencyKey, { pinned } = {}) {
  assert(/^[a-f\d-]{36}$/i.test(idempotencyKey || ""), "Idempotency-Key must be a UUID.", 400);
  let body;
  try {
    body = intakeBody.parse(rawBody);
  } catch (error) {
    // Field codes understood by the landing-page checkout.
    const FIELD = {
      "customer.name": ["name", "name"], "customer.phone": ["phone", "phone"], "customer.shop": ["shop", "long"],
      "shipping.wilayaCode": ["wilaya", "wilaya"], "shipping.commune": ["commune", "commune"],
      "shipping.method": ["method", "delivery"], notes: ["notes", "long"],
    };
    throw fieldError(Object.fromEntries((error.issues || []).map((i) => {
      const path = i.path.slice(0, 2).join(".");
      return FIELD[path] || (i.path[0] === "items" ? ["product", "item"] : [i.path[0] || "request", "generic"]);
    })));
  }
  const intakeKey = `${page._id}:${idempotencyKey.toLowerCase()}`;
  const fingerprint = sha256hex(JSON.stringify({ items: body.items, customer: body.customer, shipping: body.shipping, notes: body.notes }));
  const replay = async () => {
    const existing = await Order.findOne({ "acquisition.intakeKey": intakeKey }).lean();
    if (!existing) return null;
    if (existing.acquisition.intakeFingerprint !== fingerprint)
      throw new AppError("This request key was used for a different order.", 409, "INTAKE_KEY_REUSED");
    return { order: existing, created: false };
  };
  const previous = await replay();
  if (previous) return previous;

  const business = workspaceBrand(workspace);
  let phone;
  try {
    phone = normalizePhone(body.customer.phone);
  } catch {
    throw fieldError({ phone: "phone" });
  }
  const wilaya = await Wilaya.findOne({ agencyId: body.shipping.wilayaCode.padStart(2, "0"), active: true }).lean();
  if (!wilaya) throw fieldError({ wilaya: "wilaya" });
  const items = [];
  for (const line of body.items) {
    const mapping = page.products.find((p) => p.key === line.key);
    if (!mapping) throw fieldError({ product: "item" });
    const catalog = await resolveCatalogItem(business, String(mapping.catalogItemId), {}).catch(() => null);
    if (!catalog) throw fieldError({ product: "item" });
    items.push({ mapping, catalog, quantity: line.quantity, unitPrice: mapping.unitPrice ?? catalog.price });
  }
  // Prices are calculated here; the browser's figure is only compared.
  const itemsTotal = round(items.reduce((sum, i) => sum + i.unitPrice * i.quantity, 0));
  if (body.expected?.items !== undefined && Math.round(body.expected.items * 100) !== Math.round(itemsTotal * 100))
    throw Object.assign(new AppError("The price changed. Reload the offer.", 409, "INTAKE_PRICE"), { quote: { items: itemsTotal } });

  const deliveryType = body.shipping.method === "home" ? "HOME" : "STOP_DESK";
  const agency = await DeliveryAgency.findOne({ code: "ABEX" }).lean();
  const rate = agency && await DeliveryRate.findOne({ agencyId: agency._id, wilayaId: wilaya._id, active: true }).lean();
  const deliveryKnown = Boolean(rate);
  const address = [body.shipping.commune, wilaya.name].join(", ");
  const note = [
    body.customer.shop && `Shop: ${body.customer.shop}`,
    body.notes,
    !deliveryKnown && "Delivery fee to confirm with the customer.",
  ].filter(Boolean).join("\n");
  const profile = orderTrackingProfile(workspace, page, pinned);
  const matching = matchingFromIntake({
    consent: body.consent, phone, name: body.customer.name, client: body.client,
    fbp: body.attribution.fbp, fbc: body.attribution.fbc,
  });
  const attribution = body.consent
    ? Object.fromEntries(Object.entries(body.attribution).filter(([k, v]) => v && !["fbp", "fbc"].includes(k)))
    : {};
  const variantIds = items.map((i) => i.mapping.shopifyVariantId || "");
  const shopifyStatus = !page.shopifyEnabled || !shopifyConfigured()
    ? "NOT_CONFIGURED"
    : variantIds.every((id) => /^\d{1,20}$/.test(id)) ? "PENDING" : "NOT_MAPPED";
  const actor = { name: `Landing page · ${page.name}`.slice(0, 120) };
  const input = {
    customer: { name: body.customer.name, phoneA: phone },
    location: { wilayaId: String(wilaya._id), commune: body.shipping.commune, address },
    note,
    ...(page.sourceId ? { sourceId: String(page.sourceId) } : {}),
    items: items.map((i) => ({
      business, catalogItemId: String(i.mapping.catalogItemId), unitPrice: i.unitPrice, quantity: i.quantity,
      specifications: i.mapping.label || i.mapping.key,
    })),
    delivery: { type: deliveryType, exchange: false },
    ...(deliveryKnown ? {} : { deliveryCharged: 0 }),
    payment: { method: "COD", amountPaidOnline: 0 },
  };
  const intake = {
    acquisition: {
      channel: "LANDING_PAGE",
      business,
      landingPageId: page._id,
      landingPageName: page.name,
      landingVersion: body.landingVersion || page.landingVersion,
      intakeKey,
      intakeFingerprint: fingerprint,
      receivedAt: new Date(),
      productKeys: items.map((i) => i.mapping.key),
      consent: body.consent,
      attribution,
      matching,
      matchingExpiresAt: matching ? new Date(Date.now() + MATCHING_RETENTION_MS) : undefined,
      tracking: profile
        ? { profileId: profile._id, profileName: profile.name, datasetId: profile.pixelId, rules: page.rules?.length ? page.rules : DEFAULT_CONVERSION_RULES }
        : undefined,
      telegramDestinationIds: page.telegramDestinationIds || [],
    },
    shopify: { status: shopifyStatus, attempts: 0, nextAttemptAt: new Date(), variantIds },
  };
  let order;
  try {
    order = await createOrder(input, actor, { intake });
  } catch (error) {
    if (error.code === 11000) {
      const again = await replay();
      if (again) return again;
    }
    throw error;
  }
  await MetaWorkspace.updateOne(
    { _id: business, "pages._id": page._id },
    { $set: { "pages.$.health.lastOrderAt": new Date() } },
  ).catch(() => {});
  return { order: order.toObject(), created: true };
}

export const intakeReceipt = ({ order, created }) => ({
  reference: order.orderNumber,
  created,
  items: order.productRevenue,
  shipping: order.deliveryCharged,
  total: order.totalOrderValue,
  currency: "DZD",
});

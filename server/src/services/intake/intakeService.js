import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { withOrganization, currentIsLegacy } from "../../core/tenancy/context.js";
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
import { BROWSER_EVENTS, DEFAULT_CONVERSION_RULES } from "../../../../shared/confirmation.js";
import { LandingAdAssociation, MetaAssetGrant } from "../../modules/landing/models.js";
import { LEGACY_ORGANIZATION_ID } from "../../core/tenancy/legacy.js";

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
  return page ? withTrackingWorkspace({ workspace, page }) : null;
}

// The Meta workspace whose tracking profile (dataset) the page uses: its own
// brand's workspace, or another brand's workspace whose dataset is explicitly
// shared with the page's brand (MetaAssetGrant DATASET), in the same
// organization. A revoked grant leaves the page without tracking; it never
// falls back to another dataset.
export async function withTrackingWorkspace(found) {
  const { workspace, page } = found;
  if (!page.profileWorkspaceId || page.profileWorkspaceId === workspace._id) return { ...found, trackingWorkspace: workspace };
  const other = await MetaWorkspace.findById(page.profileWorkspaceId).lean();
  // Unstamped (pre-platform) records belong to the legacy organization.
  const owner = (w) => String(w.organizationId ?? LEGACY_ORGANIZATION_ID);
  const sameOrganization = other && owner(other) === owner(workspace);
  const profile = sameOrganization && other.profiles?.find((p) => String(p._id) === String(page.profileId));
  const granted = profile && await MetaAssetGrant.exists({
    kind: "DATASET",
    profileId: profile._id,
    active: true,
    authorizedBrandCodes: workspaceBrand(workspace),
    ...(workspace.organizationId ? { organizationId: workspace.organizationId } : {}),
  });
  return { ...found, trackingWorkspace: granted ? other : null };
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

// trackingWorkspace: omitted = the page's own workspace; null = the shared
// dataset is no longer authorized (no tracking).
export function trackingProfile(workspace, page, trackingWorkspace = workspace) {
  const profile = trackingWorkspace?.profiles?.find((p) => String(p._id) === String(page.profileId));
  return profile && !profile.disabled ? profile : null;
}

// The dataset an order reports to. A verified session assignment (issued when
// the visitor opened the page) wins over the page's current profile, so a
// profile switch never moves an open checkout to another dataset. It is used
// only while that profile still exists, is enabled and still points to the
// same dataset; otherwise the page's current profile applies.
export function orderTrackingProfile(workspace, page, pinned, trackingWorkspace = workspace) {
  if (pinned) {
    const profile = trackingWorkspace?.profiles?.find((p) => String(p._id) === String(pinned.profileId));
    if (profile && !profile.disabled && String(profile.pixelId) === String(pinned.datasetId)) return profile;
  }
  return trackingProfile(workspace, page, trackingWorkspace);
}

// Public configuration for the page server: only what a browser may see.
export function publicIntakeConfig({ workspace, page, trackingWorkspace }) {
  const profile = trackingProfile(workspace, page, trackingWorkspace);
  return {
    page: { id: String(page._id), name: page.name, url: page.url, landingVersion: page.landingVersion || null },
    pixel: page.enabled && profile?.browserEnabled && /^\d+$/.test(profile.pixelId || "")
      ? { pixelId: profile.pixelId, events: (page.events || []).filter((e) => BROWSER_EVENTS.includes(e)), consentRequired: true }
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
  // Optional when no ordered item is shipped (digital, services, plans).
  shipping: z.object({
    wilayaCode: z.string().trim().regex(/^\d{1,2}$/),
    commune: z.string().trim().min(1).max(150),
    method: z.enum(["home", "desk"]).optional().default("home"),
  }).optional(),
  notes: z.string().trim().max(500).optional().default(""),
  expected: z.object({ items: z.number().finite().min(0).optional() }).optional(),
  consent: z.boolean().optional().default(false),
  attribution: z.object({
    utm_source: short(250), utm_medium: short(250), utm_campaign: short(250), utm_content: short(250), utm_term: short(250),
    fbclid: short(500), campaign_id: z.string().regex(/^\d{1,32}$/).optional().catch(undefined),
    adset_id: z.string().regex(/^\d{1,32}$/).optional().catch(undefined), ad_id: z.string().regex(/^\d{1,32}$/).optional().catch(undefined),
    placement: short(100), lp_variant: short(50),
    fbp: short(200), fbc: short(600), eventSourceUrl: short(2048),
  }).optional().default({}),
  client: z.object({ ip: short(45), userAgent: short(500) }).optional().default({}),
  landingVersion: short(50),
});
// Published version of a studio page, set by the ERP's own page router
// (never by the browser).
const versionOption = z.object({ id: z.string().regex(/^[a-f\d]{24}$/), number: z.number().int().min(1) }).optional();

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
export const itemShips = (business, catalog) =>
  currentIsLegacy() ? business === "LOGIX" : Boolean(catalog?.fulfillment?.requiresShipping);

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

async function createIntakeOrderInOrganization({ workspace, page, trackingWorkspace }, rawBody, idempotencyKey, { pinned, version } = {}) {
  versionOption.parse(version);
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

  // Shipped items need an address, a delivery method and a fee. The legacy
  // workspace records a location on every order (no fee for plans).
  const ships = items.some((i) => itemShips(business, i.catalog));
  const needsLocation = ships || currentIsLegacy();
  let wilaya = null;
  if (needsLocation) {
    if (!body.shipping) throw fieldError({ wilaya: "wilaya", commune: "commune" });
    wilaya = await Wilaya.findOne({ agencyId: body.shipping.wilayaCode.padStart(2, "0"), active: true }).lean();
    if (!wilaya) throw fieldError({ wilaya: "wilaya" });
  }
  const deliveryType = ships && body.shipping.method === "desk" ? "STOP_DESK" : "HOME";
  const agency = ships ? await deliveryAgencyFor(business) : null;
  const rate = agency && await DeliveryRate.findOne({ agencyId: agency._id, wilayaId: wilaya._id, active: true }).lean();
  if (rate && unavailableMethods(rate).includes(body.shipping.method)) throw fieldError({ method: "delivery" });
  const deliveryKnown = !ships || Boolean(rate);
  const address = wilaya ? [body.shipping.commune, wilaya.name].join(", ") : "";
  const note = [
    body.customer.shop && `Shop: ${body.customer.shop}`,
    body.notes,
    !deliveryKnown && "Delivery fee to confirm with the customer.",
  ].filter(Boolean).join("\n");
  const profile = orderTrackingProfile(workspace, page, pinned, trackingWorkspace);
  const matching = matchingFromIntake({
    consent: body.consent, phone, name: body.customer.name, client: body.client,
    fbp: body.attribution.fbp, fbc: body.attribution.fbc,
  });
  const attribution = body.consent
    ? Object.fromEntries(Object.entries(body.attribution).filter(([k, v]) => v && !["fbp", "fbc"].includes(k)))
    : {};
  // Administrative ad-set association at the time of the order, kept apart
  // from the ad set that actually brought the visitor (URL parameters).
  const association = await LandingAdAssociation.findOne({ landingPageId: page._id, active: true }).lean();
  const attributionMatch = attributionMatchFor(body, association);
  const variantIds = items.map((i) => i.mapping.shopifyVariantId || "");
  const shopifyStatus = !page.shopifyEnabled || !shopifyConfigured()
    ? "NOT_CONFIGURED"
    : variantIds.every((id) => /^\d{1,20}$/.test(id)) ? "PENDING" : "NOT_MAPPED";
  const actor = { name: `Landing page · ${page.name}`.slice(0, 120) };
  const input = {
    customer: { name: body.customer.name, phoneA: phone },
    ...(wilaya ? { location: { wilayaId: String(wilaya._id), commune: body.shipping.commune, address } } : {}),
    note,
    ...(page.sourceId ? { sourceId: String(page.sourceId) } : {}),
    items: items.map((i) => ({
      business, catalogItemId: String(i.mapping.catalogItemId), unitPrice: i.unitPrice, quantity: i.quantity,
      specifications: i.mapping.label || i.mapping.key,
    })),
    ...(wilaya ? { delivery: { type: deliveryType, exchange: false } } : {}),
    ...(ships && deliveryKnown ? {} : { deliveryCharged: 0 }),
    payment: { method: "COD", amountPaidOnline: 0 },
  };
  const intake = {
    acquisition: {
      channel: "LANDING_PAGE",
      business,
      landingPageId: page._id,
      landingPageName: page.name,
      landingVersion: version ? `v${version.number}` : body.landingVersion || page.landingVersion,
      ...(version ? { landingVersionId: version.id, landingVersionNumber: version.number } : {}),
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
      adAssociation: association
        ? {
            associationId: association._id, adAccountId: association.adAccountId, campaignId: association.campaignId,
            campaignName: association.campaignName, adSetId: association.adSetId, adSetName: association.adSetName,
          }
        : undefined,
      attributionMatch,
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
    { _id: workspace._id, "pages._id": page._id },
    { $set: { "pages.$.health.lastOrderAt": new Date() } },
  ).catch(() => {});
  return { order: order.toObject(), created: true };
}

// How the visitor's actual ad click relates to the page's configured ad set.
// Only consented attribution is available; without it the source is unknown.
export function attributionMatchFor(body, association) {
  if (!body.consent) return "UNKNOWN";
  const a = body.attribution || {};
  if (a.adset_id) {
    if (!association) return "UNASSOCIATED_AD";
    return a.adset_id === association.adSetId ? "CONFIGURED_AD_SET" : "OTHER_AD_SET";
  }
  if (a.fbclid) return "AD_CLICK_UNKNOWN_AD_SET";
  return "NO_AD_SIGNAL";
}

export const intakeReceipt = ({ order, created }) => ({
  reference: order.orderNumber,
  created,
  items: order.productRevenue,
  shipping: order.deliveryCharged,
  total: order.totalOrderValue,
  currency: "DZD",
});

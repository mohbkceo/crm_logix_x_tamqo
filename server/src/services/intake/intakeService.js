import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { withOrganization } from "../../core/tenancy/context.js";
import { z } from "zod";
import { Order } from "../../models/index.js";
import { MetaSecret, MetaWorkspace, workspaceBrand } from "../../models/meta.js";
import { AppError, assert } from "../../errors.js";
import { encryptCredentials, decryptCredentials } from "../delivery/credentials.js";
import { normalizePhone } from "../../domain/order.js";
import { createOrder } from "../orderService.js";
import { enqueueMilestone, eventIdFor, matchingFromIntake, MATCHING_RETENTION_MS } from "../meta/metaEvents.js";
import { checkExpected, priceRequest } from "./intakePricing.js";
import { intakeBody, schemaProblems, SIGNATURE_WINDOW_S } from "./intakeContract.js";
import { shopifyAvailable } from "../shopify/shopifySync.js";
import { BROWSER_EVENTS, DEFAULT_CONVERSION_RULES } from "../../../../shared/confirmation.js";
import { externalConversionRules, TRACKING_EVENTS } from "../../../../shared/externalLanding.js";
import { LandingAdAssociation, LandingPage, MetaAssetGrant } from "../../modules/landing/models.js";
import { LEGACY_ORGANIZATION_ID } from "../../core/tenancy/legacy.js";

export { deliveryAgencyFor, itemShips, unavailableMethods } from "./intakePricing.js";
export { intakeBody, SIGNATURE_WINDOW_S };

// Server-to-server intake for connected landing pages. The landing page's own
// server signs every request with the page secret issued by the ERP; the
// browser never reaches this API and never chooses prices or Meta events.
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

// Decrypted secret, for the ERP's own signed self-tests only.
export async function intakeSecretOf(pageId) {
  const doc = await MetaSecret.findOne({ _id: String(pageId), kind: "INTAKE_SECRET" }).lean();
  return doc ? decryptCredentials(doc.encrypted).secret : null;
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

// The answer never says which check failed. `reason` is for the page's own
// activity log in the ERP.
const denied = (reason, landingPageId) =>
  Object.assign(new AppError("Integration authentication failed.", 401, "INTAKE_UNAUTHORIZED"), { reason, landingPageId });

// Verifies page id, timestamp freshness and the HMAC over method, path and
// the exact body bytes. CORS and Origin are irrelevant here. Proving who the
// caller is is separate from accepting orders: see requireLiveIntake.
export async function verifyIntake(req) {
  const pageId = String(req.get("X-Logix-Page") || "");
  const timestamp = Number(req.get("X-Logix-Timestamp"));
  const signature = String(req.get("X-Logix-Signature") || "");
  if (!/^[a-f\d]{24}$/i.test(pageId)) throw denied("Missing or malformed X-Logix-Page header.");
  if (!/^[a-f\d]{64}$/i.test(signature)) throw denied("Missing or malformed X-Logix-Signature header.", pageId);
  if (!Number.isInteger(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > SIGNATURE_WINDOW_S)
    throw denied("The timestamp is missing or more than 5 minutes away. Check the server clock (seconds, not milliseconds).", pageId);
  const [found, secretDoc, landing] = await Promise.all([
    findPage(pageId),
    MetaSecret.findOne({ _id: pageId, kind: "INTAKE_SECRET" }).lean(),
    LandingPage.findOne({ _id: pageId, kind: "EXTERNAL" }).lean(),
  ]);
  if (!found || !secretDoc) throw denied("No active secret for this page.", found && pageId);
  const { secret } = decryptCredentials(secretDoc.encrypted);
  const body = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : "";
  const expected = Buffer.from(signIntake(secret, { timestamp, method: req.method, path: req.baseUrl + req.path, body }), "hex");
  const given = Buffer.from(signature, "hex");
  if (given.length !== expected.length || !timingSafeEqual(given, expected))
    throw denied("The signature does not match. Check the secret, the signed path (without query string) and that the exact body bytes are signed.", pageId);
  return withLanding(found, landing);
}
// `landing`: the external page. `external`: its configuration, absent for a
// page still following the contract it was connected with.
export const withLanding = (found, landing) => ({
  ...found,
  landing: landing || null,
  external: landing?.external && !landing.external.adopted ? landing.external : null,
});

export function requireLiveIntake({ page }) {
  if (!page.intakeEnabled) throw new AppError("This landing page connection is disabled.", 403, "INTAKE_DISABLED");
}

// Historical entry point: authenticated and open for orders.
export async function authenticateIntake(req) {
  const found = await verifyIntake(req);
  requireLiveIntake(found);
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

// Published version of a studio page, set by the ERP's own page router
// (never by the browser).
const versionOption = z.object({ id: z.string().regex(/^[a-f\d]{24}$/), number: z.number().int().min(1) }).optional();

const fieldError = (errors, problems) =>
  Object.assign(new AppError("Invalid order request.", 422, "INTAKE_INVALID"), { errors, ...(problems ? { problems } : {}) });
// 422 with one code per field, and messages with paths for external pages.
export const invalidRequest = (problems, detailed = true) =>
  fieldError(Object.fromEntries(problems.map((p) => [p.field, p.code])), detailed ? problems : undefined);
export function parseIntake(schema, value) {
  const result = schema.safeParse(value);
  if (!result.success) throw invalidRequest(schemaProblems(result.error));
  return result.data;
}

// Creates (or returns) the canonical ERP order for one landing-page request.
// Canonical intake entry point: runs inside the organization that owns the
// landing page, resolved from the authenticated page record (never from the
// request body).
export function createIntakeOrder(found, rawBody, idempotencyKey, options) {
  return withOrganization(found.workspace.organizationId, () =>
    createIntakeOrderInOrganization(found, rawBody, idempotencyKey, options),
  );
}

// Customer fields an external page collects: required ones must be present,
// fields that are not collected are ignored.
export function collectFields(external, body) {
  const problems = [];
  const lines = [];
  const values = { shop: body.customer.shop, email: body.customer.email, address: body.shipping?.address, notes: body.notes };
  const kept = {};
  for (const [name, value] of Object.entries(values)) {
    const mode = external ? external.fields?.[name] || "HIDDEN" : name === "email" || name === "address" ? "HIDDEN" : "OPTIONAL";
    if (mode === "HIDDEN") continue;
    kept[name] = value || "";
    if (mode === "REQUIRED" && !value && (name !== "address" || body.shipping))
      problems.push({ field: name, code: name, message: "This field is required.", path: { shop: "customer.shop", email: "customer.email", address: "shipping.address", notes: "notes" }[name] });
  }
  for (const field of external?.fields?.custom || []) {
    const value = body.fields?.[field.key];
    const path = `fields.${field.key}`;
    if (value === undefined || value === "") {
      if (field.required) problems.push({ field: field.key, code: "required", message: `${field.label} is required.`, path });
      continue;
    }
    const valid =
      field.type === "NUMBER" ? Number.isFinite(Number(value)) && value !== true && value !== false
      : field.type === "BOOLEAN" ? typeof value === "boolean"
      : field.type === "SELECT" ? field.options.includes(String(value))
      : typeof value === "string";
    if (!valid) problems.push({ field: field.key, code: "invalid", message: field.type === "SELECT" ? `${field.label}: choose one of ${field.options.join(", ")}.` : `${field.label} is not valid.`, path });
    else lines.push(`${field.label}: ${field.type === "BOOLEAN" ? (value ? "Yes" : "No") : value}`);
  }
  return { problems, kept, lines };
}

// Checks and prices a request. Nothing is written. `intent`: ORDER (cash on
// delivery), LEAD (contact request) or PAID (verified online payment).
export async function prepareIntake(found, body, { intent = "ORDER", honored = null } = {}) {
  const { workspace, page, external } = found;
  let phone = null;
  const phoneProblems = [];
  try {
    phone = normalizePhone(body.customer.phone, found.country);
  } catch (error) {
    phoneProblems.push({ field: "phone", code: "phone", message: error.message, path: "customer.phone" });
  }
  if (!external && phoneProblems.length) throw invalidRequest(phoneProblems, false);
  const plan = await priceRequest({ page, external, business: workspaceBrand(workspace) }, body, { lead: intent === "LEAD", honored });
  const fields = collectFields(external, body);
  const products = plan.problems.filter((p) => ["product", "quantity", "price"].includes(p.field));
  if (!external) {
    if (products.length) throw invalidRequest(products, false);
    checkExpected(plan, { items: body.expected?.items });
    if (plan.problems.length) throw invalidRequest(plan.problems, false);
  } else {
    // Every problem at once, so the form can show them together.
    const problems = [...phoneProblems, ...plan.problems, ...fields.problems];
    if (problems.length) throw invalidRequest(problems);
    checkExpected(plan, body.expected);
  }
  return { plan, phone, fields };
}

const hasConsent = (external, consent) => consent === true || (Boolean(external) && external.tracking?.consentRequired === false && consent !== false);

// The dataset and conversion rules an order reports to, frozen at intake.
export function frozenTracking(found, pinned) {
  const { workspace, page, trackingWorkspace, external } = found;
  if (external && (external.tracking?.choice !== "CONNECTED" || external.tracking.ownership === "EXTERNAL")) return undefined;
  const profile = orderTrackingProfile(workspace, page, pinned, trackingWorkspace);
  if (!profile) return undefined;
  return {
    profileId: profile._id, profileName: profile.name, datasetId: profile.pixelId,
    rules: external
      // Submission events are sent by the server only when the profile
      // sends server events; the browser Pixel uses the same event ID.
      ? externalConversionRules(external.tracking).filter((r) => r.milestone !== "SUBMITTED" || profile.serverEnabled)
      : page.rules?.length ? page.rules : DEFAULT_CONVERSION_RULES,
  };
}

async function createIntakeOrderInOrganization(found, rawBody, idempotencyKey, { pinned, version, intent = "ORDER", key, fingerprintOf, honored, prepared, externalOrder, onCreated } = {}) {
  const { workspace, page, external } = found;
  versionOption.parse(version);
  if (!key)
    assert(/^[a-f\d-]{36}$/i.test(idempotencyKey || ""), "Idempotency-Key must be a UUID.", 400, external ? "INTAKE_KEY_MISSING" : undefined);
  const parsed = prepared ? { success: true, data: rawBody } : intakeBody.safeParse(rawBody);
  if (!parsed.success) throw invalidRequest(schemaProblems(parsed.error), Boolean(external));
  const body = parsed.data;
  const intakeKey = key || `${page._id}:${idempotencyKey.toLowerCase()}`;
  const fingerprint = sha256hex(JSON.stringify(
    fingerprintOf || { items: body.items, customer: body.customer, shipping: body.shipping, notes: body.notes, ...(body.fields ? { fields: body.fields } : {}) },
  ));
  const replay = async () => {
    const existing = await Order.findOne({ "acquisition.intakeKey": intakeKey }).lean();
    if (!existing) return null;
    if (existing.acquisition.intakeFingerprint !== fingerprint)
      throw key
        ? new AppError("This external order was already recorded with different products.", 409, "EXTERNAL_ORDER_CHANGED")
        : new AppError("This request key was used for a different order.", 409, "INTAKE_KEY_REUSED");
    return { order: existing, created: false };
  };
  const previous = await replay();
  if (previous) return previous;

  const business = workspaceBrand(workspace);
  const paid = intent === "PAID";
  const { plan, phone, fields } = await prepareIntake(found, body, { intent, honored });
  const { wilaya, ships } = plan;
  const consent = hasConsent(external, body.consent);
  const reference = external?.pricingOwner === "EXTERNAL" ? plan.lines.filter((l) => l.unitPrice !== l.erpPrice) : [];
  const note = [
    intent === "LEAD" && "Contact request (lead).",
    fields.kept.shop && `Shop: ${fields.kept.shop}`,
    fields.kept.email && `Email: ${fields.kept.email}`,
    ...fields.lines,
    fields.kept.notes,
    ...reference.map((l) => `Website price for ${l.mapping.key}: ${l.unitPrice} (ERP price: ${l.erpPrice}).`),
    plan.physical && !ships && external && "No delivery address: arrange the delivery with the customer.",
    !plan.shippingKnown && "Delivery fee to confirm with the customer.",
  ].filter(Boolean).join("\n").slice(0, 2000);
  const matching = matchingFromIntake({
    consent, phone, name: body.customer.name, client: body.client,
    fbp: body.attribution.fbp, fbc: body.attribution.fbc,
  });
  const attribution = consent
    ? Object.fromEntries(Object.entries(body.attribution).filter(([k, v]) => v && !["fbp", "fbc"].includes(k)))
    : {};
  // Administrative ad-set association at the time of the order, kept apart
  // from the ad set that actually brought the visitor (URL parameters).
  const association = await LandingAdAssociation.findOne({ landingPageId: page._id, active: true }).lean();
  const variantIds = plan.lines.map((i) => i.mapping.shopifyVariantId || "");
  // The Shopify connection creates cash-on-delivery orders only.
  const shopifyStatus = paid || intent === "LEAD" && external || !page.shopifyEnabled || !shopifyAvailable()
    ? "NOT_CONFIGURED"
    : variantIds.every((id) => /^\d{1,20}$/.test(id)) ? "PENDING" : "NOT_MAPPED";
  const actor = { name: `Landing page · ${page.name}`.slice(0, 120) };
  const address = wilaya ? [fields.kept.address, body.shipping.commune, wilaya.name].filter(Boolean).join(", ") : "";
  const desk = ships && external && body.shipping.method === "desk" ? body.desk : null;
  const input = {
    customer: { name: body.customer.name, phoneA: phone },
    ...(wilaya ? { location: { wilayaId: String(wilaya._id), commune: body.shipping.commune, address } } : {}),
    note,
    ...(page.sourceId ? { sourceId: String(page.sourceId) } : {}),
    items: plan.lines.map((i) => ({
      business, catalogItemId: String(i.mapping.catalogItemId), unitPrice: i.unitPrice, quantity: i.quantity,
      specifications: [i.mapping.label || i.mapping.key, i.variant?.name].filter(Boolean).join(" · "),
    })),
    ...(wilaya
      ? { delivery: { type: ships && body.shipping.method === "desk" ? "STOP_DESK" : "HOME", exchange: false, ...(desk ? { pickupHubId: desk.id, pickupHubName: desk.name } : {}) } }
      : {}),
    // The historical path lets the agency rate apply by itself.
    ...(external || !ships || !plan.shippingKnown ? { deliveryCharged: plan.shippingFee } : {}),
    payment: paid ? { method: "ONLINE", amountPaidOnline: plan.total } : { method: "COD", amountPaidOnline: 0 },
  };
  const tracking = frozenTracking(found, pinned);
  const intake = {
    hold: !paid,
    noDelivery: Boolean(external) && !ships && !wilaya,
    // Keep the page's fulfillment choice when the order service reloads the catalog.
    subscriptionShipping: external ? plan.lines.map((line) => ships && line.ships) : undefined,
    currency: external?.currency,
    assignee: external?.confirmationAssignee?.userId ? external.confirmationAssignee : undefined,
    acquisition: {
      channel: paid ? "EXTERNAL_CHECKOUT" : "LANDING_PAGE",
      ...(external ? { intent: intent === "LEAD" ? "LEAD" : "ORDER", currency: external.currency } : {}),
      ...(externalOrder ? { externalOrder } : {}),
      business,
      landingPageId: page._id,
      landingPageName: page.name,
      landingVersion: version ? `v${version.number}` : body.landingVersion || page.landingVersion,
      ...(version ? { landingVersionId: version.id, landingVersionNumber: version.number } : {}),
      intakeKey,
      intakeFingerprint: fingerprint,
      receivedAt: new Date(),
      productKeys: plan.lines.map((i) => i.mapping.key),
      consent,
      attribution,
      matching,
      matchingExpiresAt: matching ? new Date(Date.now() + MATCHING_RETENTION_MS) : undefined,
      tracking,
      telegramDestinationIds: page.telegramDestinationIds || [],
      adAssociation: association
        ? {
            associationId: association._id, adAccountId: association.adAccountId, campaignId: association.campaignId,
            campaignName: association.campaignName, adSetId: association.adSetId, adSetName: association.adSetName,
          }
        : undefined,
      attributionMatch: attributionMatchFor({ consent, attribution: body.attribution }, association),
    },
    shopify: { status: shopifyStatus, attempts: 0, nextAttemptAt: new Date(), variantIds },
  };
  let order;
  try {
    order = await createOrder(input, actor, {
      intake,
      onCreated: async (created, session) => {
        // A submission is a lead, never a purchase. A purchase needs a
        // telephone confirmation or a verified online payment.
        if (external) await enqueueMilestone(created, paid ? "PAYMENT_VERIFIED" : "SUBMITTED", externalOrder?.paidAt || new Date(), session);
        await onCreated?.(created, session);
      },
    });
  } catch (error) {
    if (error.code === 11000) {
      const again = await replay();
      if (again) return again;
    }
    throw error;
  }
  await MetaWorkspace.updateOne(
    { _id: workspace._id, "pages._id": page._id },
    { $set: { "pages.$.health.lastOrderAt": new Date(), ...(paid ? { "pages.$.health.lastSyncAt": new Date() } : {}) } },
  ).catch(() => {});
  return { order: order.toObject(), created: true };
}

// Events the browser Pixel sends for a submitted order, with the event IDs
// the ERP uses, so Meta counts the browser and server copies once.
export const submissionEvents = (found, order) =>
  found.external && order.acquisition?.tracking && order.acquisition.channel === "LANDING_PAGE"
    ? (found.external.tracking.events || [])
        .filter((e) => e.enabled && TRACKING_EVENTS[e.name]?.milestone === "SUBMITTED" && (found.external.tracking.ownership !== "HYBRID" || e.owner === "ERP"))
        .map((e) => ({ name: e.name, eventId: eventIdFor(order, e.name) }))
    : [];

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
  currency: order.acquisition?.currency || "DZD",
});

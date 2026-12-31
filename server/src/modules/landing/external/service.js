import mongoose from "mongoose";
import { z } from "zod";
import { can, P } from "../../../authorization.js";
import { AppError, assert } from "../../../errors.js";
import { scopedKey } from "../../../core/tenancy/context.js";
import { Brand, Membership, Organization } from "../../../core/tenancy/models.js";
import { MetaSecret, MetaWorkspace } from "../../../models/meta.js";
import { Order, OrderSource, Wilaya } from "../../../models/index.js";
import { DeliveryRate } from "../../../models/delivery.js";
import { TelegramSetting } from "../../../models/telegram.js";
import { audit, User } from "../../../models/security.js";
import { catalogFilter, catalogModelFor } from "../../../services/catalogService.js";
import { issueIntakeSecret, withLanding } from "../../../services/intake/intakeService.js";
import { activeVariant, deliveryAgencyFor } from "../../../services/intake/intakePricing.js";
import { shopifyAvailable } from "../../../services/shopify/shopifySync.js";
import { BROWSER_EVENTS } from "../../../../../shared/confirmation.js";
import { LANGUAGES } from "../../../../../shared/landingStudio.js";
import {
  CHECKOUT_OWNERS, connectionStatus, CUSTOM_FIELD_TYPES, DEFAULT_TRACKING_EVENTS, EXTERNAL_OBJECTIVES, FIELD_MODES, FREE_SHIPPING_MODES,
  INTEGRATION_KEY, integrationKey, normalizePageUrl, PRICING_OWNERS, TRACKING_EVENT_NAMES, TRACKING_OWNERS, UNKNOWN_FEE_MODES,
} from "../../../../../shared/externalLanding.js";
import { LandingAdAssociation, LandingPage, MetaAssetGrant } from "../models.js";
import { brandAdAccountFilter, usableDatasets } from "../metaAssets.js";
import { ensureIntegrationRecord, integrationRecord } from "../service.js";
import { apiBaseUrl, apiOrigin, environmentName, loadContext } from "./context.js";
import { checklistOf, healthOf } from "./health.js";

// Administration of external landing pages. The product mapping, order
// intake switch, routing and tracking profile are stored in the page's
// integration record, exactly where every other landing page keeps them.
const oid = z.string().regex(/^[a-f\d]{24}$/i, "Invalid identifier.");
const currencyCode = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "Use a 3-letter currency code.");
const amount = z.number().finite().min(0).max(1e9);
const wilaya = z.string().regex(/^\d{2}$/);

const pageAddress = z.string().trim().max(2048).transform((value, ctx) => {
  const result = normalizePageUrl(value);
  if (result.error) {
    ctx.addIssue({ code: "custom", message: result.error });
    return z.NEVER;
  }
  return result;
});
const general = z.object({
  name: z.string().trim().min(2, "Enter a name.").max(120),
  url: pageAddress,
  description: z.string().trim().max(500).default(""),
  language: z.enum(Object.keys(LANGUAGES)).default("ar-DZ"),
  currency: currencyCode.optional(),
  objective: z.enum(Object.keys(EXTERNAL_OBJECTIVES)).default("PHYSICAL"),
});
export const createBody = general.extend({ brandCode: z.string().trim().toUpperCase().min(2).max(30) });

const productBody = z.object({
  key: z.string().trim().regex(INTEGRATION_KEY, "Use letters, digits, colon or dash in product keys.").optional(),
  catalogItemId: oid,
  variantId: oid.nullable().optional(),
  subscriptionShipping: z.boolean().nullable().optional(),
  label: z.string().trim().max(120).default(""),
  description: z.string().trim().max(500).default(""),
  images: z.array(z.url({ protocol: /^https$/ }).max(500)).max(8).default([]),
  unitPrice: amount.nullable().optional(),
  minQuantity: z.number().int().min(1).max(10000).nullable().optional(),
  maxQuantity: z.number().int().min(1).max(10000).nullable().optional(),
  active: z.boolean().default(true),
  shopifyVariantId: z.string().trim().regex(/^\d{0,20}$/, "Enter the numeric Shopify variant ID.").default(""),
}).refine((p) => (p.minQuantity || 1) <= (p.maxQuantity || 100), "The minimum quantity cannot exceed the maximum.");
const shippingBody = z.object({
  enabled: z.boolean(), home: z.boolean(), desk: z.boolean(),
  wilayas: z.array(wilaya).max(69).transform((v) => [...new Set(v)].sort()),
  overrides: z.array(z.object({ wilayaCode: z.union([wilaya, z.literal("*")]), home: amount.nullable().optional(), desk: amount.nullable().optional() })).max(70),
  free: z.object({ mode: z.enum(Object.keys(FREE_SHIPPING_MODES)), minimum: amount.nullable().optional() }),
  unknownFee: z.enum(Object.keys(UNKNOWN_FEE_MODES)),
}).refine((s) => !s.enabled || s.home || s.desk, "Offer at least one delivery method, or turn shipping off.")
  .refine((s) => s.free.mode !== "MIN_SUBTOTAL" || s.free.minimum > 0, "Enter the amount above which delivery is free.")
  .refine((s) => new Set(s.overrides.map((o) => o.wilayaCode)).size === s.overrides.length, "Each wilaya can have one page fee.");
const mode = z.enum(Object.keys(FIELD_MODES));
const fieldsBody = z.object({
  shop: mode, email: mode, address: mode, notes: mode,
  custom: z.array(z.object({
    key: z.string().trim().regex(/^[a-z][a-z0-9_]{0,39}$/, "Field keys use lowercase letters, digits and underscores."),
    label: z.string().trim().min(1, "Name each additional field.").max(80),
    type: z.enum(Object.keys(CUSTOM_FIELD_TYPES)),
    required: z.boolean().default(false),
    options: z.array(z.string().trim().min(1).max(80)).max(30).default([]),
  }).refine((f) => f.type !== "SELECT" || f.options.length > 1, "A choice field needs at least two options.")).max(10),
}).refine((f) => new Set(f.custom.map((c) => c.key)).size === f.custom.length, "Each additional field needs its own key.");
const commerce = z.object({
  products: z.array(productBody).max(50).optional(),
  checkoutOwner: z.enum(Object.keys(CHECKOUT_OWNERS)).optional(),
  pricingOwner: z.enum(Object.keys(PRICING_OWNERS)).optional(),
  shipping: shippingBody.optional(),
  fields: fieldsBody.optional(),
  routing: z.object({
    sourceId: oid.nullable().optional(),
    assigneeId: oid.nullable().optional(),
    telegramDestinationIds: z.array(z.string().max(40)).max(10).optional(),
    shopifyEnabled: z.boolean().optional(),
  }).optional(),
});
const tracking = z.object({
  choice: z.enum(["CONNECTED", "SKIPPED"]),
  profileId: oid.nullable().optional(),
  profileWorkspaceId: z.string().max(80).nullable().optional(),
  ownership: z.enum(Object.keys(TRACKING_OWNERS)).default("ERP"),
  consentRequired: z.boolean().default(true),
  events: z.array(z.object({ name: z.enum(TRACKING_EVENT_NAMES), enabled: z.boolean(), owner: z.enum(["ERP", "EXTERNAL"]).default("ERP") })).max(TRACKING_EVENT_NAMES.length).optional(),
}).refine((t) => t.choice !== "CONNECTED" || t.profileId, "Choose a Meta connection, or skip this step.");
export const updateBody = z.object({
  version: z.number().int().min(1),
  general: general.partial().optional(),
  commerce: commerce.optional(),
  tracking: tracking.optional(),
  step: z.number().int().min(1).max(4).optional(),
  complete: z.boolean().optional(),
});

async function assertFreeUrl(brandCode, urlKey, exceptId) {
  const taken = await LandingPage.findOne({ brandCode, "external.urlKey": urlKey, ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).select("name").lean();
  if (taken)
    throw Object.assign(new AppError(`This address is already connected as “${taken.name}”.`, 409, "DUPLICATE_URL"), { existingId: String(taken._id) });
}

export async function createExternalPage(body, actor) {
  const brand = await Brand.findOne({ code: body.brandCode, active: true }).lean();
  assert(brand, "Choose an active brand.");
  await assertFreeUrl(body.brandCode, body.url.key);
  const organization = await Organization.findById(brand.organizationId).select("currency").lean();
  const _id = new mongoose.Types.ObjectId();
  const page = new LandingPage({
    _id, kind: "EXTERNAL", brandCode: body.brandCode, name: body.name, language: body.language,
    // Internal identifier only: an external page is never served under /lp.
    slug: `ext-${_id}`,
    sections: [], inputs: [],
    external: {
      url: body.url.url, urlKey: body.url.key, allowedOrigins: [body.url.origin], description: body.description,
      objective: body.objective, currency: body.currency || organization?.currency || "DZD",
      tracking: { choice: "SKIPPED", events: defaultEvents(body.objective) },
      setupStep: 2,
    },
    createdBy: actor, updatedBy: actor,
  });
  await page.save();
  await ensureIntegrationRecord(page);
  await audit(actor, "EXTERNAL_LANDING_CREATED", "LandingPage", page._id, page.brandCode, { url: body.url.url });
  return page;
}
const defaultEvents = (objective) =>
  TRACKING_EVENT_NAMES.map((name) => ({ name, enabled: DEFAULT_TRACKING_EVENTS.includes(name) || (objective === "SUBSCRIPTION" && name === "SubscriptionActivated"), owner: "ERP" }));

export async function loadExternal(page) {
  assert(page.kind === "EXTERNAL", "This is an internal landing page.", 409);
  const integration = await integrationRecord(page);
  assert(integration, "The page's integration record is missing.", 409);
  return integration;
}
const editable = (page) => assert(page.status !== "ARCHIVED", "Restore the page from the archive to edit it.", 409);

export async function updateExternalPage(page, body, actor) {
  editable(page);
  const { workspace, record } = await loadExternal(page);
  const ext = page.external;
  assert(body.version === ext.version, "This page was changed in another window. Reload it and try again.", 409);
  const before = { catalog: record.products.map((p) => p.toObject()) };

  if (body.general) {
    const { url, name, language, ...rest } = body.general;
    if (url && url.key !== ext.urlKey) await assertFreeUrl(page.brandCode, url.key, page._id);
    if (url) {
      ext.set({ url: url.url, urlKey: url.key, allowedOrigins: [url.origin] });
      record.url = url.url;
    }
    if (name) page.name = record.name = name;
    if (language) page.language = language;
    for (const [k, v] of Object.entries(rest)) if (v !== undefined) ext[k] = v;
  }

  if (body.commerce) {
    const { products, routing, ...rest } = body.commerce;
    for (const [k, v] of Object.entries(rest)) if (v !== undefined) ext[k] = v;
    if (products) record.products = await mapProducts(page, products, before.catalog);
    if (routing) await applyRouting(page, record, routing);
  }

  if (body.tracking) await applyTracking(page, workspace, record, body.tracking);

  if (body.step) ext.setupStep = Math.max(ext.setupStep || 1, body.step);
  if (body.complete) {
    assert(record.products.length, "Select at least one product before finishing the setup.");
    ext.setupCompletedAt ??= new Date();
    ext.setupStep = 4;
  }
  assert(!record.intakeEnabled || record.products.some((p) => p.active !== false), "A page that accepts orders needs at least one active product. Pause it first.", 409);
  // From here on the page is managed in Landing Pages.
  record.managedBy = "EXTERNAL";
  ext.adopted = false;
  ext.version++;
  page.updatedBy = actor;
  await mongoose.connection.transaction(async (session) => {
    await page.save({ session });
    await workspace.save({ session });
    await audit(actor, "EXTERNAL_LANDING_SAVED", "LandingPage", page._id, page.brandCode, { sections: ["general", "commerce", "tracking"].filter((k) => body[k]) }, session);
  });
  return page;
}

// A key belongs to a product, not to its name: it is generated once and kept.
async function mapProducts(page, products, previous) {
  const taken = products.map((p) => p.key).filter(Boolean);
  const result = [];
  for (const p of products) {
    const item = await catalogModelFor(page.brandCode).findOne({ _id: p.catalogItemId, ...catalogFilter(page.brandCode) }).lean();
    assert(item, "Choose products of this page's brand.");
    assert(p.subscriptionShipping == null || item.productType === "SUBSCRIPTION", "Only a subscription can override its delivery mode.");
    const variant = p.variantId ? activeVariant(item, p.variantId) : null;
    assert(!p.variantId || variant, `Choose an available variant of ${item.name}.`);
    let key = p.key || previous.find((x) => String(x.catalogItemId) === p.catalogItemId && String(x.variantId || "") === String(p.variantId || "") && !taken.includes(x.key))?.key;
    if (!key) key = integrationKey([item.name, variant?.name].filter(Boolean).join(" "), taken);
    if (!p.key) taken.push(key);
    result.push({
      key, catalogItemId: p.catalogItemId, variantId: p.variantId || undefined, label: p.label, description: p.description,
      subscriptionShipping: p.subscriptionShipping ?? undefined,
      images: p.images.length ? p.images : undefined, unitPrice: p.unitPrice ?? undefined,
      minQuantity: p.minQuantity ?? undefined, maxQuantity: p.maxQuantity ?? undefined, active: p.active, shopifyVariantId: p.shopifyVariantId,
    });
  }
  assert(new Set(result.map((r) => r.key)).size === result.length, "Each product key can be used once.");
  return result;
}

async function applyRouting(page, record, routing) {
  if (routing.sourceId !== undefined) {
    assert(!routing.sourceId || (await OrderSource.exists({ _id: routing.sourceId, active: true })), "Choose an active order source.");
    record.sourceId = routing.sourceId || undefined;
  }
  if (routing.telegramDestinationIds) {
    const telegram = await TelegramSetting.findById(scopedKey("telegram")).select("destinations._id").lean();
    const known = new Set((telegram?.destinations || []).map((d) => String(d._id)));
    assert(routing.telegramDestinationIds.every((d) => known.has(d)), "Choose existing Telegram destinations.");
    record.telegramDestinationIds = routing.telegramDestinationIds;
  }
  if (routing.shopifyEnabled !== undefined) record.shopifyEnabled = routing.shopifyEnabled;
  if (routing.assigneeId !== undefined) {
    if (!routing.assigneeId) page.external.confirmationAssignee = undefined;
    else {
      const member = (await assignees(page.organizationId)).find((m) => String(m._id) === routing.assigneeId);
      assert(member, "Choose an active member of this organization.");
      page.external.confirmationAssignee = { userId: member._id, name: member.name };
    }
  }
}
async function assignees(organizationId) {
  const members = await Membership.find({ organizationId, status: "ACTIVE" }).select("userId").lean();
  return User.find({ _id: { $in: members.map((m) => m.userId) }, status: "ACTIVE" }).select("name").sort({ name: 1 }).lean();
}

async function applyTracking(page, workspace, record, t) {
  const ext = page.external;
  const events = TRACKING_EVENT_NAMES.map((name) => {
    const chosen = t.events?.find((e) => e.name === name) || ext.tracking?.events?.find((e) => e.name === name);
    return { name, enabled: chosen ? chosen.enabled !== false : DEFAULT_TRACKING_EVENTS.includes(name), owner: chosen?.owner || "ERP" };
  });
  if (t.choice === "SKIPPED") {
    ext.tracking = { choice: "SKIPPED", ownership: t.ownership, consentRequired: t.consentRequired, events };
    record.set({ profileId: null, profileWorkspaceId: undefined, enabled: false });
    return;
  }
  const target = t.profileWorkspaceId || workspace._id;
  const dataset = (await usableDatasets(page.brandCode, workspace._id)).find((d) => d.profileId === t.profileId && d.workspaceId === target);
  assert(dataset, "This Meta connection is not authorized for the page's brand.", 403);
  assert(!dataset.disabled, "This Meta connection is disabled.", 409);
  ext.tracking = { choice: "CONNECTED", ownership: t.ownership, consentRequired: t.consentRequired, events };
  const browser = events
    .filter((e) => e.enabled && BROWSER_EVENTS.includes(e.name) && (t.ownership === "ERP" || (t.ownership === "HYBRID" && e.owner === "ERP")))
    .map((e) => e.name);
  // Keeps the historical fields, shown in Settings → Meta Tracking, true.
  record.set({ profileId: t.profileId, profileWorkspaceId: target !== workspace._id ? target : undefined, events: browser, enabled: browser.length > 0 });
}

// ---------------------------------------------------------------------------
// Credentials. The secret is returned once and stored encrypted.

export async function issueSecret(page, actor) {
  editable(page);
  const { workspace, record } = await loadExternal(page);
  const rotated = record.hasIntakeSecret;
  const secret = await issueIntakeSecret(workspace._id, page._id);
  record.hasIntakeSecret = true;
  record.secretRotatedAt = new Date();
  await workspace.save();
  await audit(actor, rotated ? "LANDING_PAGE_SECRET_ROTATED" : "LANDING_PAGE_SECRET_ISSUED", "LandingPage", page._id, page.brandCode, {});
  return secret;
}
export async function revokeSecret(page, actor) {
  const { workspace, record } = await loadExternal(page);
  await MetaSecret.deleteOne({ _id: String(page._id), kind: "INTAKE_SECRET" });
  record.hasIntakeSecret = false;
  record.secretRotatedAt = new Date();
  await workspace.save();
  await audit(actor, "LANDING_PAGE_SECRET_REVOKED", "LandingPage", page._id, page.brandCode, {});
}

// ---------------------------------------------------------------------------
// Order reception

export async function activateExternal(page, actor) {
  editable(page);
  const { workspace, record } = await loadExternal(page);
  const ctx = await contextOf(page, { workspace, record });
  const missing = (await checklistOf(ctx)).filter((c) => c.required && !c.done);
  if (missing.length) throw Object.assign(new AppError(missing.map((c) => c.detail).join(" "), 422, "NOT_READY"), { missing: missing.map((c) => c.key) });
  record.intakeEnabled = true;
  record.managedBy = "EXTERNAL";
  page.status = "PUBLISHED";
  page.external.activatedAt ??= new Date();
  page.external.pausedAt = undefined;
  page.external.adopted = false;
  await commit(page, workspace, actor, "EXTERNAL_LANDING_ACTIVATED");
}
export async function pauseExternal(page, actor) {
  const { workspace, record } = await loadExternal(page);
  assert(record.intakeEnabled, "This page is not accepting orders.", 409);
  record.intakeEnabled = false;
  page.status = "UNPUBLISHED";
  page.external.pausedAt = new Date();
  await commit(page, workspace, actor, "EXTERNAL_LANDING_PAUSED");
}
async function commit(page, workspace, actor, action) {
  page.updatedBy = actor;
  await mongoose.connection.transaction(async (session) => {
    await page.save({ session });
    await workspace.save({ session });
    await audit(actor, action, "LandingPage", page._id, page.brandCode, {}, session);
  });
}
// Orders, attribution and reports stay. The address becomes free for a new
// connection.
export async function archiveExternal(page, actor) {
  editable(page);
  const { workspace, record } = await loadExternal(page);
  record.intakeEnabled = false;
  record.managedBy = "EXTERNAL";
  page.set({ status: "ARCHIVED", archivedAt: new Date() });
  page.external.urlKey = undefined;
  page.external.adopted = false;
  await commit(page, workspace, actor, "LANDING_PAGE_ARCHIVED");
  await LandingAdAssociation.updateOne({ landingPageId: page._id, active: true }, { $set: { active: false, endedAt: new Date(), endedBy: actor } });
}
export async function unarchiveExternal(page, actor) {
  assert(page.status === "ARCHIVED", "The page is not archived.", 409);
  const { workspace } = await loadExternal(page);
  const { key } = normalizePageUrl(page.external.url);
  await assertFreeUrl(page.brandCode, key, page._id);
  page.set({ status: page.external.activatedAt ? "UNPUBLISHED" : "DRAFT", archivedAt: undefined });
  page.external.urlKey = key;
  if (page.external.activatedAt) page.external.pausedAt = new Date();
  await commit(page, workspace, actor, "LANDING_PAGE_UNARCHIVED");
}

// Same configuration at a new address. Secrets, history, statistics and the
// advertising association are not copied, and orders are off.
export async function duplicateExternal(source, { name, url }, actor) {
  const { workspace, record } = await loadExternal(source);
  const address = normalizePageUrl(url || "");
  assert(!address.error, address.error);
  await assertFreeUrl(source.brandCode, address.key);
  const { prompt, ...config } = source.external.toObject();
  const _id = new mongoose.Types.ObjectId();
  const copy = new LandingPage({
    _id, kind: "EXTERNAL", brandCode: source.brandCode, name: name || `${source.name} (copy)`.slice(0, 120), language: source.language,
    slug: `ext-${_id}`, sections: [], inputs: [], duplicatedFrom: source._id, createdBy: actor, updatedBy: actor,
    external: {
      ...config, url: address.url, urlKey: address.key, allowedOrigins: [address.origin], adopted: false, version: 1,
      activatedAt: undefined, pausedAt: undefined,
      prompt: { technology: prompt?.technology, repositoryUrl: prompt?.repositoryUrl, instructions: prompt?.instructions },
    },
  });
  await copy.save();
  await ensureIntegrationRecord(copy);
  const fresh = await MetaWorkspace.findById(workspace._id);
  const r = record.toObject();
  fresh.pages.id(copy._id).set({
    products: r.products, sourceId: r.sourceId, telegramDestinationIds: r.telegramDestinationIds, shopifyEnabled: r.shopifyEnabled,
    profileId: r.profileId, profileWorkspaceId: r.profileWorkspaceId, enabled: r.enabled, events: r.events, rules: r.rules,
  });
  await fresh.save();
  await audit(actor, "LANDING_PAGE_DUPLICATED", "LandingPage", copy._id, copy.brandCode, { from: String(source._id) });
  return copy;
}

// ---------------------------------------------------------------------------
// Views

// The same context the API uses for a signed request of this page.
export async function contextOf(page, integration) {
  const { workspace, record } = integration || (await loadExternal(page));
  const lean = workspace.toObject ? workspace.toObject() : workspace;
  const own = record.toObject ? record.toObject() : record;
  const trackingWorkspace = own.profileWorkspaceId && own.profileWorkspaceId !== lean._id ? await MetaWorkspace.findById(own.profileWorkspaceId).lean() : lean;
  const landing = page.toObject ? page.toObject() : page;
  // An adopted page is documented with the rules it will follow.
  return loadContext(withLanding({ workspace: { ...lean, organizationId: lean.organizationId || landing.organizationId }, page: own, trackingWorkspace }, landing));
}

export async function externalPayload(page, user) {
  const integration = await loadExternal(page);
  const { workspace, record } = integration;
  const ctx = await contextOf(page, integration);
  const landing = page.toObject ? page.toObject() : page;
  const [health, checklist, association] = await Promise.all([
    healthOf(ctx), checklistOf(ctx), LandingAdAssociation.findOne({ landingPageId: page._id, active: true }).lean(),
  ]);
  const { prompt: _prompt, ...external } = landing.external;
  return {
    page: {
      _id: landing._id, kind: "EXTERNAL", name: landing.name, brandCode: landing.brandCode, brandName: ctx.brand.name, language: landing.language,
      status: landing.status, url: landing.external.url, createdAt: landing.createdAt, updatedAt: landing.updatedAt, external: { ...external, currency: ctx.currency },
    },
    organization: { _id: ctx.organization._id, name: ctx.organization.name },
    brand: { _id: ctx.brand._id, code: ctx.brandCode, name: ctx.brand.name },
    connection: {
      status: connectionStatus({ page: landing, record }), origin: apiOrigin(), baseUrl: apiBaseUrl(), apiVersion: "v1", environment: environmentName(),
      hasSecret: Boolean(record.hasIntakeSecret), secretRotatedAt: record.secretRotatedAt || null, health: record.health || {}, live: Boolean(record.intakeEnabled),
    },
    record: {
      products: record.products, sourceId: record.sourceId || null, telegramDestinationIds: record.telegramDestinationIds || [], shopifyEnabled: Boolean(record.shopifyEnabled),
      profileId: record.profileId || null, profileWorkspaceId: record.profileWorkspaceId || workspace._id,
      ownProfile: !record.profileWorkspaceId || record.profileWorkspaceId === workspace._id,
    },
    products: ctx.products, capabilities: ctx.capabilities, health, checklist, association,
    can: { manage: can(user, P.landingPages.manage), publish: can(user, P.landingPages.publish), meta: can(user, P.meta.manage) },
  };
}

// Choices of the wizard, for one brand.
export async function externalOptions(brandCode, organizationId) {
  const workspaceId = scopedKey(brandCode);
  const [items, telegram, sources, members, datasets, adAccounts, agency, wilayas, organization] = await Promise.all([
    catalogModelFor(brandCode).find({ active: true, ...catalogFilter(brandCode) }).sort({ sortOrder: 1, name: 1 }).lean(),
    TelegramSetting.findById(scopedKey("telegram")).select("enabled destinations._id destinations.name destinations.enabled").lean(),
    OrderSource.find({ active: true }).select("name isDefault").sort({ sortOrder: 1, name: 1 }).lean(),
    assignees(organizationId),
    usableDatasets(brandCode, workspaceId),
    MetaAssetGrant.find(brandAdAccountFilter(brandCode)).sort({ name: 1 }).lean(),
    deliveryAgencyFor(brandCode),
    Wilaya.find({ active: true }).select("agencyId name").sort({ agencyId: 1 }).lean(),
    Organization.findById(organizationId).select("name currency legacy").lean(),
  ]);
  const rates = agency ? await DeliveryRate.find({ agencyId: agency._id, active: true }).lean() : [];
  const legacyShips = organization?.legacy ? brandCode === "LOGIX" : null;
  return {
    organization: { _id: organization._id, name: organization.name, currency: organization.currency || "DZD" },
    products: items.map((i) => ({
      _id: i._id, name: i.name, description: i.description || "", sku: i.sku || "", price: i.price, currency: i.currency || "DZD",
      type: i.productType || (i.durationDays ? "SUBSCRIPTION" : "PHYSICAL"),
      requiresShipping: legacyShips ?? Boolean(i.fulfillment?.requiresShipping),
      canOverrideShipping: !organization.legacy && i.productType === "SUBSCRIPTION",
      images: (i.images || []).map((x) => x.url).filter(Boolean),
      variants: (i.variants || []).filter((v) => v.active !== false).map((v) => ({ _id: v._id, name: v.name, price: v.price ?? null })),
    })),
    agency: agency ? { name: agency.name, active: agency.active !== false, pickupOffices: agency.apiProvider === "ABEX" && Boolean(agency.credentialsConfigured) } : null,
    wilayas: wilayas.map((w) => {
      const rate = rates.find((r) => String(r.wilayaId) === String(w._id));
      return { code: w.agencyId, name: w.name, home: rate?.homePrice ?? null, desk: rate?.deskPrice ?? null };
    }),
    telegram: { enabled: Boolean(telegram?.enabled), destinations: (telegram?.destinations || []).map((d) => ({ _id: String(d._id), name: d.name, enabled: d.enabled !== false })) },
    sources, members, datasets, shopifyConfigured: shopifyAvailable(),
    adAccounts: adAccounts.map((g) => ({ _id: g._id, accountId: g.assetId, name: g.name, ownerType: g.ownerType, ownerBrandCode: g.ownerBrandCode, ownerName: g.ownerName })),
  };
}

// Changes made to a page that still belongs to Settings → Meta Tracking.
export async function removeAdopted(pageId, actor) {
  const page = await LandingPage.findOne({ _id: pageId, kind: "EXTERNAL" });
  if (!page) return;
  if (await Order.exists({ "acquisition.landingPageId": page._id })) {
    page.set({ status: "ARCHIVED", archivedAt: new Date(), updatedBy: actor });
    page.external.urlKey = undefined;
    await page.save();
  } else await page.deleteOne();
}

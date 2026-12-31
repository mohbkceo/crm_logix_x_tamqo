import { readFileSync } from "node:fs";
import path from "node:path";
import mongoose from "mongoose";
import { runUnscoped, scopedKey, withOrganization } from "../../core/tenancy/context.js";
import { Brand } from "../../core/tenancy/models.js";
import { LEGACY_ORGANIZATION_ID } from "../../core/tenancy/legacy.js";
import { MetaWorkspace, workspaceBrand } from "../../models/meta.js";
import { OrderSource } from "../../models/index.js";
import { AppError, assert } from "../../errors.js";
import { audit } from "../../models/security.js";
import { resolveCatalogItem } from "../../services/catalogService.js";
import { BUILTIN_PAGES, publicOrigin } from "../../services/landing/builtinPages.js";
import { DEFAULT_CONVERSION_RULES } from "../../../../shared/confirmation.js";
import { normalizePageUrl, TRACKING_EVENT_NAMES } from "../../../../shared/externalLanding.js";
import {
  BrandResource,
  LandingAdAssociation,
  LandingAsset,
  LandingGeneration,
  LandingPage,
  LandingPageVersion,
} from "./models.js";
import { offerPrices } from "./prompt.js";
import { storeImage } from "./assetStore.js";
import { LANGUAGES, RESERVED_SLUGS, SECTIONS, SLUG_PATTERN, sectionByKey } from "../../../../shared/landingStudio.js";

export const studioUrl = (slug) => `${publicOrigin()}/lp/${slug}/`;
export const pageUrl = (page) =>
  page.kind === "EXTERNAL" ? page.external?.url || "" : page.kind === "BUILTIN" ? `${publicOrigin()}/lp/${page.slug}/` : studioUrl(page.slug);
// Meta workspace (integration record holder) of a brand in this organization.
export const integrationWorkspaceId = (brandCode) => scopedKey(brandCode);

export function slugify(value) {
  const slug = String(value || "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50)
    .replace(/-+$/g, "");
  return slug.length >= 3 ? slug : `page-${Math.random().toString(36).slice(2, 8)}`;
}

// Public slugs are unique across the installation (/lp/<slug>/).
export async function assertSlugAvailable(slug, exceptId) {
  assert(SLUG_PATTERN.test(slug), "Use 1–60 lowercase letters, digits and dashes in the page address.");
  assert(!RESERVED_SLUGS.includes(slug) || (exceptId && String(exceptId) === String(builtinIdFor(slug))), "This page address is reserved.", 409);
  const taken = await runUnscoped(() => LandingPage.findOne({ slug }).select("_id").lean());
  assert(!taken || String(taken._id) === String(exceptId), "Another landing page already uses this address.", 409);
}
const builtinIds = new Map();
const builtinIdFor = (slug) => builtinIds.get(slug);

export async function uniqueSlug(base) {
  let slug = base;
  for (let i = 2; i < 200; i++) {
    const taken = RESERVED_SLUGS.includes(slug) || (await runUnscoped(() => LandingPage.exists({ slug })));
    if (!taken) return slug;
    slug = `${base.slice(0, 54)}-${i}`;
  }
  throw new AppError("Choose another page address.", 409);
}

const defaultSections = () =>
  SECTIONS.map((s, i) => ({ key: s.key, enabled: true, order: i, useHeroReference: s.key !== "hero", excludedInputIds: [], localInputs: [] }));

async function catalogItems(brandCode, productIds) {
  const items = [];
  for (const id of productIds || []) {
    const item = await resolveCatalogItem(brandCode, String(id), { message: "Choose active products of this brand." });
    items.push(item);
  }
  return items;
}

// Inputs every new page starts with: the brand name, the brand library and
// the selected products (description and ERP prices). Inherited inputs are
// read live at generation time. Prices go to the offer sections only by
// default; every section can include or exclude any input.
async function inheritedInputs(brandCode, products) {
  const resources = await BrandResource.find({ brandCode, active: true }).sort({ createdAt: 1 }).lean();
  const inputs = [
    { kind: "TEXT", category: "BRAND_INFORMATION", label: "Brand name", source: "BRAND", sourceRef: "brand:name" },
    ...resources.map((r) => ({
      kind: r.kind,
      category: r.category,
      label: r.label,
      source: "BRAND",
      sourceRef: String(r._id),
      ...(r.kind === "IMAGE" ? { assetId: r.assetId } : {}),
    })),
    ...products.map((p) => ({ kind: "TEXT", category: "PRODUCT_DESCRIPTION", label: p.name, source: "PRODUCT", sourceRef: String(p._id) })),
  ];
  if (products.length)
    inputs.push({ kind: "TEXT", category: "PRICING", label: "Prices (from the ERP)", source: "PRODUCT", sourceRef: "offers:pricing" });
  return inputs;
}
const PRICE_SECTIONS = ["offer", "final-cta"];
function applyDefaultExclusions(page) {
  const pricing = page.inputs.find((i) => i.sourceRef === "offers:pricing");
  if (!pricing) return;
  for (const section of page.sections)
    if (!PRICE_SECTIONS.includes(section.key) && !section.excludedInputIds.some((id) => String(id) === String(pricing._id)))
      section.excludedInputIds.push(pricing._id);
}

// Copies catalog photographs as private image inputs (best effort).
async function importProductImages(page, products, actor) {
  for (const product of products)
    for (const image of (product.images || []).slice(0, 3)) {
      if (!/^https:\/\//.test(image.url || "")) continue;
      try {
        const response = await fetch(image.url, { signal: AbortSignal.timeout(10000), redirect: "follow" });
        if (!response.ok) continue;
        const asset = await storeImage(Buffer.from(await response.arrayBuffer()), {
          purpose: "INPUT", landingPageId: page._id, brandCode: page.brandCode, actor, originalName: product.name,
        });
        page.inputs.push({ kind: "IMAGE", category: "PRODUCT_PHOTO", label: `${product.name} photo`, source: "PRODUCT", sourceRef: String(product._id), assetId: asset._id });
      } catch {
        /* a missing catalog photo never blocks page creation */
      }
    }
}

// The page's record in its brand's Meta workspace: order intake, tracking
// profile, events, Telegram, Shopify and conversion rules live there, as for
// every landing page the ERP knew before the studio.
export async function ensureIntegrationRecord(page) {
  const _id = integrationWorkspaceId(page.brandCode);
  await MetaWorkspace.updateOne({ _id }, { $setOnInsert: { profiles: [], pages: [], brandCode: page.brandCode } }, { upsert: true });
  await MetaWorkspace.updateOne(
    { _id, "pages._id": { $ne: page._id } },
    {
      $push: {
        pages: {
          _id: page._id,
          name: page.name,
          url: pageUrl(page),
          managedBy: page.kind === "EXTERNAL" ? "EXTERNAL" : "STUDIO",
          profileId: null,
          enabled: false,
          events: ["PageView", "ViewContent", "InitiateCheckout", "Lead"],
          intakeEnabled: false,
          landingVersion: "",
          products: [],
          telegramDestinationIds: [],
          shopifyEnabled: false,
          rules: DEFAULT_CONVERSION_RULES,
        },
      },
      $inc: { __v: 1 },
    },
  );
}

export async function integrationRecord(page) {
  const workspace = await MetaWorkspace.findOne({ "pages._id": page._id });
  const record = workspace?.pages.id(page._id);
  return record ? { workspace, record } : null;
}

export async function createLandingPage(data, actor) {
  const brand = await Brand.findOne({ code: data.brandCode, active: true }).lean();
  assert(brand, "Choose an active brand.");
  const products = await catalogItems(data.brandCode, data.productIds);
  const slug = data.slug ? data.slug : await uniqueSlug(slugify(data.name));
  await assertSlugAvailable(slug);
  const page = new LandingPage({
    brandCode: data.brandCode,
    name: data.name,
    slug,
    language: data.language || "ar-DZ",
    seo: { title: data.name, description: "" },
    productIds: products.map((p) => p._id),
    inputs: await inheritedInputs(data.brandCode, products),
    sections: defaultSections(),
    checkout: {
      objective: data.objective || "ORDER",
      offers: products.map((p) => ({ key: `item:${p._id}`, label: p.name, catalogItemId: p._id })),
    },
    createdBy: actor,
    updatedBy: actor,
  });
  await importProductImages(page, products, actor);
  applyDefaultExclusions(page);
  await page.save();
  await ensureIntegrationRecord(page);
  await audit(actor, "LANDING_PAGE_CREATED", "LandingPage", page._id, data.brandCode, { slug });
  return page;
}

// A new draft with the same inputs, sections and approved compositions
// (image files are shared; history is not copied). It has its own address,
// integrations and statistics.
export async function duplicateLandingPage(source, { name, slug }, actor) {
  assert(source.kind === "STUDIO", "Built-in pages cannot be duplicated.", 409);
  const newSlug = slug || (await uniqueSlug(slugify(`${source.slug}-copy`)));
  await assertSlugAvailable(newSlug);
  const copy = new LandingPage({
    ...source.toObject(),
    _id: new mongoose.Types.ObjectId(),
    name: name || `${source.name} (copy)`,
    slug: newSlug,
    status: "DRAFT",
    publishedVersionId: undefined,
    publishedVersionNumber: undefined,
    publishedAt: undefined,
    versionCount: 0,
    archivedAt: undefined,
    duplicatedFrom: source._id,
    createdBy: actor,
    updatedBy: actor,
    createdAt: undefined,
    updatedAt: undefined,
    __v: undefined,
  });
  for (const section of copy.sections)
    for (const device of ["DESKTOP", "MOBILE"]) {
      const id = section.approved?.[device];
      if (!id) continue;
      const original = await LandingGeneration.findOne({ _id: id, landingPageId: source._id }).lean();
      if (!original) {
        section.approved[device] = undefined;
        continue;
      }
      const rest = { ...original };
      for (const key of ["_id", "createdAt", "updatedAt", "__v", "organizationId"]) delete rest[key];
      const [clone] = await LandingGeneration.create([{ ...rest, landingPageId: copy._id, copiedFrom: original._id }]);
      section.approved[device] = clone._id;
    }
  await copy.save();
  await ensureIntegrationRecord(copy);
  await audit(actor, "LANDING_PAGE_DUPLICATED", "LandingPage", copy._id, copy.brandCode, { from: String(source._id) });
  return copy;
}

// ---------------------------------------------------------------------------
// Validation and publication

const summary = (g, asset) =>
  g && {
    _id: g._id,
    status: g.status,
    mode: g.mode,
    device: g.device,
    sectionKey: g.sectionKey,
    createdAt: g.createdAt,
    completedAt: g.completedAt,
    error: g.error?.message ? g.error : undefined,
    cost: g.cost,
    usage: g.usage,
    model: g.model,
    quality: g.quality,
    editInstructions: g.editInstructions,
    requestedBy: g.requestedBy?.name,
    asset: asset && { _id: asset._id, url: asset.url, width: asset.width, height: asset.height, variants: asset.variants },
  };

async function approvedGenerations(page) {
  const ids = page.sections.flatMap((s) => [s.approved?.DESKTOP, s.approved?.MOBILE]).filter(Boolean);
  const gens = await LandingGeneration.find({ _id: { $in: ids }, landingPageId: page._id }).lean();
  const assets = await LandingAsset.find({ _id: { $in: gens.map((g) => g.assetId).filter(Boolean) } }).lean();
  return { gens, assets };
}

export async function validatePage(page) {
  const errors = [];
  const warnings = [];
  if (page.kind !== "STUDIO") return { errors, warnings, ready: true };
  const enabled = page.sections.filter((s) => s.enabled);
  if (!enabled.length) errors.push({ code: "NO_SECTIONS", message: "Enable at least one section." });
  const { gens, assets } = await approvedGenerations(page);
  for (const section of enabled)
    for (const device of ["DESKTOP", "MOBILE"]) {
      const g = gens.find((x) => String(x._id) === String(section.approved?.[device]));
      const asset = g && assets.find((a) => String(a._id) === String(g.assetId));
      if (!g || g.status !== "COMPLETED" || !asset)
        errors.push({
          code: "SECTION_NOT_APPROVED",
          section: section.key,
          device,
          message: `${sectionByKey[section.key].label}: approve a ${device.toLowerCase()} composition.`,
        });
    }
  if (!page.checkout?.offers?.length) errors.push({ code: "NO_OFFER", message: "Add at least one product offer to the checkout." });
  const prices = await offerPrices(page);
  for (const p of prices.filter((x) => !x.available))
    errors.push({ code: "OFFER_UNAVAILABLE", message: `Offer "${p.label}": its catalog item is inactive or no longer belongs to this brand.` });
  const keys = (page.checkout?.offers || []).map((o) => o.key);
  if (new Set(keys).size !== keys.length) errors.push({ code: "DUPLICATE_OFFER", message: "Each offer must be unique." });
  // Images that show prices: compare with the ERP prices now.
  const current = new Map(prices.map((p) => [p.key, p.price]));
  for (const g of gens) {
    const stale = (g.manifest?.priceSnapshot || []).filter((p) => current.has(p.key) && current.get(p.key) !== p.price);
    if (stale.length)
      warnings.push({
        code: "OUTDATED_PRICE",
        section: g.sectionKey,
        device: g.device,
        message: `${sectionByKey[g.sectionKey].label} (${g.device.toLowerCase()}) was generated with ${stale.map((p) => `${p.label} at ${p.price}`).join(", ")}; the ERP price is now ${stale.map((p) => current.get(p.key)).join(", ")}. Regenerate or replace the image if it shows the price.`,
      });
  }
  const integration = await integrationRecord(page);
  if (!integration?.record?.sourceId && !(await OrderSource.exists({ isDefault: true, active: true })))
    errors.push({ code: "NO_ORDER_SOURCE", message: "Choose an order source in Integrations, or set a default order source in Settings → General." });
  if (!integration?.record?.profileId)
    warnings.push({ code: "NO_TRACKING", message: "No Meta dataset is connected: the page will work for organic traffic only." });
  const association = await LandingAdAssociation.findOne({ landingPageId: page._id, active: true }).lean();
  if (association?.verification?.state === "MISMATCH")
    warnings.push({ code: "AD_DESTINATION_MISMATCH", message: "No ad of the associated ad set points to this page. Check the ads' destination URLs in Meta." });
  return { errors, warnings, ready: !errors.length };
}

async function snapshotOf(page) {
  const { gens, assets } = await approvedGenerations(page);
  const brand = await Brand.findOne({ code: page.brandCode }).lean();
  const image = (id) => {
    const g = gens.find((x) => String(x._id) === String(id));
    const a = g && assets.find((x) => String(x._id) === String(g.assetId));
    return a && { generationId: String(g._id), assetId: String(a._id), url: a.url, width: a.width, height: a.height, variants: (a.variants || []).map(({ width, height, url }) => ({ width, height, url })) };
  };
  return {
    name: page.name,
    slug: page.slug,
    brand: { code: page.brandCode, name: brand?.name || page.brandCode },
    language: page.language,
    dir: LANGUAGES[page.language]?.dir || "ltr",
    seo: { title: page.seo?.title || page.name, description: page.seo?.description || "" },
    sections: page.sections
      .filter((s) => s.enabled)
      .sort((a, b) => a.order - b.order)
      .map((s) => ({
        key: s.key,
        label: sectionByKey[s.key].label,
        headline: s.headline || "",
        altText: s.altText || "",
        desktop: image(s.approved?.DESKTOP),
        mobile: image(s.approved?.MOBILE),
      })),
    checkout: {
      objective: page.checkout.objective,
      title: page.checkout.title || "",
      subtitle: page.checkout.subtitle || "",
      ctaLabel: page.checkout.ctaLabel || "",
      accentColor: page.checkout.accentColor,
      backgroundColor: page.checkout.backgroundColor,
      offers: page.checkout.offers.map((o) => ({
        key: o.key, label: o.label, description: o.description || "",
        catalogItemId: String(o.catalogItemId), unitPrice: o.unitPrice ?? null, shopifyVariantId: o.shopifyVariantId || "",
      })),
    },
  };
}

// Draft preview: approved compositions, or the latest completed one where
// nothing is approved yet (flagged as not approved).
export async function previewSnapshot(page) {
  const lean = page.toObject ? page.toObject() : page;
  const gens = await LandingGeneration.find({ landingPageId: page._id, status: "COMPLETED" }).sort({ createdAt: -1 }).lean();
  const sections = lean.sections.map((s) => {
    const approved = { ...(s.approved || {}) };
    const unapproved = [];
    for (const device of ["DESKTOP", "MOBILE"])
      if (!approved[device]) {
        const latest = gens.find((g) => g.sectionKey === s.key && g.device === device);
        if (latest) {
          approved[device] = latest._id;
          unapproved.push(device);
        }
      }
    return { ...s, approved, unapproved };
  });
  const snapshot = await snapshotOf({ ...lean, sections });
  snapshot.sections = snapshot.sections.map((s) => ({ ...s, unapproved: sections.find((x) => x.key === s.key)?.unapproved || [] }));
  return snapshot;
}

// Activates the published version on the integration record: the offers it
// sells and open order intake. Done in the same transaction as the version.
async function activate(page, version, session) {
  const integration = await integrationRecord(page);
  assert(integration, "The page's integration record is missing.", 409);
  const { workspace, record } = integration;
  record.set({
    name: page.name,
    url: pageUrl(page),
    landingVersion: `v${version.number}`,
    intakeEnabled: true,
    products: version.snapshot.checkout.offers.map((o) => ({
      key: o.key, label: o.label, catalogItemId: o.catalogItemId, unitPrice: o.unitPrice ?? null, shopifyVariantId: o.shopifyVariantId || "",
    })),
  });
  await workspace.save({ session });
}

export async function publishPage(page, actor) {
  assert(page.kind === "STUDIO", "Built-in pages are always published from the repository.", 409);
  assert(page.status !== "ARCHIVED", "Restore the page from the archive first.", 409);
  const validation = await validatePage(page);
  if (!validation.ready)
    throw Object.assign(new AppError(validation.errors.map((e) => e.message).join(" "), 422, "LANDING_NOT_READY"), { validation });
  const snapshot = await snapshotOf(page);
  let version;
  await mongoose.connection.transaction(async (session) => {
    const number = (page.versionCount || 0) + 1;
    [version] = await LandingPageVersion.create([{ landingPageId: page._id, brandCode: page.brandCode, number, snapshot, publishedBy: actor }], { session });
    page.set({ status: "PUBLISHED", publishedVersionId: version._id, publishedVersionNumber: number, publishedAt: new Date(), versionCount: number, updatedBy: actor });
    await page.save({ session });
    await activate(page, version, session);
    await audit(actor, "LANDING_PAGE_PUBLISHED", "LandingPage", page._id, page.brandCode, { version: number }, session);
  });
  return { version, validation };
}

// Re-publishes an earlier version exactly as it was (a new version number,
// so the history stays linear). The draft is not modified.
export async function restoreVersion(page, versionId, actor) {
  assert(page.kind === "STUDIO" && page.status !== "ARCHIVED", "This page cannot be restored.", 409);
  const previous = await LandingPageVersion.findOne({ _id: versionId, landingPageId: page._id }).lean();
  assert(previous, "Version not found.", 404);
  for (const offer of previous.snapshot.checkout.offers)
    assert(
      await resolveCatalogItem(page.brandCode, offer.catalogItemId, {}).catch(() => null),
      `Offer "${offer.label}" of that version is no longer sold. Update the checkout and publish instead.`,
      409,
    );
  let version;
  await mongoose.connection.transaction(async (session) => {
    const number = (page.versionCount || 0) + 1;
    [version] = await LandingPageVersion.create(
      [{ landingPageId: page._id, brandCode: page.brandCode, number, snapshot: previous.snapshot, publishedBy: actor, restoredFromVersionId: previous._id }],
      { session },
    );
    page.set({ status: "PUBLISHED", publishedVersionId: version._id, publishedVersionNumber: number, publishedAt: new Date(), versionCount: number, updatedBy: actor });
    await page.save({ session });
    await activate(page, version, session);
    await audit(actor, "LANDING_VERSION_RESTORED", "LandingPage", page._id, page.brandCode, { version: number, from: previous.number }, session);
  });
  return version;
}

export async function setIntake(page, open) {
  const integration = await integrationRecord(page);
  if (!integration) return;
  integration.record.intakeEnabled = open;
  await integration.workspace.save();
}

export async function unpublishPage(page, actor) {
  assert(page.kind === "STUDIO", "Turn off intake of built-in pages in Integrations.", 409);
  assert(page.status === "PUBLISHED", "The page is not published.", 409);
  page.set({ status: "UNPUBLISHED", updatedBy: actor });
  await page.save();
  await setIntake(page, false);
  await audit(actor, "LANDING_PAGE_UNPUBLISHED", "LandingPage", page._id, page.brandCode, {});
}

export async function archivePage(page, actor) {
  assert(page.kind === "STUDIO", "Built-in pages cannot be archived.", 409);
  if (page.status === "PUBLISHED") await setIntake(page, false);
  page.set({ status: "ARCHIVED", archivedAt: new Date(), updatedBy: actor });
  await page.save();
  await LandingAdAssociation.updateOne({ landingPageId: page._id, active: true }, { $set: { active: false, endedAt: new Date(), endedBy: actor } });
  await audit(actor, "LANDING_PAGE_ARCHIVED", "LandingPage", page._id, page.brandCode, {});
}

export async function unarchivePage(page, actor) {
  assert(page.status === "ARCHIVED", "The page is not archived.", 409);
  page.set({ status: page.publishedVersionId ? "UNPUBLISHED" : "DRAFT", archivedAt: undefined, updatedBy: actor });
  await page.save();
  await audit(actor, "LANDING_PAGE_UNARCHIVED", "LandingPage", page._id, page.brandCode, {});
}

// ---------------------------------------------------------------------------
// Editor view

export async function generationOverview(page) {
  const gens = await LandingGeneration.find({ landingPageId: page._id }).sort({ createdAt: -1 }).limit(400).lean();
  const assets = await LandingAsset.find({ _id: { $in: gens.map((g) => g.assetId).filter(Boolean) } }).lean();
  const assetOf = (g) => assets.find((a) => String(a._id) === String(g.assetId));
  const sections = {};
  for (const section of page.sections) {
    sections[section.key] = {};
    for (const device of ["DESKTOP", "MOBILE"]) {
      const own = gens.filter((g) => g.sectionKey === section.key && g.device === device);
      const approved = own.find((g) => String(g._id) === String(section.approved?.[device]));
      sections[section.key][device] = {
        approved: summary(approved, approved && assetOf(approved)),
        latest: summary(own[0], own[0] && assetOf(own[0])),
        running: summary(own.find((g) => ["PENDING", "GENERATING"].includes(g.status))),
        count: own.length,
      };
    }
  }
  return { sections, running: gens.filter((g) => ["PENDING", "GENERATING"].includes(g.status)).length };
}

export async function generationHistory(page, sectionKey, device) {
  const filter = { landingPageId: page._id, sectionKey, ...(device ? { device } : {}) };
  const gens = await LandingGeneration.find(filter).sort({ createdAt: -1 }).limit(60).lean();
  const assets = await LandingAsset.find({ _id: { $in: gens.map((g) => g.assetId).filter(Boolean) } }).lean();
  return gens.map((g) => ({
    ...summary(g, assets.find((a) => String(a._id) === String(g.assetId))),
    manifest: g.manifest,
    prompt: g.prompt,
    approved: String(page.sections.find((s) => s.key === sectionKey)?.approved?.[g.device]) === String(g._id),
  }));
}

export async function inputAssets(page) {
  const ids = [...page.inputs, ...page.sections.flatMap((s) => s.localInputs)].map((i) => i.assetId).filter(Boolean);
  const assets = await LandingAsset.find({ _id: { $in: ids } }).select("url width height originalName").lean();
  return Object.fromEntries(assets.map((a) => [String(a._id), a]));
}

// ---------------------------------------------------------------------------
// Built-in pages (landing-pages/<key>, e.g. /lp/nfc-plaques/)

function builtinSections(def) {
  try {
    const read = (file) => JSON.parse(readFileSync(path.join(def.config, file), "utf8"));
    const { campaign } = read("copy.json");
    const media = read("media.json");
    return campaign.map((c) => ({
      key: c.id,
      label: c.id.replace(/^\d+-/, "").replace(/-/g, " "),
      headline: (c.heading || []).join(" "),
      altText: c.alt,
      desktop: { url: `/lp/${def.key}/landing/desktop/${c.id}-1280.webp`, width: media[c.id]?.desktop?.[0], height: media[c.id]?.desktop?.[1] },
      mobile: { url: `/lp/${def.key}/landing/mobile/${c.id}-800.webp`, width: media[c.id]?.mobile?.[0], height: media[c.id]?.mobile?.[1] },
    }));
  } catch {
    return [];
  }
}
export const builtinDefinition = (page) => (page.kind === "BUILTIN" ? BUILTIN_PAGES[page.builtinKey] : null);
export const builtinSectionsOf = (page) => {
  const def = builtinDefinition(page);
  return def ? builtinSections(def) : [];
};

// Registers built-in pages as landing pages of their brand, with the same
// identifier as their integration record. Nothing about the page changes:
// its URL, assets, checkout, tracking and history stay as they are.
export async function ensureLandingRegistry() {
  for (const def of Object.values(BUILTIN_PAGES)) {
    const workspace = await MetaWorkspace.findById(def.business).lean();
    const record = workspace?.pages?.find((p) => p.builtinKey === def.key);
    if (!record) continue;
    builtinIds.set(def.key, String(record._id));
    await withOrganization(workspace.organizationId ?? LEGACY_ORGANIZATION_ID, () =>
      LandingPage.updateOne(
        { _id: record._id },
        {
          $setOnInsert: {
            brandCode: def.business,
            name: record.name || def.name,
            slug: def.key,
            kind: "BUILTIN",
            builtinKey: def.key,
            status: "PUBLISHED",
            language: "ar-DZ",
            seo: { title: def.name, description: "" },
            sections: [],
            inputs: [],
            checkout: { objective: "ORDER", offers: [] },
            versionCount: 0,
          },
        },
        { upsert: true },
      ),
    );
  }
  await adoptIntegrations();
}

// Pages connected in Settings → Meta Tracking before external landing pages
// existed. Each one is listed in Landing Pages under the identifier it always
// had, so its secret, products, orders and statistics stay attached. The
// connected website keeps its contract until the page is edited there.
export async function adoptIntegrationRecord(workspace, record) {
  if (record.builtinKey || record.managedBy) return;
  const address = normalizePageUrl(record.url);
  const rules = record.rules?.length ? record.rules : DEFAULT_CONVERSION_RULES;
  const enabled = new Set([...(record.enabled ? record.events || [] : []), ...rules.filter((x) => x.enabled).map((x) => x.eventName)]);
  const connected = Boolean(record.profileId);
  const live = { name: record.name || "Landing page", "external.url": address.url || record.url || "", "external.tracking.choice": connected ? "CONNECTED" : "SKIPPED" };
  const insert = (urlKey) =>
    LandingPage.updateOne(
      { _id: record._id },
      {
        $setOnInsert: {
          brandCode: workspaceBrand(workspace), name: live.name, slug: `ext-${record._id}`, kind: "EXTERNAL",
          status: record.intakeEnabled ? "PUBLISHED" : "DRAFT", language: "ar-DZ", sections: [], inputs: [], versionCount: 0,
          external: {
            url: live["external.url"], ...(urlKey ? { urlKey } : {}), allowedOrigins: address.origin ? [address.origin] : [],
            objective: "PHYSICAL", currency: "DZD", checkoutOwner: "ERP", pricingOwner: "ERP",
            shipping: { enabled: true, home: true, desk: true, wilayas: [], overrides: [], free: { mode: "NONE" }, unknownFee: "CONFIRM" },
            fields: { shop: "OPTIONAL", email: "HIDDEN", address: "HIDDEN", notes: "OPTIONAL", custom: [] },
            tracking: { choice: live["external.tracking.choice"], ownership: "ERP", consentRequired: true, events: TRACKING_EVENT_NAMES.map((name) => ({ name, enabled: enabled.has(name), owner: "ERP" })) },
            prompt: {}, adopted: true, version: 1, setupStep: 4, setupCompletedAt: new Date(), ...(record.intakeEnabled ? { activatedAt: new Date() } : {}),
          },
        },
      },
      { upsert: true },
    );
  await withOrganization(workspace.organizationId ?? LEGACY_ORGANIZATION_ID, async () => {
    try {
      await insert(address.key);
    } catch (error) {
      if (error.code !== 11000) throw error;
      await insert(null);
    }
    // Later changes made in Settings → Meta Tracking.
    await LandingPage.updateOne(
      { _id: record._id, "external.adopted": true },
      { $set: { ...live, status: record.intakeEnabled ? "PUBLISHED" : "DRAFT" } },
      { timestamps: false },
    );
  });
}
async function adoptIntegrations() {
  const workspaces = await MetaWorkspace.find({ "pages.0": { $exists: true } }).lean();
  for (const workspace of workspaces)
    for (const record of workspace.pages) await adoptIntegrationRecord(workspace, record);
}

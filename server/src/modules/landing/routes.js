import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import mongoose from "mongoose";
import { P, can, hasBusinessAccess, organizationBrands, requireBusinesses } from "../../authorization.js";
import { AppError, assert } from "../../errors.js";
import { audit } from "../../models/security.js";
import { scopedKey } from "../../core/tenancy/context.js";
import { Brand } from "../../core/tenancy/models.js";
import { OrderSource, Order } from "../../models/index.js";
import { TelegramSetting } from "../../models/telegram.js";
import { reportingRange } from "../../domain/period.js";
import { listCatalog, catalogModelFor, catalogFilter } from "../../services/catalogService.js";
import { shopifyConfigured } from "../../services/shopify/shopifySync.js";
import { BUILTIN_PAGES } from "../../services/landing/builtinPages.js";
import { BROWSER_EVENTS, CONVERSION_MILESTONES, DEFAULT_CONVERSION_RULES, validateConversionRules } from "../../../../shared/confirmation.js";
import {
  CHECKOUT_OBJECTIVES,
  DEVICE_KEYS,
  IMAGE_CATEGORIES,
  LANGUAGES,
  SECTION_KEYS,
  SECTIONS,
  TEXT_CATEGORIES,
} from "../../../../shared/landingStudio.js";
import { BrandAiConfig } from "../ai/models.js";
import { estimateCost } from "../ai/pricing.js";
import {
  BrandResource,
  LandingAdAssociation,
  LandingAsset,
  LandingGeneration,
  LandingPage,
  LandingPageVersion,
  MetaAssetGrant,
} from "./models.js";
import { readAsset, storeImage } from "./assetStore.js";
import {
  archivePage,
  assertSlugAvailable,
  builtinSectionsOf,
  createLandingPage,
  duplicateLandingPage,
  generationHistory,
  generationOverview,
  inputAssets,
  integrationRecord,
  pageUrl,
  publishPage,
  restoreVersion,
  unarchivePage,
  unpublishPage,
  validatePage,
} from "./service.js";
import { enqueueEdit, enqueueGenerations, previewRequest, retryGeneration, uploadComposition } from "./generation.js";
import {
  associateAdSet,
  brandAdAccountFilter,
  endAssociation,
  listAdSets,
  listCampaigns,
  usableAdAccount,
  usableDatasets,
  verifyAssociation,
} from "./metaAssets.js";
import { performanceFor } from "./performance.js";
import { previewToken } from "./publicRoutes.js";
import { externalRoutes } from "./external/routes.js";
import { archiveExternal, duplicateExternal, externalPayload, unarchiveExternal } from "./external/service.js";
import { clearContextCache } from "./external/api.js";
import { CONNECTION_STATUSES, connectionStatus } from "../../../../shared/externalLanding.js";
import { MetaWorkspace } from "../../models/meta.js";

export const landingPageRoutes = Router();

const id = z.string().regex(/^[a-f\d]{24}$/i, "Invalid identifier.");
const VIEW = [P.landingPages.view, P.landingPages.manage, P.landingPages.publish, P.meta.manage];
const may = (req, permissions) => permissions.some((p) => can(req.user, p));
const requireView = (req) => assert(may(req, VIEW), "Permission denied", 403);
const requireManage = (req) => assert(can(req.user, P.landingPages.manage), "You can view landing pages but not edit them.", 403);
const requirePublish = (req) => assert(can(req.user, P.landingPages.publish), "Publishing requires the landing page publish permission.", 403);
const brands = (req) => organizationBrands(req.user).filter((b) => hasBusinessAccess(req.user, b));

landingPageRoutes.use((req, res, next) => {
  requireView(req);
  res.set("Cache-Control", "no-store");
  next();
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024, files: 1, fields: 6 },
  fileFilter: (_req, file, cb) => cb(null, ["image/jpeg", "image/png", "image/webp"].includes(file.mimetype)),
}).single("image");
const multipart = (req, res, next) =>
  upload(req, res, (error) => next(error ? new AppError("Upload a JPEG, PNG or WebP image of 12 MB or less.", 400, "INVALID_UPLOAD") : undefined));

async function loadPage(req, { lean = false } = {}) {
  const query = LandingPage.findById(id.parse(req.params.id));
  const page = lean ? await query.lean() : await query;
  assert(page, "Landing page not found.", 404);
  requireBusinesses(req.user, [page.brandCode]);
  return page;
}
const editable = (page) => assert(page.status !== "ARCHIVED", "Restore the page from the archive to edit it.", 409);
const studioOnly = (page) => assert(page.kind === "STUDIO", "Built-in pages keep their repository design; edit their checkout and integrations only.", 409);

landingPageRoutes.use(externalRoutes);
// The editor of internal pages (design, publication, checkout) does not apply
// to a page hosted elsewhere.
const INTERNAL_ONLY = /^\/([a-f\d]{24})\/(settings|inputs|sections|checkout|generate|generations|validation|publish|unpublish|versions|preview-token|integrations)(\/|$)/i;
landingPageRoutes.use(async (req, _res, next) => {
  const match = INTERNAL_ONLY.exec(req.path);
  if (match && (await LandingPage.exists({ _id: match[1], kind: "EXTERNAL" })))
    throw new AppError("This page is hosted outside the ERP. Use its integration settings.", 409, "EXTERNAL_PAGE");
  next();
});

// ---------------------------------------------------------------------------
// Collection

const listQuery = z.object({
  brand: z.string().max(30).optional(),
  status: z.enum(["DRAFT", "PUBLISHED", "UNPUBLISHED", "ARCHIVED", "ALL"]).optional(),
  period: z.string().max(20).optional(),
  start: z.string().max(10).optional(),
  end: z.string().max(10).optional(),
  kind: z.enum(["ALL", "INTERNAL", "STUDIO", "BUILTIN", "EXTERNAL"]).optional(),
  health: z.enum(Object.keys(CONNECTION_STATUSES)).optional(),
});
const kindFilter = (kind) => (!kind || kind === "ALL" ? {} : kind === "INTERNAL" ? { kind: { $ne: "EXTERNAL" } } : { kind });
// Integration records of the listed external pages.
async function externalRecords(pages) {
  const ids = pages.filter((p) => p.kind === "EXTERNAL").map((p) => p._id);
  if (!ids.length) return {};
  const workspaces = await MetaWorkspace.find({ "pages._id": { $in: ids } }).select("pages").lean();
  return Object.fromEntries(workspaces.flatMap((w) => w.pages).map((p) => [String(p._id), p]));
}

landingPageRoutes.get("/", async (req, res) => {
  const q = listQuery.parse(req.query);
  const allowed = brands(req);
  const brandFilter = q.brand && q.brand !== "ALL" ? (requireBusinesses(req.user, [q.brand]), [q.brand]) : allowed;
  const status = !q.status ? { status: { $ne: "ARCHIVED" } } : q.status === "ALL" ? {} : { status: q.status };
  let pages = await LandingPage.find({ brandCode: { $in: brandFilter }, ...status, ...kindFilter(q.kind) })
    .select("external.url external.objective external.adopted external.setupCompletedAt external.pausedAt brandCode name slug kind status language productIds checkout.offers checkout.objective publishedVersionNumber publishedAt updatedAt createdAt sections.enabled")
    .sort({ updatedAt: -1 })
    .lean();
  const records = await externalRecords(pages);
  const connection = (p) => (p.kind === "EXTERNAL" ? connectionStatus({ page: p, record: records[String(p._id)] }) : null);
  if (q.health) pages = pages.filter((p) => connection(p) === q.health);
  const period = reportingRange({ period: q.period || "30d", start: q.start, end: q.end });
  const [performance, associations, running] = await Promise.all([
    performanceFor(pages, period, { includeSpend: false }),
    LandingAdAssociation.find({ landingPageId: { $in: pages.map((p) => p._id) }, active: true }).lean(),
    LandingGeneration.aggregate([
      { $match: { landingPageId: { $in: pages.map((p) => p._id) }, status: { $in: ["PENDING", "GENERATING"] } } },
      { $group: { _id: "$landingPageId", count: { $sum: 1 } } },
    ]),
  ]);
  const productNames = await productNameMap(pages, Object.values(records).flatMap((r) => r?.products || []));
  res.json({
    period: { start: period.start, end: period.end },
    items: pages.map((p) => ({
      _id: p._id,
      brandCode: p.brandCode,
      name: p.name,
      slug: p.slug,
      kind: p.kind,
      status: p.status,
      url: pageUrl(p),
      objective: p.external?.objective || p.checkout?.objective,
      connection: connection(p),
      lastRequestAt: records[String(p._id)]?.health?.lastRequestAt || null,
      products: (records[String(p._id)]?.products?.map((m) => ({ label: m.label || productNames[String(m.catalogItemId)] || m.key })) || p.checkout?.offers || []).map((o) => o.label).filter(Boolean).slice(0, 4).join(", ") || (p.productIds || []).map((x) => productNames[String(x)]).filter(Boolean).join(", "),
      version: p.publishedVersionNumber || null,
      publishedAt: p.publishedAt || null,
      updatedAt: p.updatedAt,
      association: associations.find((a) => String(a.landingPageId) === String(p._id)) || null,
      generating: running.find((r) => String(r._id) === String(p._id))?.count || 0,
      performance: performance[String(p._id)],
    })),
    can: { manage: can(req.user, P.landingPages.manage), publish: can(req.user, P.landingPages.publish) },
  });
});

async function productNameMap(pages, mappings = []) {
  const ids = [...new Set([...pages.flatMap((p) => p.productIds || []), ...mappings.map((m) => m.catalogItemId)].filter(Boolean).map(String))];
  if (!ids.length) return {};
  const items = await listCatalog({ includeInactive: true });
  return Object.fromEntries(items.filter((i) => ids.includes(String(i._id))).map((i) => [String(i._id), i.name]));
}

landingPageRoutes.get("/options", async (req, res) => {
  const allowed = brands(req);
  const [brandDocs, catalog, ai] = await Promise.all([
    Brand.find({ code: { $in: allowed }, active: true }).sort({ sortOrder: 1, name: 1 }).lean(),
    listCatalog(),
    BrandAiConfig.find({ brandCode: { $in: allowed } }).lean(),
  ]);
  res.json({
    brands: (brandDocs.length ? brandDocs : allowed.map((code) => ({ code, name: code }))).map((b) => {
      const config = ai.find((c) => c.brandCode === b.code);
      return {
        code: b.code,
        name: b.name,
        color: b.color,
        ai: { configured: Boolean(config?.hasKey), status: config?.health?.status || "UNVERIFIED", model: config?.model || null, quality: config?.quality || null },
      };
    }),
    products: catalog.filter((i) => allowed.includes(i.brandCode)).map((i) => ({ _id: i._id, brandCode: i.brandCode, name: i.name, price: i.price, productType: i.productType, requiresShipping: i.fulfillment?.requiresShipping })),
    sections: SECTIONS,
    languages: LANGUAGES,
    objectives: CHECKOUT_OBJECTIVES,
    textCategories: TEXT_CATEGORIES,
    imageCategories: IMAGE_CATEGORIES,
    can: { manage: can(req.user, P.landingPages.manage), publish: can(req.user, P.landingPages.publish), ai: can(req.user, P.ai.manage), meta: can(req.user, P.meta.manage) },
  });
});

const createBody = z.object({
  brandCode: z.string().trim().toUpperCase().min(2).max(30),
  name: z.string().trim().min(2).max(120),
  slug: z.string().trim().toLowerCase().max(60).optional().or(z.literal("")).transform((v) => v || undefined),
  productIds: z.array(id).max(20).default([]),
  language: z.enum(Object.keys(LANGUAGES)).default("ar-DZ"),
  objective: z.enum(Object.keys(CHECKOUT_OBJECTIVES)).default("ORDER"),
});
landingPageRoutes.post("/", async (req, res) => {
  requireManage(req);
  const body = createBody.parse(req.body);
  requireBusinesses(req.user, [body.brandCode]);
  const page = await createLandingPage(body, req.actor);
  res.status(201).json({ _id: page._id, slug: page.slug });
});

landingPageRoutes.get("/performance", async (req, res) => {
  const q = listQuery.parse(req.query);
  const allowed = q.brand && q.brand !== "ALL" ? (requireBusinesses(req.user, [q.brand]), [q.brand]) : brands(req);
  const pages = await LandingPage.find({ brandCode: { $in: allowed }, status: { $ne: "ARCHIVED" }, ...kindFilter(q.kind) }).select("external.url brandCode name slug kind status productIds checkout.offers").lean();
  const period = reportingRange({ period: q.period || "30d", start: q.start, end: q.end });
  const [performance, records] = await Promise.all([performanceFor(pages, period), externalRecords(pages)]);
  res.json({
    period: { start: period.start, end: period.end },
    rows: pages.map((p) => ({ _id: p._id, name: p.name, kind: p.kind, brandCode: p.brandCode, status: p.status, url: pageUrl(p), products: (records[String(p._id)]?.products || p.checkout?.offers || []).map((o) => o.label || o.key).join(", "), ...performance[String(p._id)] })),
    notes: {
      visits: "Page loads served by the ERP, crawlers excluded, no cookies. External pages report their own visits; “—” means the website does not report them.",
      spend: "Spend comes from Meta at ad level: an ad counts for the page its destination URL points to. Spend of ads without a readable destination is shown as unattributed and is never split between pages.",
      revenue: "Delivered product revenue after refunds. Orders paid online on an external website count once, when they are paid. Confirmed value is the order value confirmed by phone.",
    },
  });
});

// ---------------------------------------------------------------------------
// Brand library (inherited by new pages)

const resourceBody = z.object({
  brandCode: z.string().trim().toUpperCase().min(2).max(30),
  label: z.string().trim().min(1).max(120),
  category: z.string().trim().max(40).default("OTHER"),
  text: z.string().trim().max(4000).default(""),
});
landingPageRoutes.get("/brand-resources", async (req, res) => {
  const brand = String(req.query.brand || "").toUpperCase();
  requireBusinesses(req.user, [brand]);
  const items = await BrandResource.find({ brandCode: brand, active: true }).sort({ createdAt: 1 }).lean();
  const assets = await LandingAsset.find({ _id: { $in: items.map((i) => i.assetId).filter(Boolean) } }).select("url width height").lean();
  res.json(items.map((i) => ({ ...i, asset: assets.find((a) => String(a._id) === String(i.assetId)) || null })));
});
landingPageRoutes.post("/brand-resources", async (req, res) => {
  requireManage(req);
  const body = resourceBody.parse(req.body);
  requireBusinesses(req.user, [body.brandCode]);
  assert(TEXT_CATEGORIES[body.category], "Choose a text category.");
  assert(body.text, "Enter the text.");
  const doc = await BrandResource.create({ ...body, kind: "TEXT", createdBy: req.actor });
  res.status(201).json(doc);
});
landingPageRoutes.post("/brand-resources/image", multipart, async (req, res) => {
  requireManage(req);
  const body = resourceBody.omit({ text: true }).parse(req.body);
  requireBusinesses(req.user, [body.brandCode]);
  assert(IMAGE_CATEGORIES[body.category], "Choose an image category.");
  const asset = await storeImage(req.file?.buffer, { purpose: "BRAND", brandCode: body.brandCode, actor: req.actor, originalName: req.file?.originalname });
  const doc = await BrandResource.create({ ...body, kind: "IMAGE", assetId: asset._id, createdBy: req.actor });
  res.status(201).json(doc);
});
landingPageRoutes.delete("/brand-resources/:resourceId", async (req, res) => {
  requireManage(req);
  const doc = await BrandResource.findById(id.parse(req.params.resourceId));
  assert(doc, "Resource not found.", 404);
  requireBusinesses(req.user, [doc.brandCode]);
  doc.active = false;
  await doc.save();
  res.status(204).end();
});

// Private images (inputs, brand library) for authenticated members only.
landingPageRoutes.get("/assets/:assetId", async (req, res) => {
  const asset = await LandingAsset.findById(id.parse(req.params.assetId)).lean();
  assert(asset, "Image not found.", 404);
  if (asset.brandCode) requireBusinesses(req.user, [asset.brandCode]);
  const data = await readAsset(asset);
  res.set("Cache-Control", "private, max-age=3600");
  res.type(asset.mime || "image/webp").send(data);
});

// ---------------------------------------------------------------------------
// Meta asset discovery for associations

landingPageRoutes.get("/meta/ad-accounts", async (req, res) => {
  const brand = String(req.query.brand || "").toUpperCase();
  requireBusinesses(req.user, [brand]);
  const grants = await MetaAssetGrant.find(brandAdAccountFilter(brand)).sort({ name: 1 }).lean();
  res.json(grants.map((g) => ({ _id: g._id, accountId: g.assetId, name: g.name, ownerType: g.ownerType, ownerBrandCode: g.ownerBrandCode, ownerName: g.ownerName })));
});
landingPageRoutes.get("/meta/campaigns", async (req, res) => {
  const brand = String(req.query.brand || "").toUpperCase();
  requireBusinesses(req.user, [brand]);
  res.json(await listCampaigns(await usableAdAccount(id.parse(req.query.grantId), brand)));
});
landingPageRoutes.get("/meta/adsets", async (req, res) => {
  const brand = String(req.query.brand || "").toUpperCase();
  requireBusinesses(req.user, [brand]);
  res.json(await listAdSets(await usableAdAccount(id.parse(req.query.grantId), brand), String(req.query.campaignId || "")));
});

// ---------------------------------------------------------------------------
// One page

async function editorPayload(req, page) {
  const lean = page.toObject ? page.toObject() : page;
  const [overview, assets, validation, versions, ai, integration, association, brand] = await Promise.all([
    generationOverview(page),
    inputAssets(page),
    validatePage(page),
    LandingPageVersion.find({ landingPageId: page._id }).select("number publishedAt publishedBy restoredFromVersionId").sort({ number: -1 }).limit(30).lean(),
    BrandAiConfig.findOne({ brandCode: page.brandCode }).lean(),
    integrationRecord(page),
    LandingAdAssociation.findOne({ landingPageId: page._id, active: true }).lean(),
    Brand.findOne({ code: page.brandCode }).select("name color").lean(),
  ]);
  const withAsset = (input) => ({ ...input, asset: input.assetId ? assets[String(input.assetId)] || null : null });
  const record = integration?.record;
  return {
    page: {
      ...lean,
      inputs: lean.inputs.map(withAsset),
      sections: [...lean.sections].sort((a, b) => a.order - b.order).map((s) => ({ ...s, localInputs: s.localInputs.map(withAsset) })),
      url: pageUrl(page),
      brandName: brand?.name || page.brandCode,
    },
    builtinSections: builtinSectionsOf(page),
    generations: overview,
    validation,
    versions,
    integration: record
      ? {
          intakeEnabled: record.intakeEnabled,
          trackingEnabled: record.enabled,
          profileId: record.profileId,
          profileWorkspaceId: record.profileWorkspaceId || null,
          sourceId: record.sourceId,
          shopifyEnabled: record.shopifyEnabled,
          telegramDestinationIds: record.telegramDestinationIds,
          health: record.health,
          products: page.kind === "BUILTIN" ? record.products : undefined,
          landingVersion: record.landingVersion,
        }
      : null,
    association,
    ai: {
      configured: Boolean(ai?.hasKey),
      status: ai?.health?.status || "UNVERIFIED",
      message: ai?.health?.message || "",
      model: ai?.model || null,
      quality: ai?.quality || null,
      estimatePerImageUsd: ai ? estimateCost({ model: ai.model, quality: ai.quality, size: "1024x1536", referenceImages: 2 }) : null,
    },
    builtin: page.kind === "BUILTIN" ? { productKeys: BUILTIN_PAGES[page.builtinKey]?.productKeys || [] } : null,
    can: { manage: can(req.user, P.landingPages.manage), publish: can(req.user, P.landingPages.publish), meta: can(req.user, P.meta.manage) },
  };
}

landingPageRoutes.get("/:id", async (req, res) => {
  const page = await loadPage(req);
  res.json(page.kind === "EXTERNAL" ? await externalPayload(page, req.user) : await editorPayload(req, page));
});

const settingsBody = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  slug: z.string().trim().toLowerCase().max(60).optional(),
  language: z.enum(Object.keys(LANGUAGES)).optional(),
  seo: z.object({ title: z.string().trim().max(120).default(""), description: z.string().trim().max(300).default("") }).optional(),
});
landingPageRoutes.patch("/:id/settings", async (req, res) => {
  requireManage(req);
  const page = await loadPage(req);
  editable(page);
  const body = settingsBody.parse(req.body);
  if (body.slug && body.slug !== page.slug) {
    studioOnly(page);
    // A published address is stable: changing it would break live ads.
    assert(!page.publishedVersionId, "The address of a page that has been published cannot change. Duplicate the page to use a new address.", 409);
    await assertSlugAvailable(body.slug, page._id);
  }
  if (page.kind === "BUILTIN") delete body.slug;
  page.set({ ...body, updatedBy: req.actor });
  await page.save();
  const integration = await integrationRecord(page);
  if (integration && (body.name || body.slug)) {
    integration.record.set({ name: page.name, url: pageUrl(page) });
    await integration.workspace.save();
  }
  res.json(await editorPayload(req, page));
});

// ---- Shared inputs ----
const inputBody = z.object({
  label: z.string().trim().min(1).max(120),
  category: z.string().trim().max(40).default("OTHER"),
  text: z.string().trim().max(4000).default(""),
});
function addInput(list, body, kind, assetId) {
  assert(kind === "IMAGE" ? IMAGE_CATEGORIES[body.category] : TEXT_CATEGORIES[body.category], "Choose a category.");
  if (kind === "TEXT") assert(body.text, "Enter the text of this input.");
  assert(list.length < 60, "This list is full (60 inputs).");
  list.push({ kind, category: body.category, label: body.label, text: kind === "TEXT" ? body.text : "", assetId, source: "MANUAL" });
  return list.at(-1);
}
async function imageAsset(req, page) {
  assert(req.file?.buffer, "Choose an image.");
  return storeImage(req.file.buffer, { purpose: "INPUT", landingPageId: page._id, brandCode: page.brandCode, actor: req.actor, originalName: req.file.originalname });
}
landingPageRoutes.post("/:id/inputs", async (req, res) => {
  requireManage(req);
  const page = await loadPage(req);
  editable(page);
  studioOnly(page);
  addInput(page.inputs, inputBody.parse(req.body), "TEXT");
  page.updatedBy = req.actor;
  await page.save();
  res.status(201).json(await editorPayload(req, page));
});
landingPageRoutes.post("/:id/inputs/image", multipart, async (req, res) => {
  requireManage(req);
  const page = await loadPage(req);
  editable(page);
  studioOnly(page);
  const body = inputBody.omit({ text: true }).parse(req.body);
  const asset = await imageAsset(req, page);
  addInput(page.inputs, body, "IMAGE", asset._id);
  page.updatedBy = req.actor;
  await page.save();
  res.status(201).json(await editorPayload(req, page));
});
landingPageRoutes.patch("/:id/inputs/:inputId", async (req, res) => {
  requireManage(req);
  const page = await loadPage(req);
  editable(page);
  const input = page.inputs.id(id.parse(req.params.inputId));
  assert(input, "Input not found.", 404);
  const body = inputBody.partial().parse(req.body);
  if (body.label) input.label = body.label;
  if (input.source === "MANUAL") {
    if (body.category) {
      assert(input.kind === "IMAGE" ? IMAGE_CATEGORIES[body.category] : TEXT_CATEGORIES[body.category], "Choose a category.");
      input.category = body.category;
    }
    if (input.kind === "TEXT" && body.text !== undefined) {
      assert(body.text, "Enter the text of this input.");
      input.text = body.text;
    }
  } else assert(body.text === undefined, "Inherited inputs are edited in the brand library or the catalog.", 409);
  page.updatedBy = req.actor;
  await page.save();
  res.json(await editorPayload(req, page));
});
// Removes the input from this page's library. Earlier generations keep their
// record of having used it; the image file stays for that history.
landingPageRoutes.delete("/:id/inputs/:inputId", async (req, res) => {
  requireManage(req);
  const page = await loadPage(req);
  editable(page);
  const input = page.inputs.id(id.parse(req.params.inputId));
  assert(input, "Input not found.", 404);
  input.deleteOne();
  for (const section of page.sections) section.excludedInputIds = section.excludedInputIds.filter((x) => String(x) !== String(input._id));
  page.updatedBy = req.actor;
  await page.save();
  res.json(await editorPayload(req, page));
});

// ---- Sections ----
const sectionOf = (page, key) => {
  assert(SECTION_KEYS.includes(key), "Unknown section.", 404);
  const section = page.sections.find((s) => s.key === key);
  assert(section, "Unknown section.", 404);
  return section;
};
const sectionBody = z.object({
  enabled: z.boolean().optional(),
  instructions: z.string().trim().max(2000).optional(),
  useHeroReference: z.boolean().optional(),
  headline: z.string().trim().max(200).optional(),
  altText: z.string().trim().max(300).optional(),
  excludedInputIds: z.array(id).max(60).optional(),
});
landingPageRoutes.patch("/:id/sections/:key", async (req, res) => {
  requireManage(req);
  const page = await loadPage(req);
  editable(page);
  studioOnly(page);
  const section = sectionOf(page, req.params.key);
  const body = sectionBody.parse(req.body);
  if (body.excludedInputIds) {
    const known = new Set(page.inputs.map((i) => String(i._id)));
    assert(body.excludedInputIds.every((x) => known.has(x)), "Exclude only inputs of the shared library.");
  }
  section.set(body);
  page.updatedBy = req.actor;
  await page.save();
  res.json(await editorPayload(req, page));
});
landingPageRoutes.post("/:id/sections/:key/exclusions", async (req, res) => {
  requireManage(req);
  const page = await loadPage(req);
  editable(page);
  studioOnly(page);
  const section = sectionOf(page, req.params.key);
  const { inputId, excluded } = z.object({ inputId: id, excluded: z.boolean() }).parse(req.body);
  assert(page.inputs.id(inputId), "Input not found.", 404);
  const rest = section.excludedInputIds.filter((x) => String(x) !== inputId);
  section.excludedInputIds = excluded ? [...rest, new mongoose.Types.ObjectId(inputId)] : rest;
  page.updatedBy = req.actor;
  await page.save();
  res.json(await editorPayload(req, page));
});
landingPageRoutes.post("/:id/sections/order", async (req, res) => {
  requireManage(req);
  const page = await loadPage(req);
  editable(page);
  studioOnly(page);
  const { keys } = z.object({ keys: z.array(z.enum(SECTION_KEYS)).length(SECTION_KEYS.length) }).parse(req.body);
  assert(new Set(keys).size === keys.length, "List every section once.");
  for (const section of page.sections) section.order = keys.indexOf(section.key);
  page.updatedBy = req.actor;
  await page.save();
  res.json(await editorPayload(req, page));
});
landingPageRoutes.post("/:id/sections/:key/inputs", async (req, res) => {
  requireManage(req);
  const page = await loadPage(req);
  editable(page);
  studioOnly(page);
  addInput(sectionOf(page, req.params.key).localInputs, inputBody.parse(req.body), "TEXT");
  await page.save();
  res.status(201).json(await editorPayload(req, page));
});
landingPageRoutes.post("/:id/sections/:key/inputs/image", multipart, async (req, res) => {
  requireManage(req);
  const page = await loadPage(req);
  editable(page);
  studioOnly(page);
  const section = sectionOf(page, req.params.key);
  const body = inputBody.omit({ text: true }).parse(req.body);
  addInput(section.localInputs, body, "IMAGE", (await imageAsset(req, page))._id);
  await page.save();
  res.status(201).json(await editorPayload(req, page));
});
landingPageRoutes.delete("/:id/sections/:key/inputs/:inputId", async (req, res) => {
  requireManage(req);
  const page = await loadPage(req);
  editable(page);
  const input = sectionOf(page, req.params.key).localInputs.id(id.parse(req.params.inputId));
  assert(input, "Input not found.", 404);
  input.deleteOne();
  await page.save();
  res.json(await editorPayload(req, page));
});
// Exactly what the next generation of this section would receive.
landingPageRoutes.get("/:id/sections/:key/request", async (req, res) => {
  const page = await loadPage(req, { lean: true });
  sectionOf(page, req.params.key);
  const device = z.enum(DEVICE_KEYS).default("MOBILE").parse(req.query.device);
  const { manifest, prompt } = await previewRequest(page, req.params.key, device);
  res.json({ manifest, prompt });
});

// ---- Checkout ----
const offerBody = z.object({
  key: z.string().trim().regex(/^[\w:-]{1,80}$/, "Offer keys use letters, digits, colon or dash."),
  label: z.string().trim().min(1).max(120),
  description: z.string().trim().max(200).default(""),
  catalogItemId: id,
  unitPrice: z.number().finite().min(0).max(1e9).nullable().optional(),
  shopifyVariantId: z.string().trim().regex(/^\d{0,20}$/, "Enter the numeric Shopify variant ID.").default(""),
});
const checkoutBody = z.object({
  objective: z.enum(Object.keys(CHECKOUT_OBJECTIVES)).optional(),
  title: z.string().trim().max(120).optional(),
  subtitle: z.string().trim().max(300).optional(),
  ctaLabel: z.string().trim().max(60).optional(),
  accentColor: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
  backgroundColor: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
  offers: z.array(offerBody).max(20).optional(),
  // Built-in pages: their product mapping and order intake, edited live.
  products: z.array(offerBody.omit({ description: true })).max(20).optional(),
  intakeEnabled: z.boolean().optional(),
});
async function assertOffers(page, offers) {
  assert(new Set(offers.map((o) => o.key)).size === offers.length, "Each offer key can be used once.");
  for (const o of offers)
    assert(
      await catalogModelFor(page.brandCode).exists({ _id: o.catalogItemId, ...catalogFilter(page.brandCode) }),
      "Offer only catalog items of this page's brand.",
    );
}
landingPageRoutes.put("/:id/checkout", async (req, res) => {
  requireManage(req);
  const page = await loadPage(req);
  editable(page);
  const body = checkoutBody.parse(req.body);
  if (page.kind === "BUILTIN") {
    const integration = await integrationRecord(page);
    assert(integration, "Integration record missing.", 409);
    if (body.products) {
      const allowedKeys = BUILTIN_PAGES[page.builtinKey]?.productKeys || [];
      assert(body.products.every((p) => allowedKeys.includes(p.key)), "Map only the product keys this page sends.");
      await assertOffers(page, body.products);
      integration.record.products = body.products;
    }
    if (body.intakeEnabled !== undefined) {
      assert(!body.intakeEnabled || integration.record.products.length, "Map at least one product before enabling order intake.");
      integration.record.intakeEnabled = body.intakeEnabled;
    }
    await integration.workspace.save();
    await audit(req.actor, "LANDING_CHECKOUT_SAVED", "LandingPage", page._id, page.brandCode, { builtin: true });
    return res.json(await editorPayload(req, page));
  }
  if (body.offers) await assertOffers(page, body.offers);
  const { products: _products, intakeEnabled: _intake, ...rest } = body;
  for (const [k, v] of Object.entries(rest)) if (v !== undefined) page.checkout[k] = v;
  page.updatedBy = req.actor;
  await page.save();
  res.json(await editorPayload(req, page));
});

// ---- Generation ----
const generateBody = z.object({
  sections: z.array(z.enum(SECTION_KEYS)).max(SECTION_KEYS.length).optional(),
  devices: z.array(z.enum(DEVICE_KEYS)).min(1).max(2).optional(),
  confirmEstimateUsd: z.number().finite().min(0).optional(),
});
landingPageRoutes.post("/:id/generate/estimate", async (req, res) => {
  requireManage(req);
  const page = await loadPage(req);
  res.json(await enqueueGenerations(page, { ...generateBody.parse(req.body), dryRun: true }));
});
landingPageRoutes.post("/:id/generate", async (req, res) => {
  requireManage(req);
  const page = await loadPage(req);
  const body = generateBody.parse(req.body);
  const result = await enqueueGenerations(page, { ...body, actor: req.actor });
  await audit(req.actor, "LANDING_GENERATION_REQUESTED", "LandingPage", page._id, page.brandCode, {
    sections: result.jobs.map((j) => `${j.sectionKey}:${j.device}`), estimateUsd: result.estimateUsd,
  });
  res.status(202).json({ batchId: result.batchId, estimateUsd: result.estimateUsd, jobs: result.jobs.length });
});
landingPageRoutes.get("/:id/generations", async (req, res) => {
  const page = await loadPage(req, { lean: true });
  const key = z.enum(SECTION_KEYS).parse(req.query.section);
  const device = req.query.device ? z.enum(DEVICE_KEYS).parse(req.query.device) : undefined;
  res.json(await generationHistory(page, key, device));
});
landingPageRoutes.get("/:id/generations/status", async (req, res) => {
  const page = await loadPage(req, { lean: true });
  res.json(await generationOverview(page));
});
async function generationOf(req, page) {
  const g = await LandingGeneration.findOne({ _id: id.parse(req.params.genId), landingPageId: page._id }).lean();
  assert(g, "Generation not found.", 404);
  return g;
}
// Approving selects the composition the page will publish; restoring an
// earlier result is approving it again. Other sections are never touched.
landingPageRoutes.post("/:id/generations/:genId/approve", async (req, res) => {
  requireManage(req);
  const page = await loadPage(req);
  editable(page);
  const g = await generationOf(req, page);
  assert(g.status === "COMPLETED" && g.assetId, "Only a completed image can be approved.", 409);
  const section = sectionOf(page, g.sectionKey);
  section.approved = { ...section.approved, [g.device]: g._id };
  page.updatedBy = req.actor;
  await page.save();
  await audit(req.actor, "LANDING_COMPOSITION_APPROVED", "LandingPage", page._id, page.brandCode, { section: g.sectionKey, device: g.device, generationId: String(g._id) });
  res.json(await editorPayload(req, page));
});
landingPageRoutes.post("/:id/generations/:genId/edit", async (req, res) => {
  requireManage(req);
  const page = await loadPage(req);
  editable(page);
  const g = await generationOf(req, page);
  const { instructions } = z.object({ instructions: z.string().trim().min(3).max(2000) }).parse(req.body);
  const job = await enqueueEdit(page, g, { instructions, actor: req.actor });
  res.status(202).json({ _id: job._id });
});
landingPageRoutes.post("/:id/generations/:genId/retry", async (req, res) => {
  requireManage(req);
  const page = await loadPage(req);
  editable(page);
  const job = await retryGeneration(page, await generationOf(req, page), { actor: req.actor });
  res.status(202).json({ _id: job._id });
});
landingPageRoutes.post("/:id/generations/:genId/cancel", async (req, res) => {
  requireManage(req);
  const page = await loadPage(req);
  const result = await LandingGeneration.updateOne(
    { _id: id.parse(req.params.genId), landingPageId: page._id, status: "PENDING" },
    { $set: { status: "CANCELLED", completedAt: new Date(), error: { code: "CANCELLED", message: `Cancelled by ${req.actor.name}.`, ambiguous: false } } },
  );
  assert(result.modifiedCount, "Only a generation that has not started can be cancelled.", 409);
  res.json({ cancelled: true });
});
landingPageRoutes.post("/:id/sections/:key/upload", multipart, async (req, res) => {
  requireManage(req);
  const page = await loadPage(req);
  editable(page);
  studioOnly(page);
  const section = sectionOf(page, req.params.key);
  const device = z.enum(DEVICE_KEYS).parse(req.body.device || req.query.device);
  const g = await uploadComposition(page, section.key, device, req.file, req.actor);
  section.approved = { ...section.approved, [device]: g._id };
  page.updatedBy = req.actor;
  await page.save();
  await audit(req.actor, "LANDING_COMPOSITION_UPLOADED", "LandingPage", page._id, page.brandCode, { section: section.key, device });
  res.status(201).json(await editorPayload(req, page));
});

// ---- Publication ----
landingPageRoutes.get("/:id/validation", async (req, res) => {
  res.json(await validatePage(await loadPage(req)));
});
landingPageRoutes.post("/:id/publish", async (req, res) => {
  requirePublish(req);
  const page = await loadPage(req);
  try {
    await publishPage(page, req.actor);
  } catch (error) {
    if (error.validation) return res.status(422).json({ error: { message: error.message, code: error.code }, validation: error.validation });
    throw error;
  }
  res.json(await editorPayload(req, page));
});
landingPageRoutes.post("/:id/unpublish", async (req, res) => {
  requirePublish(req);
  const page = await loadPage(req);
  await unpublishPage(page, req.actor);
  res.json(await editorPayload(req, page));
});
landingPageRoutes.post("/:id/archive", async (req, res) => {
  requirePublish(req);
  const page = await loadPage(req);
  if (page.kind === "EXTERNAL") {
    await archiveExternal(page, req.actor);
    clearContextCache();
    return res.json(await externalPayload(page, req.user));
  }
  await archivePage(page, req.actor);
  res.json(await editorPayload(req, page));
});
landingPageRoutes.post("/:id/unarchive", async (req, res) => {
  requirePublish(req);
  const page = await loadPage(req);
  if (page.kind === "EXTERNAL") {
    await unarchiveExternal(page, req.actor);
    clearContextCache();
    return res.json(await externalPayload(page, req.user));
  }
  await unarchivePage(page, req.actor);
  res.json(await editorPayload(req, page));
});
landingPageRoutes.post("/:id/duplicate", async (req, res) => {
  requireManage(req);
  const page = await loadPage(req);
  const body = z.object({ name: z.string().trim().min(2).max(120).optional(), slug: z.string().trim().toLowerCase().max(60).optional(), url: z.string().trim().max(2048).optional() }).parse(req.body || {});
  if (page.kind === "EXTERNAL") return res.status(201).json({ _id: (await duplicateExternal(page, body, req.actor))._id });
  const copy = await duplicateLandingPage(page, body, req.actor);
  res.status(201).json({ _id: copy._id, slug: copy.slug });
});
landingPageRoutes.get("/:id/versions", async (req, res) => {
  const page = await loadPage(req, { lean: true });
  res.json(await LandingPageVersion.find({ landingPageId: page._id }).sort({ number: -1 }).limit(50).lean());
});
landingPageRoutes.post("/:id/versions/:versionId/restore", async (req, res) => {
  requirePublish(req);
  const page = await loadPage(req);
  await restoreVersion(page, id.parse(req.params.versionId), req.actor);
  res.json(await editorPayload(req, page));
});
landingPageRoutes.post("/:id/preview-token", async (req, res) => {
  const page = await loadPage(req, { lean: true });
  const token = previewToken({ pageId: page._id, organizationId: req.organization._id });
  res.json({ url: `/lp-preview/${token}/`, expiresInMinutes: 60 });
});

// ---- Integrations ----
landingPageRoutes.get("/:id/integrations", async (req, res) => {
  const page = await loadPage(req, { lean: true });
  const integration = await integrationRecord(page);
  assert(integration, "Integration record missing.", 409);
  const ownWorkspace = integration.workspace._id;
  const [datasets, telegram, sources, associations, adAccounts] = await Promise.all([
    usableDatasets(page.brandCode, ownWorkspace),
    TelegramSetting.findById(scopedKey("telegram")).select("destinations._id destinations.name destinations.enabled").lean(),
    OrderSource.find({ active: true }).select("name isDefault").sort({ sortOrder: 1, name: 1 }).lean(),
    LandingAdAssociation.find({ landingPageId: page._id }).sort({ startedAt: -1 }).limit(30).lean(),
    MetaAssetGrant.find(brandAdAccountFilter(page.brandCode)).sort({ name: 1 }).lean(),
  ]);
  const r = integration.record;
  res.json({
    revision: integration.workspace.__v,
    record: {
      profileId: r.profileId,
      profileWorkspaceId: r.profileWorkspaceId || ownWorkspace,
      enabled: r.enabled,
      events: r.events,
      intakeEnabled: r.intakeEnabled,
      sourceId: r.sourceId,
      telegramDestinationIds: r.telegramDestinationIds,
      shopifyEnabled: r.shopifyEnabled,
      rules: r.rules?.length ? r.rules : DEFAULT_CONVERSION_RULES,
      health: r.health,
      url: pageUrl(page),
    },
    options: {
      datasets,
      ownWorkspace,
      telegramDestinations: (telegram?.destinations || []).map((d) => ({ _id: String(d._id), name: d.name, enabled: d.enabled !== false })),
      sources,
      shopifyConfigured: shopifyConfigured(),
      milestones: CONVERSION_MILESTONES,
      adAccounts: adAccounts.map((g) => ({ _id: g._id, accountId: g.assetId, name: g.name, ownerType: g.ownerType, ownerBrandCode: g.ownerBrandCode, ownerName: g.ownerName })),
    },
    associations,
  });
});
const integrationBody = z.object({
  revision: z.number().int().min(0),
  profileId: id.nullable(),
  profileWorkspaceId: z.string().max(80).nullable().optional(),
  enabled: z.boolean(),
  events: z.array(z.enum(BROWSER_EVENTS)).max(BROWSER_EVENTS.length).transform((v) => [...new Set(v)]),
  sourceId: id.nullable().optional(),
  telegramDestinationIds: z.array(z.string().max(40)).max(10).default([]),
  shopifyEnabled: z.boolean().default(false),
  rules: z.array(z.object({ milestone: z.enum(Object.keys(CONVERSION_MILESTONES)), eventName: z.string(), enabled: z.boolean() })).max(10).optional(),
});
landingPageRoutes.put("/:id/integrations", async (req, res) => {
  requireManage(req);
  const page = await loadPage(req);
  editable(page);
  const body = integrationBody.parse(req.body);
  const integration = await integrationRecord(page);
  assert(integration, "Integration record missing.", 409);
  const { workspace, record } = integration;
  assert(body.revision === workspace.__v, "Integration settings changed. Reload and try again.", 409);
  const own = workspace._id;
  const target = body.profileWorkspaceId || own;
  if (body.profileId) {
    const datasets = await usableDatasets(page.brandCode, own);
    const chosen = datasets.find((d) => d.profileId === body.profileId && d.workspaceId === target);
    assert(chosen, "This dataset is not authorized for the page's brand.", 403);
    assert(!chosen.disabled, "This tracking profile is disabled.", 409);
  }
  assert(!body.enabled || (body.profileId && body.events.length), "Choose a dataset and at least one browser event to enable tracking.");
  if (body.sourceId) assert(await OrderSource.exists({ _id: body.sourceId, active: true }), "Choose an active order source.");
  if (body.telegramDestinationIds.length) {
    const telegram = await TelegramSetting.findById(scopedKey("telegram")).select("destinations._id").lean();
    const known = new Set((telegram?.destinations || []).map((d) => String(d._id)));
    assert(body.telegramDestinationIds.every((d) => known.has(d)), "Choose existing Telegram destinations.");
  }
  if (body.rules) {
    const problem = validateConversionRules(body.rules);
    assert(!problem, problem);
  }
  record.set({
    profileId: body.profileId,
    profileWorkspaceId: body.profileId && target !== own ? target : undefined,
    enabled: body.enabled,
    events: body.events,
    sourceId: body.sourceId || undefined,
    telegramDestinationIds: body.telegramDestinationIds,
    shopifyEnabled: body.shopifyEnabled,
    ...(body.rules ? { rules: body.rules } : {}),
  });
  await workspace.save();
  await audit(req.actor, "LANDING_INTEGRATIONS_SAVED", "LandingPage", page._id, page.brandCode, {
    profileId: body.profileId, sharedDataset: target !== own, enabled: body.enabled,
  });
  res.json({ saved: true, revision: workspace.__v });
});

// ---- Advertising association (ERP only; Meta is never modified) ----
landingPageRoutes.post("/:id/ad-associations", async (req, res) => {
  requireManage(req);
  const page = await loadPage(req);
  const body = z.object({ grantId: id, campaignId: z.string().regex(/^\d{1,32}$/), adSetId: z.string().regex(/^\d{1,32}$/) }).parse(req.body);
  res.status(201).json(await associateAdSet(page, body, req.actor));
});
landingPageRoutes.delete("/:id/ad-associations/active", async (req, res) => {
  requireManage(req);
  const page = await loadPage(req);
  await endAssociation(page, req.actor);
  res.json({ ended: true });
});
landingPageRoutes.post("/:id/ad-associations/verify", async (req, res) => {
  requireManage(req);
  res.json(await verifyAssociation(await loadPage(req)));
});

// ---- Performance and orders ----
landingPageRoutes.get("/:id/performance", async (req, res) => {
  const page = await loadPage(req, { lean: true });
  const q = listQuery.parse(req.query);
  const period = reportingRange({ period: q.period || "30d", start: q.start, end: q.end });
  const result = await performanceFor([page], period);
  res.json({ period: { start: period.start, end: period.end }, ...result[String(page._id)] });
});
landingPageRoutes.get("/:id/orders", async (req, res) => {
  const page = await loadPage(req, { lean: true });
  assert(may(req, [P.autoOrders.view, P.orders.viewAll, P.orders.viewOwn]), "Order access is required to list orders.", 403);
  const orders = await Order.find({ "acquisition.landingPageId": page._id, deletedAt: { $exists: false } })
    .select("orderNumber status confirmation.status totalOrderValue createdAt acquisition.landingVersion acquisition.attributionMatch acquisition.adAssociation.adSetName acquisition.tracking.datasetId acquisition.channel acquisition.intent")
    .sort({ createdAt: -1 })
    .limit(25)
    .lean();
  res.json(orders);
});

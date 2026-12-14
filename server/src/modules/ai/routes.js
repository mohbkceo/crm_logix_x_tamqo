import { Router } from "express";
import { z } from "zod";
import { BrandAiConfig } from "./models.js";
import { listImageModels, keyHint, looksLikeOpenAIKey, OpenAIError } from "./openai.js";
import { monthSpend } from "./service.js";
import { estimateCost, RATES } from "./pricing.js";
import { LandingGeneration, LandingPage } from "../landing/models.js";
import { Brand } from "../../core/tenancy/models.js";
import { P, can, organizationBrands, hasBusinessAccess, requireBusinesses } from "../../authorization.js";
import { encryptCredentials, decryptCredentials } from "../../services/delivery/credentials.js";
import { audit } from "../../models/security.js";
import { AppError, assert } from "../../errors.js";
import { DEFAULT_IMAGE_MODEL, DEVICES, IMAGE_MODELS, IMAGE_QUALITIES } from "../../../../shared/landingStudio.js";

// Settings → AI Configuration. One configuration per brand; the API key is
// write-only: responses carry only whether a key exists and its last four
// characters.
export const aiConfigRoutes = Router();

const viewers = [P.ai.manage, P.landingPages.view, P.landingPages.manage];
aiConfigRoutes.use((req, res, next) => {
  assert(viewers.some((p) => can(req.user, p)), "Permission denied", 403);
  res.set("Cache-Control", "no-store");
  next();
});
const brandParam = (req) => {
  const brand = String(req.params.brand || "").toUpperCase();
  requireBusinesses(req.user, [brand]);
  return brand;
};
const manage = (req) => assert(can(req.user, P.ai.manage), "Only AI configuration managers can change AI settings.", 403);

function view(brand, config, spend) {
  return {
    brandCode: brand.code,
    brandName: brand.name,
    configured: Boolean(config?.hasKey),
    keyHint: config?.hasKey ? config.keyHint : null,
    keyUpdatedAt: config?.keyUpdatedAt || null,
    model: config?.model || DEFAULT_IMAGE_MODEL,
    quality: config?.quality || "medium",
    monthlyLimitUsd: config?.monthlyLimitUsd ?? null,
    enabled: config ? config.enabled !== false : true,
    health: config?.health || { status: "UNVERIFIED" },
    revision: config?.__v ?? -1,
    usage: spend,
    estimates: Object.fromEntries(
      IMAGE_QUALITIES.map((q) => [q, estimateCost({ model: config?.model || DEFAULT_IMAGE_MODEL, quality: q, size: DEVICES.MOBILE.size })]),
    ),
  };
}

aiConfigRoutes.get("/", async (req, res) => {
  const visible = await brandList(req);
  const configs = await BrandAiConfig.find({ brandCode: { $in: visible.map((b) => b.code) } }).lean();
  const rows = [];
  for (const brand of visible) {
    const config = configs.find((c) => c.brandCode === brand.code);
    rows.push(view(brand, config, await monthSpend(brand.code)));
  }
  res.json({
    brands: rows,
    knownModels: IMAGE_MODELS,
    pricedModels: Object.keys(RATES),
    qualities: IMAGE_QUALITIES,
    canManage: can(req.user, P.ai.manage),
  });
});

async function brandList(req) {
  const brands = await Brand.find({ active: true }).sort({ sortOrder: 1, name: 1 }).lean();
  const list = brands.length ? brands : organizationBrands(req.user).map((code) => ({ code, name: code }));
  return list.filter((b) => organizationBrands(req.user).includes(b.code) && hasBusinessAccess(req.user, b.code));
}

const settingsBody = z.object({
  revision: z.number().int().min(-1),
  apiKey: z.string().trim().max(400).nullable().optional(),
  model: z.string().trim().regex(/^[a-z0-9.-]{3,60}$/, "Choose a GPT Image model.").optional(),
  quality: z.enum(["low", "medium", "high"]).optional(),
  monthlyLimitUsd: z.number().finite().min(0).max(100000).nullable().optional(),
  enabled: z.boolean().optional(),
});

aiConfigRoutes.put("/:brand", async (req, res) => {
  manage(req);
  const brand = brandParam(req);
  const body = settingsBody.parse(req.body);
  const doc = (await BrandAiConfig.findOne({ brandCode: brand })) || new BrandAiConfig({ brandCode: brand });
  assert(body.revision === (doc.isNew ? -1 : doc.__v), "Settings changed. Reload and try again.", 409);
  let action = "AI_CONFIG_SAVED";
  if (body.apiKey) {
    assert(looksLikeOpenAIKey(body.apiKey), "Enter an OpenAI API key (it starts with sk-).");
    // Verified before it is stored: a wrong key is never saved.
    let models;
    try {
      models = await listImageModels(body.apiKey);
    } catch (error) {
      throw new AppError(error instanceof OpenAIError ? error.message : "OpenAI could not be reached.", 422, "AI_KEY_REJECTED");
    }
    doc.credential = encryptCredentials({ key: body.apiKey });
    doc.hasKey = true;
    doc.keyHint = keyHint(body.apiKey);
    doc.keyUpdatedAt = new Date();
    doc.health = { status: "OK", checkedAt: new Date(), message: models.length ? "" : "The key works but lists no GPT Image model.", models };
    action = "AI_KEY_SAVED";
  } else if (body.apiKey === null) {
    doc.credential = undefined;
    doc.markModified("credential");
    doc.hasKey = false;
    doc.keyHint = undefined;
    doc.keyUpdatedAt = new Date();
    doc.health = { status: "UNVERIFIED", checkedAt: new Date(), message: "", models: [] };
    action = "AI_KEY_REMOVED";
  }
  for (const field of ["model", "quality", "enabled"]) if (body[field] !== undefined) doc[field] = body[field];
  if (body.monthlyLimitUsd !== undefined) doc.monthlyLimitUsd = body.monthlyLimitUsd;
  doc.updatedBy = req.actor;
  await doc.save();
  await audit(req.actor, action, "BrandAiConfig", doc._id, brand, { model: doc.model, quality: doc.quality, monthlyLimitUsd: doc.monthlyLimitUsd });
  const name = (await brandList(req)).find((b) => b.code === brand)?.name || brand;
  res.json(view({ code: brand, name }, doc.toObject(), await monthSpend(brand)));
});

aiConfigRoutes.post("/:brand/test", async (req, res) => {
  manage(req);
  const brand = brandParam(req);
  const doc = await BrandAiConfig.findOne({ brandCode: brand }).select("+credential");
  assert(doc?.hasKey && doc.credential, "Save an OpenAI API key for this brand first.", 409);
  let health;
  try {
    const models = await listImageModels(decryptCredentials(doc.credential).key);
    health = {
      status: "OK",
      checkedAt: new Date(),
      message: models.includes(doc.model) ? "" : `The configured model ${doc.model} is not listed for this account.`,
      models,
    };
  } catch (error) {
    health = { status: "ERROR", checkedAt: new Date(), message: error instanceof OpenAIError ? error.message : "OpenAI could not be reached.", models: [] };
  }
  await BrandAiConfig.updateOne({ _id: doc._id }, { $set: { health } });
  await audit(req.actor, "AI_CONNECTION_TESTED", "BrandAiConfig", doc._id, brand, { status: health.status });
  res.json(health);
});

// Usage by month and by landing page (recorded and estimated cost).
aiConfigRoutes.get("/:brand/usage", async (req, res) => {
  const brand = brandParam(req);
  const since = new Date(Date.now() - 180 * 86400000);
  const [months, pages] = await Promise.all([
    LandingGeneration.aggregate([
      { $match: { brandCode: brand, createdAt: { $gte: since }, mode: { $ne: "UPLOAD" } } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } },
          requests: { $sum: 1 },
          images: { $sum: { $cond: [{ $eq: ["$status", "COMPLETED"] }, 1, 0] } },
          failed: { $sum: { $cond: [{ $eq: ["$status", "FAILED"] }, 1, 0] } },
          recordedUsd: { $sum: { $ifNull: ["$cost.recordedUsd", 0] } },
          estimatedUsd: { $sum: { $ifNull: ["$cost.estimatedUsd", 0] } },
          outputTokens: { $sum: { $ifNull: ["$usage.outputTokens", 0] } },
        },
      },
      { $sort: { _id: -1 } },
    ]),
    LandingGeneration.aggregate([
      { $match: { brandCode: brand, createdAt: { $gte: since }, mode: { $ne: "UPLOAD" } } },
      { $group: { _id: "$landingPageId", images: { $sum: { $cond: [{ $eq: ["$status", "COMPLETED"] }, 1, 0] } }, recordedUsd: { $sum: { $ifNull: ["$cost.recordedUsd", 0] } } } },
      { $sort: { recordedUsd: -1 } },
      { $limit: 50 },
    ]),
  ]);
  const names = await LandingPage.find({ _id: { $in: pages.map((p) => p._id) } }).select("name").lean();
  res.json({
    months,
    pages: pages.map((p) => ({ ...p, name: names.find((n) => String(n._id) === String(p._id))?.name || "Deleted page" })),
    note: "Costs are computed from the token usage OpenAI reports, at list prices. Your OpenAI billing dashboard is authoritative.",
  });
});

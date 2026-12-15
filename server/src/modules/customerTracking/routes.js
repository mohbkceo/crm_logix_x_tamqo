import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { P, can, hasBusinessAccess, organizationBrands, orderBusinesses, requireBusinesses } from "../../authorization.js";
import { AppError, assert } from "../../errors.js";
import { audit } from "../../models/security.js";
import { Brand } from "../../core/tenancy/models.js";
import { Order } from "../../models/index.js";
import { objectId } from "../../services/filters.js";
import { accessibleOrder } from "../../services/trackingService.js";
import { CRAFT_KEYS, CUSTOMER_EXCEPTIONS, CUSTOMER_STAGES, MAX_ADS_PER_PAGE, TRACKING_LANGUAGE_KEYS } from "../../../../shared/customerTracking.js";
import { httpsUrl, publicPhone, whatsappNumber } from "../advertisements/service.js";
import { LandingAsset } from "../landing/models.js";
import { removeAssetFiles, storeImage } from "../landing/assetStore.js";
import { whatsAppUrl } from "../../domain/whatsapp.js";
import { defaultMessages, shareMessage } from "./copy.js";
import { BrandTrackingProfile, CustomerTrackingLink } from "./models.js";
import { brandProfile, ensureLink, linkFor, mergeProfile, orderBrand, regenerateLink, revokeLink, sign, trackingUrl } from "./service.js";

export const customerTrackingRoutes = Router();
const router = customerTrackingRoutes;
router.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

// ---------------------------------------------------------------------------
// The link of one order. Whoever may open the order (sales, confirmation or
// production) may share its link; turning it off changes who can read the
// order, so it needs the right to edit the order.

const owns = (req, order) => String(order.createdBy?.userId) === String(req.user._id);
const mayEdit = (req, order) => can(req.user, P.orders.updateAll) || (can(req.user, P.orders.updateOwn) && owns(req, order));
async function readableOrder(req) {
  const order = await Order.findById(objectId(req.params.orderId));
  assert(order && !order.deletedAt, "Order not found", 404);
  if (can(req.user, P.orders.viewAll) || (can(req.user, P.orders.viewOwn) && owns(req, order)) || (order.acquisition?.channel && can(req.user, P.autoOrders.view)))
    requireBusinesses(req.user, orderBusinesses(order));
  else await accessibleOrder(req.user, req.params.orderId);
  return order;
}
async function editableOrder(req) {
  const order = await readableOrder(req);
  assert(mayEdit(req, order), "You can share this link but not change its access.", 403);
  return order;
}
async function present(req, order, link) {
  const profile = await brandProfile(orderBrand(order));
  const active = Boolean(link) && !link.revokedAt;
  const url = active ? trackingUrl(profile, link.token) : null;
  const approved = new Set((link?.imageIds || []).map(String));
  return {
    orderId: order._id,
    orderNumber: order.orderNumber,
    brand: { code: profile.brandCode, name: profile.name, enabled: profile.enabled },
    active,
    url,
    previewUrl: active ? `/t/${link.token}?preview=1` : null,
    whatsappUrl: active && order.customer?.normalizedPhone
      ? `${whatsAppUrl(order.customer.normalizedPhone)}?text=${encodeURIComponent(shareMessage(profile.defaultLanguage, { name: order.customer.name.split(/\s+/)[0], brand: profile.name, orderNumber: order.orderNumber, url }))}`
      : null,
    revokedAt: link?.revokedAt || null,
    views: link?.views || 0,
    lastViewedAt: link?.lastViewedAt || null,
    canManage: mayEdit(req, order),
    images: (order.images || []).map((i) => ({ _id: i._id, url: `/api/order-media/${order._id}/${i._id}`, approved: approved.has(String(i._id)) })),
  };
}

router.get("/orders/:orderId", async (req, res) => {
  const order = await readableOrder(req);
  res.json(await present(req, order, await linkFor(order._id)));
});
// Creates the link when the order has none yet. A revoked link stays off.
router.post("/orders/:orderId/link", async (req, res) => {
  const order = await readableOrder(req);
  res.json(await present(req, order, await ensureLink(order, req.actor)));
});
router.post("/orders/:orderId/regenerate", async (req, res) => {
  const order = await editableOrder(req);
  const link = await regenerateLink(order, req.actor);
  await audit(req.actor, "TRACKING_LINK_REGENERATED", "Order", order._id, order.businessType);
  res.json(await present(req, order, link));
});
router.post("/orders/:orderId/revoke", async (req, res) => {
  const order = await editableOrder(req);
  const link = await revokeLink(order, req.actor);
  assert(link, "This order has no tracking link.", 404);
  await audit(req.actor, "TRACKING_LINK_REVOKED", "Order", order._id, order.businessType);
  res.json(await present(req, order, link));
});
router.put("/orders/:orderId/images", async (req, res) => {
  const order = await editableOrder(req);
  const { imageIds } = z.object({ imageIds: z.array(z.string().regex(/^[a-f\d]{24}$/i)).max(6) }).strict().parse(req.body);
  const known = new Set((order.images || []).map((i) => String(i._id)));
  assert(imageIds.every((i) => known.has(i)), "Unknown image.");
  await ensureLink(order, req.actor);
  const link = await CustomerTrackingLink.findOneAndUpdate({ orderId: order._id }, { $set: { imageIds } }, { new: true }).select("+token");
  await audit(req.actor, "TRACKING_LINK_IMAGES", "Order", order._id, order.businessType, { count: imageIds.length });
  res.json(await present(req, order, link));
});

// ---------------------------------------------------------------------------
// Brand tracking pages

const configure = (req, _res, next) => {
  assert(can(req.user, P.trackingPages.manage), "Permission denied", 403);
  next();
};
const brandOf = async (req) => {
  const code = String(req.params.brand || "").toUpperCase();
  requireBusinesses(req.user, [code]);
  const brand = await Brand.findOne({ code }).lean();
  assert(brand, "Brand not found", 404);
  return brand;
};
const presentProfile = (brand, saved) => {
  const merged = mergeProfile(brand, saved);
  return {
    ...merged,
    brandName: brand.name,
    brandColor: brand.color,
    displayName: saved?.displayName || "",
    primaryColor: saved?.primaryColor || "",
    accentColor: saved?.accentColor || "",
    revision: saved?.__v ?? -1,
  };
};

router.get("/pages", configure, async (req, res) => {
  const codes = organizationBrands(req.user).filter((b) => hasBusinessAccess(req.user, b));
  const [brands, saved] = await Promise.all([
    Brand.find({ code: { $in: codes }, active: true }).sort({ sortOrder: 1, name: 1 }).lean(),
    BrandTrackingProfile.find({ brandCode: { $in: codes } }).lean(),
  ]);
  res.json({ brands: brands.map((b) => presentProfile(b, saved.find((p) => p.brandCode === b.code))), defaultMessages: defaultMessages() });
});

const color = z.union([z.string().regex(/^#[0-9a-f]{6}$/i), z.literal("")]);
const wording = z.string().trim().max(400).default("");
const profileInput = z
  .object({
    revision: z.number().int().min(-1),
    enabled: z.boolean(),
    displayName: z.string().trim().max(120),
    primaryColor: color,
    accentColor: color,
    craft: z.enum(CRAFT_KEYS),
    defaultLanguage: z.enum(TRACKING_LANGUAGE_KEYS),
    messages: z.array(z.object({ stage: z.enum([...CUSTOMER_STAGES, ...CUSTOMER_EXCEPTIONS]), ar: wording, fr: wording, en: wording }).strict()).max(20),
    support: z.object({ phone: z.string().max(30), whatsapp: z.string().max(40), email: z.union([z.string().trim().email().max(200), z.literal("")]) }).partial().strict(),
    website: z.string().max(500),
    socials: z.object({ facebook: z.string().max(300), instagram: z.string().max(300), tiktok: z.string().max(300) }).partial().strict(),
    privacyUrl: z.string().max(500),
    publicOrigin: z.string().max(200),
    showProductImages: z.boolean(),
    ads: z.object({ enabled: z.boolean(), max: z.number().int().min(1).max(MAX_ADS_PER_PAGE), rotate: z.boolean() }).partial().strict(),
  })
  .partial()
  .strict();

async function profileDocument(brand) {
  return (await BrandTrackingProfile.findOne({ brandCode: brand.code })) || new BrandTrackingProfile({ brandCode: brand.code });
}
router.put("/pages/:brand", configure, async (req, res) => {
  const brand = await brandOf(req);
  const { revision, ...data } = profileInput.parse(req.body);
  const page = await profileDocument(brand);
  assert(revision === undefined || revision === (page.isNew ? -1 : page.__v), "These settings changed. Reload and try again.", 409, "CONFLICT");
  for (const key of ["enabled", "displayName", "craft", "defaultLanguage", "showProductImages"]) if (data[key] !== undefined) page[key] = data[key];
  for (const key of ["primaryColor", "accentColor"]) if (data[key] !== undefined) page[key] = data[key] || undefined;
  if (data.messages) page.messages = data.messages.filter((m) => m.ar || m.fr || m.en);
  if (data.support) {
    if (data.support.phone !== undefined) page.support.phone = data.support.phone.trim() ? publicPhone(data.support.phone) : "";
    if (data.support.whatsapp !== undefined) page.support.whatsapp = whatsappNumber(data.support.whatsapp);
    if (data.support.email !== undefined) page.support.email = data.support.email;
  }
  for (const key of ["website", "privacyUrl"]) if (data[key] !== undefined) page[key] = httpsUrl(data[key]);
  for (const key of ["facebook", "instagram", "tiktok"]) if (data.socials?.[key] !== undefined) page.socials[key] = httpsUrl(data.socials[key]);
  if (data.publicOrigin !== undefined) page.publicOrigin = data.publicOrigin.trim() ? new URL(httpsUrl(data.publicOrigin)).origin : "";
  if (data.ads) Object.assign(page.ads, data.ads);
  page.updatedBy = req.actor;
  await page.save();
  await audit(req.actor, "TRACKING_PAGE_UPDATED", "BrandTrackingProfile", page._id, brand.code, { fields: Object.keys(data) });
  res.json(presentProfile(brand, page.toObject()));
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 2 },
  fileFilter: (_req, file, cb) => cb(null, ["image/jpeg", "image/png", "image/webp"].includes(file.mimetype)),
}).single("image");
const multipart = (req, res, next) =>
  upload(req, res, (error) => next(error ? new AppError("Upload a JPEG, PNG or WebP image of 8 MB or less.", 400, "INVALID_UPLOAD") : undefined));
async function discard(assetId) {
  const asset = assetId && (await LandingAsset.findOneAndDelete({ _id: assetId, purpose: "TRACKING_PAGE" }).lean());
  if (asset) await removeAssetFiles(asset);
}
// `slot`: "logo", or the stage whose built-in illustration the image replaces.
const slotOf = (req) => z.enum(["logo", ...CUSTOMER_STAGES]).parse(req.params.slot);
async function changeSlot(req, res, asset) {
  const slot = slotOf(req);
  const brand = await brandOf(req);
  const page = await profileDocument(brand);
  const value = asset && { assetId: asset._id, url: asset.url, width: asset.width, height: asset.height };
  let previous;
  if (slot === "logo") {
    previous = page.logo?.assetId;
    page.logo = value || undefined;
  } else {
    previous = page.artwork.find((a) => a.stage === slot)?.assetId;
    page.artwork = [...page.artwork.filter((a) => a.stage !== slot), ...(value ? [{ stage: slot, ...value }] : [])];
  }
  page.updatedBy = req.actor;
  await page.save();
  await discard(previous);
  await audit(req.actor, "TRACKING_PAGE_IMAGE", "BrandTrackingProfile", page._id, brand.code, { slot, removed: !asset });
  res.json(presentProfile(brand, page.toObject()));
}
router.post("/pages/:brand/images/:slot", configure, async (req, _res, next) => {
  slotOf(req);
  await brandOf(req);
  next();
}, multipart, async (req, res) => {
  assert(req.file, "Choose an image to upload.");
  const asset = await storeImage(req.file.buffer, {
    purpose: "TRACKING_PAGE", visibility: "PUBLIC", brandCode: req.params.brand, actor: req.actor, originalName: req.file.originalname,
    maxSide: req.params.slot === "logo" ? 480 : 840,
  });
  await changeSlot(req, res, asset);
});
router.delete("/pages/:brand/images/:slot", configure, (req, res) => changeSlot(req, res, null));

// A sample page of the brand at any stage, with invented data only.
router.get("/pages/:brand/preview", configure, async (req, res) => {
  const brand = await brandOf(req);
  res.json({ url: `/t-preview/${sign({ o: String(req.organization._id), b: brand.code, e: Date.now() + 3600000 })}` });
});

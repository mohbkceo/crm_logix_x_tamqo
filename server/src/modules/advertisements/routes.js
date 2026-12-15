import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { P, can, hasBusinessAccess, organizationBrands } from "../../authorization.js";
import { AppError, assert } from "../../errors.js";
import { audit, User } from "../../models/security.js";
import { Brand } from "../../core/tenancy/models.js";
import { objectId } from "../../services/filters.js";
import { AD_ADVERTISERS, AD_STATUSES, CUSTOMER_STAGES, TRACKING_LANGUAGE_KEYS } from "../../../../shared/customerTracking.js";
import { PRODUCT_TYPES } from "../../../../shared/workflows.js";
import { dayKey } from "../landing/counters.js";
import { LandingAsset } from "../landing/models.js";
import { removeAssetFiles, storeImage } from "../landing/assetStore.js";
import { sign } from "../customerTracking/service.js";
import { Advertisement, AdvertisementDaily } from "./models.js";
import { adTotals, displayState, httpsUrl, publicPhone, publicationProblems, whatsappNumber } from "./service.js";

export const advertisementRoutes = Router();
const router = advertisementRoutes;

const may = (req, ...permissions) => permissions.some((p) => can(req.user, p));
const myBrands = (req) => organizationBrands(req.user).filter((b) => hasBusinessAccess(req.user, b));
const requireManage = (req, _res, next) => {
  assert(may(req, P.advertisements.manage), "You can view advertisements but not change them.", 403);
  next();
};
const requirePublish = (req, _res, next) => {
  assert(may(req, P.advertisements.publish), "Publishing requires the advertisement publish permission.", 403);
  next();
};
router.use((req, res, next) => {
  assert(may(req, ...Object.values(P.advertisements)), "Permission denied", 403);
  res.set("Cache-Control", "no-store");
  next();
});

// A member sees advertisements shown on, or belonging to, their brands; they
// change one only when every brand page it appears on is theirs.
const visible = (req) => {
  const brands = myBrands(req);
  return { $or: [{ allBrands: true }, { brandCodes: { $in: brands } }, { "advertiser.brandCode": { $in: brands } }, { allBrands: false, brandCodes: { $size: 0 } }] };
};
function assertBrands(req, ad) {
  const mine = new Set(myBrands(req));
  const needed = ad.allBrands ? organizationBrands(req.user) : ad.brandCodes || [];
  assert(needed.every((b) => mine.has(b)), "This advertisement appears on brands you do not manage.", 403);
}
async function loadAd(req, { write = false } = {}) {
  const ad = await Advertisement.findOne({ _id: objectId(req.params.id), ...visible(req) });
  assert(ad, "Advertisement not found", 404);
  if (write) assertBrands(req, ad);
  return ad;
}
const present = (ad, totals) => {
  const plain = ad.toObject ? ad.toObject() : ad;
  return { ...plain, state: displayState(plain), problems: publicationProblems(plain), ...(totals ? { totals } : {}) };
};

const dateInput = z.union([z.string().datetime({ offset: true }), z.null(), z.literal("")]).transform((v) => (v ? new Date(v) : null));
const input = z
  .object({
    name: z.string().trim().min(2, "Give the advertisement a name.").max(120),
    advertiser: z.object({ type: z.enum(AD_ADVERTISERS.map((a) => a.key)), brandCode: z.string().trim().toUpperCase().max(30).nullish(), name: z.string().trim().max(120).nullish() }).strict(),
    altText: z.string().trim().max(300),
    contact: z
      .object({
        name: z.string().trim().max(120),
        userId: z.string().regex(/^[a-f\d]{24}$/i).nullish(),
        phones: z.array(z.string().max(30)).max(5),
        whatsapp: z.string().max(40),
        website: z.string().max(500),
        publicApproved: z.boolean(),
      })
      .partial()
      .strict(),
    allBrands: z.boolean(),
    brandCodes: z.array(z.string().trim().toUpperCase()).max(100),
    productTypes: z.array(z.enum(PRODUCT_TYPES)),
    stages: z.array(z.enum(CUSTOMER_STAGES)),
    priority: z.number().int().min(1).max(3),
    sortOrder: z.number().int().min(0).max(10000),
    startsAt: dateInput,
    endsAt: dateInput,
    revision: z.number().int().min(0),
  })
  .partial()
  .strict();

async function apply(ad, data, req) {
  const brands = new Set((await Brand.find().select("code").lean()).map((b) => b.code));
  if (data.advertiser) {
    const { type, brandCode, name } = data.advertiser;
    assert(type !== "BRAND" || !brandCode || brands.has(brandCode), "Unknown brand.");
    ad.advertiser = { type, brandCode: type === "BRAND" ? brandCode || undefined : undefined, name: type === "EXTERNAL" ? name || "" : "" };
  }
  if (data.brandCodes) {
    assert(data.brandCodes.every((c) => brands.has(c)), "Unknown brand.");
    ad.brandCodes = [...new Set(data.brandCodes)];
  }
  for (const key of ["name", "altText", "allBrands", "productTypes", "stages", "priority", "sortOrder"]) if (data[key] !== undefined) ad[key] = data[key];
  for (const key of ["startsAt", "endsAt"]) if (data[key] !== undefined) ad[key] = data[key] || undefined;
  assert(!(ad.startsAt && ad.endsAt) || ad.endsAt > ad.startsAt, "The end date must be after the start date.");
  if (data.contact) {
    const c = data.contact;
    const before = JSON.stringify([ad.contact.phones, ad.contact.whatsapp]);
    if (c.name !== undefined) ad.contact.name = c.name;
    if (c.userId !== undefined) {
      assert(!c.userId || (await User.exists({ _id: c.userId, status: "ACTIVE" })), "Select an active employee.");
      ad.contact.userId = c.userId || undefined;
    }
    if (c.phones) ad.contact.phones = [...new Set(c.phones.filter((p) => p.trim()).map(publicPhone))];
    if (c.whatsapp !== undefined) ad.contact.whatsapp = whatsappNumber(c.whatsapp);
    if (c.website !== undefined) ad.contact.website = httpsUrl(c.website);
    // Approval covers the exact numbers it was given for.
    if (before !== JSON.stringify([ad.contact.phones, ad.contact.whatsapp])) ad.contact.publicApproval = undefined;
    if (c.publicApproved === false) ad.contact.publicApproval = undefined;
    if (c.publicApproved && !ad.contact.publicApproval?.at) ad.contact.publicApproval = { by: req.actor, at: new Date() };
  }
  ad.updatedBy = req.actor;
}
// A live advertisement can be edited in place, but never into a state that
// could not be published.
const assertStillPublishable = (ad) => {
  if (ad.status !== "ACTIVE") return;
  const [problem] = publicationProblems(ad);
  assert(!problem, problem, 409, "AD_INCOMPLETE");
};
const assertRevision = (ad, revision) =>
  assert(revision === undefined || revision === ad.__v, "This advertisement changed. Reload and try again.", 409, "CONFLICT");

router.get("/", async (req, res) => {
  const query = z.object({ status: z.enum([...AD_STATUSES, ""]).optional(), brand: z.string().max(30).optional() }).parse({ status: req.query.status, brand: req.query.brand });
  const filter = { $and: [visible(req), { status: query.status || { $ne: "ARCHIVED" } }] };
  if (query.brand) filter.$and.push({ $or: [{ allBrands: true }, { brandCodes: query.brand.toUpperCase() }] });
  const ads = await Advertisement.find(filter).sort({ priority: -1, sortOrder: 1, createdAt: -1 }).limit(500).lean();
  const ids = ads.map((a) => a._id);
  const totals = await adTotals(ids, { since: dayKey(new Date(Date.now() - 29 * 86400000)) });
  res.json({
    items: ads.map((ad) => present(ad, totals.get(String(ad._id)))),
    can: { manage: may(req, P.advertisements.manage), publish: may(req, P.advertisements.publish) },
  });
});

router.get("/options", async (req, res) => {
  const brands = await Brand.find({ code: { $in: organizationBrands(req.user) } }).select("code name color").sort({ sortOrder: 1 }).lean();
  const mine = new Set(myBrands(req));
  res.json({ brands: brands.filter((b) => mine.has(b.code)), allBrands: brands.every((b) => mine.has(b.code)) });
});

router.post("/", requireManage, async (req, res) => {
  const { revision: _revision, ...data } = input.required({ name: true }).parse(req.body);
  const ad = new Advertisement({ createdBy: req.actor, name: data.name });
  await apply(ad, data, req);
  assertBrands(req, ad);
  await ad.save();
  await audit(req.actor, "ADVERTISEMENT_CREATED", "Advertisement", ad._id, undefined, { name: ad.name });
  res.status(201).json(present(ad));
});

router.get("/:id", async (req, res) => {
  const ad = await loadAd(req);
  const since = dayKey(new Date(Date.now() - 29 * 86400000));
  const [all, recent, brands] = await Promise.all([adTotals([ad._id]), adTotals([ad._id], { since }), adTotals([ad._id], { groupBy: "brandCode" })]);
  res.json({ ...present(ad, all.get(String(ad._id))), recent: recent.get(String(ad._id)), byBrand: brands });
});

router.patch("/:id", requireManage, async (req, res) => {
  const ad = await loadAd(req, { write: true });
  const { revision, ...data } = input.parse(req.body);
  assertRevision(ad, revision);
  // A change that is already public needs the same right as publishing it.
  assert(ad.status !== "ACTIVE" || may(req, P.advertisements.publish), "Pause this advertisement or ask someone who can publish to change it.", 403);
  await apply(ad, data, req);
  assertBrands(req, ad);
  assertStillPublishable(ad);
  await ad.save();
  await audit(req.actor, "ADVERTISEMENT_UPDATED", "Advertisement", ad._id, undefined, { fields: Object.keys(data) });
  res.json(present(ad));
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024, files: 1, fields: 2 },
  fileFilter: (_req, file, cb) => cb(null, ["image/jpeg", "image/png", "image/webp"].includes(file.mimetype)),
}).single("image");
const multipart = (req, res, next) =>
  upload(req, res, (error) => next(error ? new AppError("Upload a JPEG, PNG or WebP image of 12 MB or less.", 400, "INVALID_UPLOAD") : undefined));

// Uploads or replaces the creative. It is stored whole: resized for screens,
// never cropped, recolored or annotated.
router.post("/:id/image", requireManage, async (req, _res, next) => {
  await loadAd(req, { write: true });
  next();
}, multipart, async (req, res) => {
  const ad = await loadAd(req, { write: true });
  assert(ad.status !== "ACTIVE" || may(req, P.advertisements.publish), "Pause this advertisement or ask someone who can publish to change it.", 403);
  assert(req.file, "Choose an image to upload.");
  const asset = await storeImage(req.file.buffer, {
    purpose: "ADVERTISEMENT",
    visibility: "PUBLIC",
    brandCode: ad.advertiser?.brandCode,
    actor: req.actor,
    originalName: req.file.originalname,
    variantWidths: [480, 800, 1200],
  });
  const previous = ad.image?.assetId;
  ad.image = { assetId: asset._id, url: asset.url, width: asset.width, height: asset.height, variants: asset.variants.map(({ width, height, url }) => ({ width, height, url })) };
  ad.updatedBy = req.actor;
  try {
    await ad.save();
  } catch (error) {
    await discard(asset._id);
    throw error;
  }
  if (previous) await discard(previous);
  await audit(req.actor, "ADVERTISEMENT_IMAGE_REPLACED", "Advertisement", ad._id);
  res.json(present(ad));
});
async function discard(assetId) {
  const asset = await LandingAsset.findOneAndDelete({ _id: assetId, purpose: "ADVERTISEMENT" }).lean();
  if (asset) await removeAssetFiles(asset);
}

async function setStatus(req, res, status, action) {
  const ad = await loadAd(req, { write: true });
  if (status === "ACTIVE") {
    const problems = publicationProblems(ad);
    assert(!problems.length, problems.join(" "), 409, "AD_INCOMPLETE");
    ad.publishedAt ||= new Date();
  }
  ad.status = status;
  ad.updatedBy = req.actor;
  await ad.save();
  await audit(req.actor, action, "Advertisement", ad._id);
  res.json(present(ad));
}
router.post("/:id/publish", requirePublish, (req, res) => setStatus(req, res, "ACTIVE", "ADVERTISEMENT_PUBLISHED"));
router.post("/:id/pause", requirePublish, (req, res) => setStatus(req, res, "PAUSED", "ADVERTISEMENT_PAUSED"));
router.post("/:id/archive", requirePublish, (req, res) => setStatus(req, res, "ARCHIVED", "ADVERTISEMENT_ARCHIVED"));
router.post("/:id/restore", requirePublish, (req, res) => setStatus(req, res, "PAUSED", "ADVERTISEMENT_RESTORED"));

// Only a draft that was never public can be deleted; others are archived so
// their results stay readable.
router.delete("/:id", requireManage, async (req, res) => {
  const ad = await loadAd(req, { write: true });
  assert(ad.status === "DRAFT" && !ad.publishedAt, "Archive this advertisement instead: it has already been published.", 409);
  await Advertisement.deleteOne({ _id: ad._id });
  await AdvertisementDaily.deleteMany({ advertisementId: ad._id });
  if (ad.image?.assetId) await discard(ad.image.assetId);
  await audit(req.actor, "ADVERTISEMENT_DELETED", "Advertisement", ad._id, undefined, { name: ad.name });
  res.status(204).end();
});

// A sample tracking page showing this advertisement, published or not.
router.get("/:id/preview", async (req, res) => {
  const ad = await loadAd(req);
  const mine = myBrands(req);
  const brand = String(req.query.brand || "").toUpperCase();
  const code = mine.includes(brand) ? brand : [ad.allBrands ? null : ad.brandCodes.find((b) => mine.includes(b)), mine[0]].find(Boolean);
  assert(code, "No brand page to preview.", 409);
  const lang = TRACKING_LANGUAGE_KEYS.includes(req.query.lang) ? req.query.lang : "";
  const token = sign({ o: String(req.organization._id), b: code, a: String(ad._id), e: Date.now() + 3600000 });
  res.json({ url: `/t-preview/${token}?stage=SHIPPED${lang ? `&lang=${lang}` : ""}#ads` });
});

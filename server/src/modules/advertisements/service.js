import { createHash } from "node:crypto";
import { assert } from "../../errors.js";
import { normalizeWhatsApp, whatsAppUrl } from "../../domain/whatsapp.js";
import { AD_EVENTS, MAX_ADS_PER_PAGE } from "../../../../shared/customerTracking.js";
import { dayKey, isAutomatedRequest } from "../landing/counters.js";
import { Advertisement, AdvertisementDaily } from "./models.js";

// Public numbers may be landlines, short numbers or international ones.
export function publicPhone(value) {
  const shown = String(value || "").trim().replace(/\s+/g, " ");
  const digits = shown.replace(/[^\d+]/g, "");
  assert(/^\+?\d{4,15}$/.test(digits) && /^[\d\s().+-]+$/.test(shown), "Enter a valid phone number.");
  return shown;
}
export const telUrl = (phone) => `tel:${phone.replace(/[^\d+]/g, "")}`;
export const whatsappNumber = (value) => normalizeWhatsApp(value);

export function httpsUrl(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  let url;
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:/i.test(text) ? text : `https://${text}`);
  } catch {
    url = null;
  }
  assert(url && url.protocol === "https:" && url.hostname.includes(".") && !url.username && !url.password, "Enter a secure web address (https://…).");
  return url.href;
}

// What is still missing before an advertisement can be shown.
export function publicationProblems(ad) {
  const c = ad.contact || {};
  return [
    !ad.image?.url && "Upload the advertisement image.",
    !c.phones?.length && !c.whatsapp && "Add a phone or WhatsApp number.",
    (c.phones?.length || c.whatsapp) && !c.publicApproval?.at && "Confirm that the contact numbers may be shown publicly.",
    !ad.allBrands && !ad.brandCodes?.length && "Choose at least one brand page.",
    ad.startsAt && ad.endsAt && ad.endsAt <= ad.startsAt && "The end date must be after the start date.",
  ].filter(Boolean);
}

// Live state shown to administrators: the saved status plus the schedule.
export function displayState(ad, now = new Date()) {
  if (ad.status !== "ACTIVE") return ad.status;
  if (ad.endsAt && ad.endsAt <= now) return "EXPIRED";
  if (ad.startsAt && ad.startsAt > now) return "SCHEDULED";
  return "ACTIVE";
}

const productTypesOf = (order) => [
  ...new Set((order.items || []).map((i) => i.productType || (i.type === "PLAN" ? "SUBSCRIPTION" : "CUSTOMIZED"))),
];
const eligibleFilter = (brandCode, now) => ({
  status: "ACTIVE",
  "image.url": { $type: "string" },
  $and: [
    { $or: [{ allBrands: true }, { brandCodes: brandCode }] },
    { $or: [{ startsAt: null }, { startsAt: { $lte: now } }] },
    { $or: [{ endsAt: null }, { endsAt: { $gt: now } }] },
  ],
});
const matches = (ad, { stage, types }) =>
  (!ad.stages?.length || ad.stages.includes(stage)) &&
  (!ad.productTypes?.length || ad.productTypes.some((t) => types.includes(t)));
const spread = (seed, id) => createHash("sha256").update(`${seed}:${id}`).digest("hex");

// The advertisements of one tracking page. Higher priorities always come
// first. Rotation shares the places among advertisements of equal priority,
// by customer and day: the same customer sees the same selection on every
// refresh and language of that day.
export async function adsForPage({ order, journey, profile, seed, now = new Date() }) {
  if (journey.sensitive || !profile.ads.enabled) return [];
  const types = productTypesOf(order);
  const day = dayKey(now);
  const ads = (await Advertisement.find(eligibleFilter(profile.brandCode, now)).lean()).filter((ad) => matches(ad, { stage: journey.stage, types }));
  const tie = profile.ads.rotate
    ? (a, b) => spread(`${seed}:${day}`, a._id).localeCompare(spread(`${seed}:${day}`, b._id))
    : (a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt;
  const chosen = ads.sort((a, b) => b.priority - a.priority || tie(a, b)).slice(0, Math.min(profile.ads.max, MAX_ADS_PER_PAGE));
  // Chosen advertisements appear in their configured order.
  return chosen.sort((a, b) => b.priority - a.priority || a.sortOrder - b.sortOrder || a.createdAt - b.createdAt).map(publicAd);
}

// The only advertisement fields a customer's browser receives. The
// responsible person's name stays internal.
export function publicAd(ad) {
  const c = ad.contact || {};
  return {
    id: String(ad._id),
    image: ad.image,
    alt: ad.altText || ad.advertiser?.name || "",
    phones: (c.phones || []).map((phone) => ({ label: phone, url: telUrl(phone) })),
    whatsapp: c.whatsapp ? whatsAppUrl(c.whatsapp) : null,
    website: c.website || null,
  };
}

// Counts one interaction per page visit. The memory below only prevents
// double counting; it holds a hash for half an hour and is never stored.
const seen = new Map();
const WINDOW_MS = 30 * 60000;
export function firstTime(key, now = Date.now()) {
  if (seen.size > 20000) for (const [k, at] of seen) if (now - at > WINDOW_MS) seen.delete(k);
  if (seen.size > 40000) seen.clear();
  const hash = createHash("sha256").update(key).digest("base64url");
  if (now - (seen.get(hash) || 0) < WINDOW_MS) return false;
  seen.set(hash, now);
  return true;
}
export async function countAdEvent({ adId, kind, brandCode, visit, req }) {
  const field = AD_EVENTS[kind];
  if (!field || !/^[a-f\d]{24}$/i.test(String(adId)) || isAutomatedRequest(req)) return false;
  // Only an advertisement this page could really be showing is counted.
  if (!(await Advertisement.exists({ _id: adId, ...eligibleFilter(brandCode, new Date()) }))) return false;
  if (!firstTime(`${visit}:${adId}:${kind}`)) return false;
  await AdvertisementDaily.updateOne({ advertisementId: adId, brandCode, day: dayKey() }, { $inc: { [field]: 1 } }, { upsert: true });
  return true;
}

const FIELDS = Object.values(AD_EVENTS);
const zero = () => Object.fromEntries(FIELDS.map((f) => [f, 0]));
export async function adTotals(ids, { since, groupBy } = {}) {
  const rows = await AdvertisementDaily.aggregate([
    { $match: { advertisementId: { $in: ids }, ...(since ? { day: { $gte: since } } : {}) } },
    {
      $group: {
        _id: groupBy ? { ad: "$advertisementId", by: `$${groupBy}` } : { ad: "$advertisementId" },
        ...Object.fromEntries(FIELDS.map((f) => [f, { $sum: `$${f}` }])),
      },
    },
    { $sort: { "_id.by": 1 } },
  ]);
  if (groupBy) return rows.map(({ _id, ...totals }) => ({ key: _id.by, ...totals }));
  const byId = new Map(rows.map(({ _id, ...totals }) => [String(_id.ad), totals]));
  return new Map(ids.map((id) => [String(id), byId.get(String(id)) || zero()]));
}

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { config } from "../../config.js";
import { assert } from "../../errors.js";
import { runUnscoped, withOrganization } from "../../core/tenancy/context.js";
import { Brand, Organization } from "../../core/tenancy/models.js";
import { isLegacyOrganization, LEGACY_ORGANIZATION_ID } from "../../core/tenancy/legacy.js";
import { Order, Shipment } from "../../models/index.js";
import { TrackingEvent } from "../../models/tracking.js";
import { Workflow } from "../workflows/model.js";
import { CatalogItem } from "../catalog/model.js";
import { CRAFT_KEYS } from "../../../../shared/customerTracking.js";
import { BrandTrackingProfile, CustomerTrackingLink } from "./models.js";
import { buildJourney } from "./journey.js";

// ---------------------------------------------------------------------------
// Signing (preview links and the cookie that unmasks delivery details)

const processSecret = randomBytes(32).toString("hex");
const signingKey = () =>
  createHmac("sha256", process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY || process.env.SESSION_SECRET || processSecret)
    .update("customer-tracking-v1")
    .digest();
export function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${createHmac("sha256", signingKey()).update(body).digest("base64url")}`;
}
export function verify(value) {
  if (typeof value !== "string" || value.length > 600 || !/^[\w-]+\.[\w-]+$/.test(value)) return null;
  const [body, signature] = value.split(".");
  const expected = createHmac("sha256", signingKey()).update(body).digest();
  const given = Buffer.from(signature, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    return data.e > Date.now() ? data : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Brand tracking page

export const DEFAULT_COLOR = "#33415c";
const EMPTY = { enabled: true, displayName: "", messages: [], artwork: [], support: {}, socials: {}, website: "", privacyUrl: "", publicOrigin: "", showProductImages: false, ads: { enabled: true, max: 3, rotate: true } };

// Brand record merged with its tracking page settings. A brand that never
// opened the settings gets a working page with its name and color.
export async function brandProfile(brandCode) {
  const [brand, saved] = await Promise.all([
    Brand.findOne({ code: brandCode }).lean(),
    BrandTrackingProfile.findOne({ brandCode }).lean(),
  ]);
  return mergeProfile(brand, saved, brandCode);
}
export function mergeProfile(brand, saved, brandCode = brand?.code) {
  return {
    ...EMPTY,
    ...(saved || {}),
    ads: { ...EMPTY.ads, ...(saved?.ads || {}) },
    support: saved?.support || {},
    socials: saved?.socials || {},
    brandCode,
    name: saved?.displayName || brand?.name || brandCode,
    primaryColor: saved?.primaryColor || brand?.color || DEFAULT_COLOR,
    craft: CRAFT_KEYS.includes(saved?.craft) ? saved.craft : brandCode === "LOGIX" ? "nfc" : "generic",
    defaultLanguage: saved?.defaultLanguage || "ar",
  };
}

// The brand whose page an order opens: the brand of the first item that
// ships, else of the first item.
export function orderBrand(order) {
  const items = order.items || [];
  const shipped = items.find((i) => (i.requiresShipping ?? i.type === "PRODUCT"));
  return (shipped || items[0])?.business || order.brandCodes?.[0];
}

export const trackingOrigin = (profile) =>
  (profile?.publicOrigin || process.env.TRACKING_PUBLIC_ORIGIN || process.env.LANDING_PUBLIC_ORIGIN || config.clientUrl).replace(/\/$/, "");
export const trackingUrl = (profile, token) => `${trackingOrigin(profile)}/t/${token}`;

// ---------------------------------------------------------------------------
// Links

// 144 random bits: unguessable, and unrelated to the order number.
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{24}$/;
const newToken = () => randomBytes(18).toString("base64url");
export const linkFor = (orderId) => CustomerTrackingLink.findOne({ orderId }).select("+token");

// The order's link, created on first use.
export async function ensureLink(order, actor) {
  assert(order && !order.deletedAt, "Deleted orders have no tracking page.", 409);
  const existing = await linkFor(order._id);
  if (existing) return existing;
  try {
    await CustomerTrackingLink.create({ orderId: order._id, token: newToken(), createdBy: actor });
  } catch (error) {
    // Two employees opened it at once: both get the same link.
    if (error.code !== 11000) throw error;
  }
  return linkFor(order._id);
}
export async function regenerateLink(order, actor) {
  await ensureLink(order, actor);
  return CustomerTrackingLink.findOneAndUpdate(
    { orderId: order._id },
    { $set: { token: newToken(), regeneratedAt: new Date(), failedVerifications: 0 }, $unset: { revokedAt: 1, revokedBy: 1, lockedUntil: 1 } },
    { new: true },
  ).select("+token");
}
export const revokeLink = (order, actor) =>
  CustomerTrackingLink.findOneAndUpdate({ orderId: order._id }, { $set: { revokedAt: new Date(), revokedBy: actor } }, { new: true }).select("+token");

// ---------------------------------------------------------------------------
// Public resolution

const ORDER_FIELDS =
  "organizationId orderNumber customer requiresShipping location items brandCodes deliveryCharged productRevenue totalOrderValue delivery payment refundedAmount tamqoActivatedAt workflow status statusHistory tracking images createdAt importedAt deletedAt revision businessType";

export async function loadJourney(order) {
  const [shipment, events, workflow] = await Promise.all([
    Shipment.findOne({ orderId: order._id }).select("tracking status syncStatus lastSyncedAt uncertain agencyName pickupHubName").lean(),
    order.tracking ? TrackingEvent.find({ orderId: order._id, newStage: "AT_PRODUCTION" }).select("previousStage newStage at").lean() : [],
    order.workflow?.workflowId ? Workflow.findById(order.workflow.workflowId).lean() : null,
  ]);
  return { shipment, journey: buildJourney(order, { shipment, events, workflow }) };
}

// Resolves a token to everything the page may use, inside the organization
// that owns the order. An unknown, revoked or disabled link answers the same
// way, so nothing can be learned by trying tokens.
export async function resolveToken(token, fn) {
  if (!TOKEN_PATTERN.test(String(token || ""))) return null;
  const link = await runUnscoped(() => CustomerTrackingLink.findOne({ token, revokedAt: null }).select("+token").lean());
  if (!link) return null;
  const organizationId = link.organizationId ?? LEGACY_ORGANIZATION_ID;
  const organization = await runUnscoped(() => Organization.findById(organizationId).select("status currency legacy").lean());
  if (organization ? organization.status !== "ACTIVE" : !isLegacyOrganization(organizationId)) return null;
  return withOrganization(organizationId, async () => {
    const order = await Order.findOne({ _id: link.orderId, deletedAt: { $exists: false } }).select(ORDER_FIELDS).lean();
    if (!order) return null;
    const profile = await brandProfile(orderBrand(order));
    if (!profile.enabled) return null;
    return fn({ link, order, profile, currency: organization?.currency || "DZD", organizationId, ...(await loadJourney(order)) });
  });
}

// Changes whenever the customer would see something different.
export const pageVersion = ({ order, journey }) =>
  createHash("sha256").update(JSON.stringify([order.revision, journey.steps, journey.exception, journey.carrierCheckedAt])).digest("base64url").slice(0, 16);

// Catalog photos of the ordered items (universal catalog only), when the
// brand allows them on its page.
export async function productImages(order, profile) {
  if (!profile.showProductImages) return new Map();
  const rows = await CatalogItem.find({ _id: { $in: (order.items || []).map((i) => i.catalogItemId) } }).select("images").lean();
  return new Map(
    rows
      .map((r) => [String(r._id), r.images?.find((i) => /^(https:\/\/res\.cloudinary\.com\/|\/lp-assets\/)/.test(i.url || ""))?.url])
      .filter(([, url]) => url),
  );
}

// ---------------------------------------------------------------------------
// Unmasking delivery details with the last digits of the order's phone

export const MAX_ATTEMPTS = 5;
const LOCK_MS = 30 * 60000;
export const UNLOCK_MS = 60 * 60000;
const tail = (phone) => String(phone || "").replace(/\D/g, "").slice(-4);

export async function verifyPhone(link, order, digits) {
  if (link.lockedUntil && link.lockedUntil > new Date()) return "locked";
  const given = String(digits || "").replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/\D/g, "");
  const valid = [order.customer?.phoneA, order.customer?.phoneB].map(tail).filter((d) => d.length === 4);
  // The attempt is counted before it is compared, so parallel guesses cannot
  // exceed the limit.
  const counted = await CustomerTrackingLink.findOneAndUpdate(
    { _id: link._id, $or: [{ lockedUntil: null }, { lockedUntil: { $lte: new Date() } }] },
    { $inc: { failedVerifications: 1 } },
    { new: true },
  ).lean();
  if (!counted) return "locked";
  if (counted.failedVerifications <= MAX_ATTEMPTS && given.length === 4 && valid.includes(given)) {
    await CustomerTrackingLink.updateOne({ _id: link._id }, { $set: { failedVerifications: 0 }, $unset: { lockedUntil: 1 } });
    return "ok";
  }
  if (counted.failedVerifications >= MAX_ATTEMPTS) {
    await CustomerTrackingLink.updateOne({ _id: link._id }, { $set: { failedVerifications: 0, lockedUntil: new Date(Date.now() + LOCK_MS) } });
    return "locked";
  }
  return "failed";
}
export const unlockCookie = (link) => sign({ l: String(link._id), t: link.token.slice(0, 8), e: Date.now() + UNLOCK_MS });
export const unlocked = (link, value) => {
  const data = verify(value);
  return Boolean(data && data.l === String(link._id) && data.t === link.token.slice(0, 8));
};

const maskName = (name) => {
  const [first = "", ...rest] = String(name || "").trim().split(/\s+/);
  return [first, ...rest.map((part) => `${[...part][0]}.`)].join(" ");
};
// Keeps the operator prefix only: the last digits are what unlocks the page.
const maskPhone = (phone) => {
  const digits = String(phone || "").replace(/\s/g, "");
  return digits ? `${digits.slice(0, digits.startsWith("+") ? 5 : 4)} •• •• ••` : "";
};

// Exactly what the browser may receive. Everything else on the order stays
// on the server, including the unmasked values while the page is locked.
export function publicOrder({ order, journey, shipment }, { open = false, images = new Map() } = {}) {
  const c = order.customer || {};
  const payment = order.payment || {};
  const paid = (payment.amountPaidOnline || 0) + (payment.amountCollected || 0);
  const remaining = Math.max(0, Math.round((order.totalOrderValue - paid) * 100) / 100);
  // The courier's collection is recorded after delivery: a delivered order
  // never asks the customer to pay again.
  const settled = journey.exception === "CANCELLED" || ["RETURNING", "RETURNED"].includes(journey.exception) || (journey.complete && remaining > 0);
  return {
    reference: order.orderNumber,
    open,
    customer: {
      name: open ? c.name : maskName(c.name),
      phone: open ? c.phoneA : maskPhone(c.phoneA),
      phone2: c.phoneB ? (open ? c.phoneB : maskPhone(c.phoneB)) : "",
    },
    delivery: journey.ships
      ? {
          wilaya: order.location?.wilayaName || "",
          commune: order.location?.commune || "",
          address: open ? order.location?.address || "" : null,
          method: order.delivery?.type || null,
          office: order.delivery?.type === "STOP_DESK" ? order.delivery?.pickupHubName || shipment?.pickupHubName || "" : "",
          agency: order.delivery?.agencyName || shipment?.agencyName || "",
          tracking: shipment?.tracking ? (open ? shipment.tracking : null) : undefined,
        }
      : null,
    items: (order.items || []).map((i) => ({
      name: i.name,
      quantity: i.quantity,
      specifications: i.specifications || "",
      subtotal: i.subtotal,
      image: images.get(String(i.catalogItemId)) || null,
    })),
    money: {
      subtotal: order.productRevenue,
      delivery: journey.ships || order.deliveryCharged > 0 ? order.deliveryCharged : null,
      total: order.totalOrderValue,
      paid: paid > 0 ? paid : settled ? null : 0,
      remaining: settled ? null : remaining,
    },
  };
}

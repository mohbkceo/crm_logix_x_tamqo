import express, { Router } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { withOrganization } from "../../core/tenancy/context.js";
import { Brand } from "../../core/tenancy/models.js";
import { cloudinaryStorage, IMAGE_TYPES } from "../../services/cloudinaryStorage.js";
import { mediaPath } from "../../services/mediaStorage.js";
import { AD_EVENTS, CUSTOMER_EXCEPTIONS, CUSTOMER_STAGES, TRACKING_LANGUAGE_KEYS } from "../../../../shared/customerTracking.js";
import { Advertisement } from "../advertisements/models.js";
import { adsForPage, countAdEvent, publicAd } from "../advertisements/service.js";
import { isAutomatedRequest } from "../landing/counters.js";
import { uiText } from "./copy.js";
import { buildJourney } from "./journey.js";
import { CustomerTrackingLink } from "./models.js";
import { renderNotice, renderPage } from "./render.js";
import { sampleOrder } from "./sample.js";
import { brandProfile, pageVersion, productImages, publicOrder, resolveToken, TOKEN_PATTERN, unlockCookie, unlocked, UNLOCK_MS, verify, verifyPhone } from "./service.js";

// Public order tracking (/t/<token>): customer-facing, no ERP session, and
// read-only for the order. Only anonymous counters and the phone check write
// anything, and never to the order itself.
export const customerTrackingPublicRoutes = Router();
const router = customerTrackingPublicRoutes;

const STATIC = path.resolve(import.meta.dirname, "public");
const FONTS = path.resolve(import.meta.dirname, "../../../../landing-pages/nfc-plaques/public/fonts");
const COOKIE = "trk_open";
const test = process.env.NODE_ENV === "test";

router.use(
  "/t-static",
  (_req, res, next) => {
    res.set("Cache-Control", "public, max-age=31536000, immutable");
    next();
  },
  express.static(STATIC, { index: false, fallthrough: true }),
  express.static(FONTS, { index: false, fallthrough: false }),
);

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https://res.cloudinary.com",
  "font-src 'self'",
  "connect-src 'self'",
  "form-action 'self'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
].join("; ");
router.use(["/t", "/t-preview"], (_req, res, next) => {
  res.set({
    "Content-Security-Policy": CSP,
    "X-Frame-Options": "SAMEORIGIN",
    "X-Robots-Tag": "noindex, nofollow, noarchive, noimageindex",
    // The address is the key: it is never sent to another site.
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "private, no-store",
  });
  next();
});

// The API runs behind one proxy, so the socket address is the proxy's. The
// visitor is the address that proxy reports, never the first (spoofable) one.
const visitor = (req) => {
  const reported = req.get("x-real-ip") || String(req.get("x-forwarded-for") || "").split(",").at(-1);
  return ipKeyGenerator(String(reported || "").trim() || req.ip || "unknown");
};
const language = (value) => (TRACKING_LANGUAGE_KEYS.includes(value) ? value : null);
const limiter = (limit, windowMs = 60000) =>
  rateLimit({
    windowMs,
    limit: test ? 10000 : limit,
    keyGenerator: visitor,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) => res.status(429).type("html").send(renderNotice("busy", language(req.query.lang) || "ar")),
  });
router.use(["/t", "/t-preview"], limiter(90));

const unavailable = (req, res) => res.status(404).type("html").send(renderNotice("unavailable", language(req.query.lang) || "ar"));
const cookieOf = (req) => String(req.get("cookie") || "").split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
const isPreview = (req) => req.query.preview === "1";

router.get("/t/:token", async (req, res) => {
  const { token } = req.params;
  const page = await resolveToken(token, async (found) => {
    const { link, order, journey, shipment, profile, currency } = found;
    const lang = language(req.query.lang) || profile.defaultLanguage;
    const open = unlocked(link, cookieOf(req));
    const [ads, images] = await Promise.all([adsForPage({ order, journey, profile, seed: String(link._id) }), productImages(order, profile)]);
    const data = publicOrder({ order, journey, shipment }, { open, images });
    const approved = new Set((link.imageIds || []).map(String));
    const keep = (extra = {}) => new URLSearchParams({ lang, ...(isPreview(req) ? { preview: "1" } : {}), ...extra });
    if (!isPreview(req) && !isAutomatedRequest(req))
      CustomerTrackingLink.updateOne({ _id: link._id }, { $inc: { views: 1 }, $set: { lastViewedAt: new Date() } }, { timestamps: false }).catch(() => {});
    return renderPage({
      view: { profile, journey, data, currency },
      ads,
      lang,
      notice: { failed: uiText(lang).unlockFailed, locked: uiText(lang).unlockLocked }[req.query.verify] || "",
      media: (order.images || []).filter((i) => approved.has(String(i._id))).map((i) => `/t/${token}/photos/${i._id}`),
      preview: isPreview(req),
      href: (l) => `/t/${token}?${keep({ lang: l })}`,
      verifyUrl: `/t/${token}/verify?${keep()}`,
      version: pageVersion(found),
    });
  });
  if (!page) return unavailable(req, res);
  res.type("html").send(page);
});

// A short fingerprint, so an open page reloads only when something changed.
router.get("/t/:token/version", async (req, res) => {
  const version = await resolveToken(req.params.token, pageVersion);
  res.status(version ? 200 : 404).json({ version });
});

router.post("/t/:token/verify", limiter(20, 10 * 60000), express.urlencoded({ extended: false, limit: "1kb" }), async (req, res) => {
  const { token } = req.params;
  const result = await resolveToken(token, async ({ link, order, profile }) => ({
    outcome: await verifyPhone(link, order, req.body?.digits),
    cookie: unlockCookie(link),
    lang: language(req.query.lang) || profile.defaultLanguage,
  }));
  if (!result) return unavailable(req, res);
  const query = new URLSearchParams({ lang: result.lang, ...(isPreview(req) ? { preview: "1" } : {}), ...(result.outcome === "ok" ? {} : { verify: result.outcome }) });
  if (result.outcome === "ok")
    res.cookie(COOKIE, result.cookie, { path: `/t/${token}`, httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: UNLOCK_MS, encode: String });
  res.redirect(303, `/t/${token}?${query}#details`);
});

// Order photos an employee approved for this customer.
router.get("/t/:token/photos/:imageId", async (req, res) => {
  const image = await resolveToken(req.params.token, ({ link, order }) =>
    link.imageIds?.some((i) => String(i) === req.params.imageId) ? order.images?.find((i) => String(i._id) === req.params.imageId) : null,
  );
  if (!image) return res.status(404).end();
  res.set("Cache-Control", "private, max-age=600");
  const local = () => res.type("image/webp").sendFile(mediaPath(image.key), (error) => error && !res.headersSent && res.status(404).end());
  if (!image.public_id) return local();
  try {
    const remote = await cloudinaryStorage.read(image);
    const mime = String(remote.headers["content-type"] || "").split(";")[0];
    if (![...IMAGE_TYPES, "image/avif"].includes(mime)) {
      remote.data.destroy();
      throw new Error("Invalid image response");
    }
    res.type(mime);
    await pipeline(remote.data, res);
  } catch {
    if (res.headersSent) return res.destroy();
    if (image.key) return local();
    res.status(502).end();
  }
});

// Anonymous advertisement counters. The answer never says what was counted.
router.post("/t/:token/events", express.json({ limit: "1kb" }), async (req, res) => {
  const { ad, kind } = req.body || {};
  if (TOKEN_PATTERN.test(req.params.token) && AD_EVENTS[kind] && !isPreview(req))
    await resolveToken(req.params.token, ({ link, profile, journey }) =>
      journey.sensitive ? null : countAdEvent({ adId: String(ad), kind, brandCode: profile.brandCode, visit: String(link._id), req }),
    ).catch(() => {});
  res.status(204).end();
});

// ---------------------------------------------------------------------------
// Signed sample page for administrators: invented order, real brand settings.

router.get("/t-preview/:token", async (req, res) => {
  const claims = verify(req.params.token);
  if (!claims?.b || !/^[a-f\d]{24}$/i.test(claims.o || "")) return unavailable(req, res);
  const page = await withOrganization(claims.o, async () => {
    if (!(await Brand.exists({ code: claims.b }))) return null;
    const profile = await brandProfile(claims.b);
    const lang = language(req.query.lang) || profile.defaultLanguage;
    const pick = (list, value) => (list.includes(value) ? value : null);
    const kind = pick(["CUSTOM", "PHYSICAL", "SUBSCRIPTION", "SERVICE"], req.query.kind) || "CUSTOM";
    const stage = pick(CUSTOMER_STAGES, req.query.stage) || "PRODUCTION";
    const exception = pick(CUSTOMER_EXCEPTIONS, req.query.exception);
    const { order, shipment, events } = sampleOrder({ brandCode: claims.b, kind, stage, exception, lang });
    const journey = buildJourney(order, { shipment, events });
    const ad = claims.a ? await Advertisement.findById(claims.a).lean() : null;
    const ads = ad ? (ad.image?.url ? [publicAd(ad)] : []) : await adsForPage({ order, journey, profile, seed: claims.b });
    const query = (l) => new URLSearchParams({ ...Object.fromEntries(Object.entries({ kind, stage, exception }).filter(([, v]) => v)), lang: l });
    return renderPage({
      view: { profile, journey, data: publicOrder({ order, journey, shipment }, { open: true }), currency: "DZD" },
      ads,
      lang,
      preview: true,
      href: (l) => `/t-preview/${req.params.token}?${query(l)}`,
    });
  });
  if (!page) return unavailable(req, res);
  res.type("html").send(page);
});

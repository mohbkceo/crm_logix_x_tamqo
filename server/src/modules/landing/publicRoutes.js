import express, { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { runUnscoped, withOrganization } from "../../core/tenancy/context.js";
import { Organization } from "../../core/tenancy/models.js";
import { Wilaya } from "../../models/index.js";
import { DeliveryRate } from "../../models/delivery.js";
import { MetaWorkspace } from "../../models/meta.js";
import { resolveCatalogItem } from "../../services/catalogService.js";
import {
  createIntakeOrder,
  deliveryAgencyFor,
  findPage,
  itemShips,
  publicIntakeConfig,
  trackingProfile,
  unavailableMethods,
} from "../../services/intake/intakeService.js";
import { signAssignment, verifyAssignment } from "../../services/landing/builtinPages.js";
import { LandingAsset, LandingPage, LandingPageVersion } from "./models.js";
import { assetRoot, localKey } from "./assetStore.js";
import { countLandingEvent } from "./counters.js";
import { pageUrl, previewSnapshot } from "./service.js";
import { uiCopy } from "./copy.js";
import { SLUG_PATTERN } from "../../../../shared/landingStudio.js";

// Public studio landing pages (/lp/<slug>/), their signed draft preview
// (/lp-preview/<token>/) and their image files. Customer-facing: no ERP
// session, own CSP, and only what a browser may see. The checkout calls the
// same intake service as every other landing page.
export const studioPublicRoutes = Router();

const STATIC = path.resolve(import.meta.dirname, "public");
const FONTS = path.resolve(import.meta.dirname, "../../../../landing-pages/nfc-plaques/public/fonts");
const REGIONS = path.resolve(import.meta.dirname, "../../../../landing-pages/nfc-plaques/config/regions-58.json");
let regionsCache;
const regions = () => (regionsCache ??= existsSync(REGIONS) ? JSON.parse(readFileSync(REGIONS, "utf8")) : []);
const assetVersion = (() => {
  try {
    return createHash("sha256")
      .update(readFileSync(path.join(STATIC, "studio.js")))
      .update(readFileSync(path.join(STATIC, "studio.css")))
      .digest("hex")
      .slice(0, 10);
  } catch {
    return "1";
  }
})();

const csp = ({ framable = false } = {}) =>
  [
    "default-src 'self'",
    "script-src 'self' https://connect.facebook.net",
    "img-src 'self' data: https://res.cloudinary.com https://www.facebook.com",
    "connect-src 'self' https://www.facebook.com https://connect.facebook.net",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "frame-src https://www.facebook.com",
    `frame-ancestors ${framable ? "'self'" : "'none'"}`,
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join("; ");

const esc = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const jsonScript = (value) => JSON.stringify(value).replace(/</g, "\\u003c");

// ---------------------------------------------------------------------------
// Static files

studioPublicRoutes.use(
  "/lp-static",
  (req, res, next) => {
    res.set("Cache-Control", "public, max-age=31536000, immutable");
    next();
  },
  express.static(STATIC, { index: false, fallthrough: true }),
  express.static(FONTS, { index: false, fallthrough: false }),
);

// Composition files stored on local disk (development, or a volume). Only
// PUBLIC assets are served here; inputs stay behind the ERP session.
studioPublicRoutes.get("/lp-assets/:key", async (req, res) => {
  const key = String(req.params.key);
  if (!localKey.test(key)) return res.status(404).end();
  const asset = await runUnscoped(() =>
    LandingAsset.findOne({ driver: "LOCAL", visibility: "PUBLIC", $or: [{ key }, { "variants.key": key }] }).select("_id").lean(),
  );
  if (!asset) return res.status(404).end();
  res.set("Cache-Control", "public, max-age=31536000, immutable");
  res.type("image/webp").sendFile(path.join(assetRoot(), key), (error) => error && !res.headersSent && res.status(404).end());
});

// ---------------------------------------------------------------------------
// Draft preview tokens (signed, one hour, one page)

const previewKey = () =>
  createHmac("sha256", process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY || process.env.SESSION_SECRET || "")
    .update("landing-studio-preview-v1")
    .digest();
export function previewToken({ pageId, organizationId, ttlMs = 3600000 }) {
  const body = Buffer.from(JSON.stringify({ p: String(pageId), o: String(organizationId), e: Date.now() + ttlMs })).toString("base64url");
  return `${body}.${createHmac("sha256", previewKey()).update(body).digest("base64url")}`;
}
export function verifyPreviewToken(token) {
  if (typeof token !== "string" || token.length > 400 || !/^[\w-]+\.[\w-]+$/.test(token)) return null;
  const [body, sig] = token.split(".");
  const expected = createHmac("sha256", previewKey()).update(body).digest();
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!(data.e > Date.now()) || !/^[a-f\d]{24}$/i.test(data.p) || !/^[a-f\d]{24}$/i.test(data.o)) return null;
    return { pageId: data.p, organizationId: data.o };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Checkout configuration (ERP prices and delivery)

async function checkoutData(page, snapshot) {
  const offers = [];
  let ships = false;
  for (const offer of snapshot.checkout.offers) {
    const item = await resolveCatalogItem(page.brandCode, offer.catalogItemId, {}).catch(() => null);
    if (!item) continue;
    if (itemShips(page.brandCode, item)) ships = true;
    offers.push({ key: offer.key, label: offer.label, description: offer.description, price: offer.unitPrice ?? item.price, currency: item.currency || "DZD" });
  }
  const organization = await Organization.findById(page.organizationId).select("legacy country").lean();
  const legacy = organization?.legacy || page.organizationId == null;
  const shipping = ships ? "FULL" : legacy ? "LOCATION" : "NONE";
  let delivery = { rates: {}, unavailable: {} };
  let regionList = [];
  if (shipping !== "NONE") {
    const wilayas = await Wilaya.find({ active: true }).select("agencyId").lean();
    const active = new Set(wilayas.map((w) => w.agencyId));
    regionList = regions().filter(([code]) => active.has(code));
    if (ships) {
      const agency = await deliveryAgencyFor(page.brandCode);
      const byId = new Map(wilayas.map((w) => [String(w._id), w.agencyId]));
      if (agency)
        for (const r of await DeliveryRate.find({ agencyId: agency._id, active: true }).lean()) {
          const code = byId.get(String(r.wilayaId));
          if (!code) continue;
          delivery.rates[code] = { home: r.homePrice, desk: r.deskPrice };
          const blocked = unavailableMethods(r);
          if (blocked.length) delivery.unavailable[code] = blocked;
        }
    }
  }
  return { offers, shipping, delivery, regions: regionList, phoneCountry: organization?.country || "DZ" };
}

function trackingFor(found) {
  if (!found) return { pixelId: null, events: [], assignment: null };
  const config = publicIntakeConfig(found);
  const profile = trackingProfile(found.workspace, found.page, found.trackingWorkspace);
  return {
    pixelId: config.pixel?.pixelId || null,
    events: config.pixel?.events || [],
    assignment: profile ? signAssignment({ pageId: found.page._id, profileId: profile._id, datasetId: profile.pixelId }) : null,
  };
}

const configCache = new Map();
async function publicConfig(page, snapshot, { preview = false, versionId } = {}) {
  const key = `${page._id}:${versionId || "preview"}`;
  const hit = configCache.get(key);
  let data;
  if (!preview && hit && hit.at > Date.now() - 30000) data = hit.data;
  else {
    data = await checkoutData(page, snapshot);
    if (!preview) configCache.set(key, { at: Date.now(), data });
  }
  const found = preview ? null : await findPage(page._id);
  return {
    ...data,
    objective: snapshot.checkout.objective,
    ctaLabel: snapshot.checkout.ctaLabel || "",
    available: preview ? true : Boolean(found?.page?.intakeEnabled) && data.offers.length > 0,
    preview,
    language: snapshot.language,
    ui: uiCopy(snapshot.language),
    tracking: preview ? { pixelId: null, events: [], assignment: null } : trackingFor(found),
  };
}

// ---------------------------------------------------------------------------
// HTML

const srcset = (image) =>
  [...(image.variants || []).map((v) => `${esc(v.url)} ${v.width}w`), `${esc(image.url)} ${image.width}w`].join(", ");

function sectionHtml(section, i, ui, ctaLabel) {
  const heading = i === 0 ? "h1" : "h2";
  const label = esc(section.headline || section.label);
  const desktop = section.desktop;
  const mobile = section.mobile;
  const picture = mobile || desktop
    ? `<picture>
    ${desktop ? `<source media="(min-width: 900px)" srcset="${srcset(desktop)}" sizes="(min-width: 1440px) 1440px, 100vw" width="${desktop.width}" height="${desktop.height}">` : ""}
    <img src="${esc((mobile || desktop).url)}" srcset="${srcset(mobile || desktop)}" sizes="100vw" width="${(mobile || desktop).width}" height="${(mobile || desktop).height}"
      alt="${esc(section.altText || section.headline || "")}" ${i === 0 ? 'loading="eager" fetchpriority="high"' : 'loading="lazy" decoding="async"'}>
  </picture>`
    : "";
  const flag = section.unapproved?.length ? `<p class="preview-flag">Not approved: ${esc(section.unapproved.join(", ").toLowerCase())}</p>` : "";
  return `<section id="${esc(section.key)}" aria-labelledby="${esc(section.key)}-heading">
  <${heading} id="${esc(section.key)}-heading" class="sr-only">${label}</${heading}>
  ${flag}${picture}
  ${i === 0 ? `<div class="hero-actions"><a class="cta" href="#order" data-order-link="hero">${esc(ctaLabel || ui.heroCta)}<span aria-hidden="true">↓</span></a></div>` : ""}
</section>`;
}

function renderPage(snapshot, config, { url, preview = false }) {
  const ui = config.ui;
  const lead = snapshot.checkout.objective === "LEAD";
  const hero = snapshot.sections[0];
  const preload = (image, media, sizes) =>
    image ? `<link rel="preload" as="image" imagesrcset="${srcset(image)}" imagesizes="${sizes}" media="${media}" fetchpriority="high">` : "";
  const accent = /^#[0-9a-f]{6}$/i.test(snapshot.checkout.accentColor || "") ? snapshot.checkout.accentColor : "#293cad";
  const paper = /^#[0-9a-f]{6}$/i.test(snapshot.checkout.backgroundColor || "") ? snapshot.checkout.backgroundColor : "#faf3ed";
  const title = snapshot.seo.title || snapshot.name;
  const ogImage = hero?.desktop?.url || hero?.mobile?.url;
  const absolute = (u) => (u ? new URL(u, url).href : "");
  return `<!doctype html>
<html lang="${esc(snapshot.language)}" dir="${esc(snapshot.dir)}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${esc(title)}</title>
  ${snapshot.seo.description ? `<meta name="description" content="${esc(snapshot.seo.description)}">` : ""}
  ${preview ? '<meta name="robots" content="noindex, nofollow">' : `<link rel="canonical" href="${esc(url)}">`}
  <meta name="theme-color" content="${esc(paper)}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="${esc(snapshot.brand.name)}">
  <meta property="og:title" content="${esc(title)}">
  ${snapshot.seo.description ? `<meta property="og:description" content="${esc(snapshot.seo.description)}">` : ""}
  ${ogImage ? `<meta property="og:image" content="${esc(absolute(ogImage))}">` : ""}
  <meta property="og:url" content="${esc(url)}">
  ${preload(hero?.desktop, "(min-width: 900px)", "(min-width: 1440px) 1440px, 100vw")}
  ${preload(hero?.mobile || hero?.desktop, "(width < 900px)", "100vw")}
  <link rel="stylesheet" href="/lp-static/studio.css?v=${assetVersion}">
  <style>:root{--accent:${accent};--paper:${paper}}</style>
  <script type="module" src="/lp-static/studio.js?v=${assetVersion}"></script>
</head>
<body>
  ${preview ? `<div class="preview-bar" role="status">${esc(ui.previewNotice)}</div>` : ""}
  <a class="skip" href="#order" data-order-link="skip">${esc(ui.skip)}</a>
  <main>
    ${snapshot.sections.map((s, i) => sectionHtml(s, i, ui, snapshot.checkout.ctaLabel)).join("\n")}
    <section id="order" tabindex="-1" aria-labelledby="order-title" class="order">
      <div class="wrap">
        <div class="order-heading">
          <h2 id="order-title">${esc(snapshot.checkout.title || (lead ? ui.leadTitle : ui.orderTitle))}</h2>
          <p>${esc(snapshot.checkout.subtitle || (lead ? ui.leadIntro : ui.intro))}</p>
        </div>
        <div id="checkout"><noscript>${esc(ui.technical)}</noscript></div>
      </div>
    </section>
  </main>
  <div id="sticky-order" class="sticky-order" hidden>
    <a class="cta" href="#order" data-order-link="sticky">${esc(snapshot.checkout.ctaLabel || ui.sticky)}<span aria-hidden="true">↓</span></a>
  </div>
  <script id="checkout-config" type="application/json">${jsonScript(config)}</script>
</body>
</html>`;
}

const unavailable = (language = "ar-DZ") => {
  const ui = uiCopy(language);
  return `<!doctype html><html lang="${esc(language)}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>404</title><body style="font-family:system-ui,sans-serif;padding:2rem">${esc(ui.technical)}</body></html>`;
};

// ---------------------------------------------------------------------------
// Published pages

async function loadPublished(slug) {
  if (!SLUG_PATTERN.test(slug)) return null;
  const page = await runUnscoped(() => LandingPage.findOne({ slug, kind: "STUDIO", status: "PUBLISHED" }).lean());
  if (!page?.publishedVersionId) return null;
  return withOrganization(page.organizationId, async () => {
    const version = await LandingPageVersion.findOne({ _id: page.publishedVersionId, landingPageId: page._id }).lean();
    return version ? { page, version } : null;
  });
}

// Maps the page's checkout body to the ERP intake contract.
function intakeBody(body, req, config) {
  const s = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const a = body.attribution && typeof body.attribution === "object" ? body.attribution : {};
  const consent = body.consent === true;
  const forwarded = String(req.get("x-forwarded-for") || "").split(",")[0].trim();
  const region = regions().find(([code]) => code === s(body.wilaya, 4));
  const commune = region?.[2].find(([cid]) => cid === String(body.commune));
  return {
    regionError: config.shipping !== "NONE" && region && !commune,
    body: {
      items: [{ key: s(body.offer, 80), quantity: body.quantity }],
      customer: { name: s(body.name, 200), phone: s(body.phone, 40) },
      ...(config.shipping !== "NONE" && body.wilaya
        ? { shipping: { wilayaCode: s(body.wilaya, 4), commune: commune?.[1] || s(body.commune, 150), method: config.shipping === "FULL" ? body.method : "home" } }
        : {}),
      notes: s(body.message, 1000),
      expected: Number.isFinite(body.expected?.items) ? { items: body.expected.items } : undefined,
      consent,
      attribution: consent
        ? {
            utm_source: s(a.utm_source, 250), utm_medium: s(a.utm_medium, 250), utm_campaign: s(a.utm_campaign, 250),
            utm_content: s(a.utm_content, 250), utm_term: s(a.utm_term, 250), fbclid: s(a.fbclid, 500),
            campaign_id: s(a.campaign_id, 32), adset_id: s(a.adset_id, 32), ad_id: s(a.ad_id, 32),
            placement: s(a.placement, 100), lp_variant: s(a.lp_variant, 50),
            fbp: s(a.fbp, 200), fbc: s(a.fbc, 600), eventSourceUrl: s(a.eventSourceUrl, 2048),
          }
        : {},
      client: consent ? { ip: (forwarded || req.ip || "").replace(/^::ffff:/, "").slice(0, 45), userAgent: s(req.get("user-agent"), 500) } : {},
    },
  };
}
const PAGE_FIELDS = { name: "name", phone: "phone", wilaya: "wilaya", commune: "commune", method: "method", product: "offer", notes: "message" };

const pageHeaders = (framable) => (req, res, next) => {
  res.set("Content-Security-Policy", csp({ framable }));
  res.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.set("X-Frame-Options", framable ? "SAMEORIGIN" : "DENY");
  res.set("Cache-Control", "no-store");
  next();
};

const published = Router({ mergeParams: true });
published.use(pageHeaders(false));
published.get("/", async (req, res) => {
  const found = await loadPublished(req.params.slug);
  if (!found) return res.status(404).type("html").send(unavailable());
  const { page, version } = found;
  const html = await withOrganization(page.organizationId, async () => {
    const config = await publicConfig(page, version.snapshot, { versionId: version._id });
    countLandingEvent(page.organizationId, page._id, "visits", req);
    return renderPage(version.snapshot, config, { url: pageUrl(page) });
  });
  res.type("html").send(html);
});
published.get("/api/config", async (req, res) => {
  const found = await loadPublished(req.params.slug);
  if (!found) return res.status(404).json({ code: "generic" });
  res.json(await withOrganization(found.page.organizationId, () => publicConfig(found.page, found.version.snapshot, { versionId: found.version._id })));
});
published.post("/api/event", express.json({ limit: "1kb" }), async (req, res) => {
  if (req.body?.type === "checkout_start") {
    const found = await loadPublished(req.params.slug);
    if (found) countLandingEvent(found.page.organizationId, found.page._id, "checkoutStarts", req);
  }
  res.status(204).end();
});
published.post(
  "/api/orders",
  rateLimit({ windowMs: 10 * 60000, limit: process.env.NODE_ENV === "test" ? 1000 : 20, standardHeaders: true, legacyHeaders: false, message: { code: "generic" } }),
  express.json({ limit: "16kb" }),
  async (req, res) => {
    const key = String(req.get("Idempotency-Key") || "");
    if (!/^[a-f\d-]{36}$/i.test(key) || !req.body || typeof req.body !== "object" || Array.isArray(req.body))
      return res.status(400).json({ code: "generic" });
    const loaded = await loadPublished(req.params.slug);
    if (!loaded) return res.status(503).json({ code: "generic" });
    const { page, version } = loaded;
    await withOrganization(page.organizationId, async () => {
      const found = await findPage(page._id);
      if (!found?.page.intakeEnabled) return res.status(503).json({ code: "generic" });
      const config = await publicConfig(page, version.snapshot, { versionId: version._id });
      const { body, regionError } = intakeBody(req.body, req, config);
      if (regionError) return res.status(422).json({ errors: { commune: "commune" } });
      const pinned = verifyAssignment(req.body.assignment, { pageId: page._id });
      try {
        const result = await createIntakeOrder(found, body, key, { pinned, version: { id: String(version._id), number: version.number } });
        res.status(result.created ? 201 : 200).json({
          reference: result.order.orderNumber,
          total: result.order.totalOrderValue,
          items: result.order.productRevenue,
          currency: "DZD",
        });
      } catch (error) {
        if (error.code === "INTAKE_INVALID" && error.errors)
          return res.status(422).json({ errors: Object.fromEntries(Object.entries(error.errors).map(([f, c]) => [PAGE_FIELDS[f] || "offer", c])) });
        if (error.code === "INTAKE_PRICE") return res.status(409).json({ code: "price" });
        if (String(error.code || "").startsWith("INTAKE_") && error.status >= 400 && error.status < 500)
          return res.status(error.status).json({ code: "generic" });
        const ref = randomUUID();
        console.error("[LANDING] Studio checkout failed", page.slug, ref, error.name, error.code || "");
        await MetaWorkspace.updateOne(
          { _id: found.workspace._id, "pages._id": page._id },
          {
            $set: {
              "pages.$.health.lastErrorAt": new Date(),
              "pages.$.health.lastError": error.status >= 400 && error.status < 500
                ? `Checkout rejected by the ERP: ${String(error.message).slice(0, 200)} (ref ${ref})`
                : `Checkout failed (${error.name}, ref ${ref})`,
            },
          },
        ).catch(() => {});
        res.status(503).json({ code: "generic" });
      }
    });
  },
);

studioPublicRoutes.get("/lp/:slug", (req, res, next) =>
  req.originalUrl.split("?")[0] === `/lp/${req.params.slug}` && SLUG_PATTERN.test(req.params.slug)
    ? res.redirect(301, `/lp/${req.params.slug}/${req.originalUrl.includes("?") ? "?" + req.originalUrl.split("?")[1] : ""}`)
    : next(),
);
studioPublicRoutes.use("/lp/:slug", published);

// ---------------------------------------------------------------------------
// Draft preview (ERP editor, iframe)

const preview = Router({ mergeParams: true });
preview.use(pageHeaders(true));
async function loadPreview(token) {
  const claims = verifyPreviewToken(token);
  if (!claims) return null;
  return withOrganization(claims.organizationId, async () => {
    const page = await LandingPage.findById(claims.pageId).lean();
    if (!page || page.kind !== "STUDIO") return null;
    return { page, snapshot: await previewSnapshot(page) };
  });
}
preview.get("/", async (req, res) => {
  const found = await loadPreview(req.params.token);
  if (!found) return res.status(404).type("html").send(unavailable());
  const html = await withOrganization(found.page.organizationId, async () =>
    renderPage(found.snapshot, await publicConfig(found.page, found.snapshot, { preview: true }), { url: pageUrl(found.page), preview: true }),
  );
  res.type("html").send(html);
});
preview.get("/api/config", async (req, res) => {
  const found = await loadPreview(req.params.token);
  if (!found) return res.status(404).json({ code: "generic" });
  res.json(await withOrganization(found.page.organizationId, () => publicConfig(found.page, found.snapshot, { preview: true })));
});
preview.post("/api/orders", (_req, res) => res.status(403).json({ code: "preview" }));
preview.post("/api/event", (_req, res) => res.status(204).end());
studioPublicRoutes.use("/lp-preview/:token", preview);

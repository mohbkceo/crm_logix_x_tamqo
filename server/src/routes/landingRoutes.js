import express, { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Wilaya } from "../models/index.js";
import { DeliveryAgency, DeliveryRate } from "../models/delivery.js";
import { MetaWorkspace, workspaceBrand } from "../models/meta.js";
import { resolveCatalogItem } from "../services/catalogService.js";
import { createIntakeOrder, publicIntakeConfig, trackingProfile, unavailableMethods } from "../services/intake/intakeService.js";
import { countLandingEvent } from "../modules/landing/counters.js";
import {
  BUILTIN_PAGES,
  findBuiltinPage,
  publishedUrl,
  signAssignment,
  verifyAssignment,
} from "../services/landing/builtinPages.js";

// Public customer-facing landing pages built into this repository. No CRM
// session, no CRM API: the checkout adapter calls the same intake service as
// signed external pages, and the browser never sees prices it can choose,
// Shopify credentials, CAPI tokens or signing secrets.
export const landingRoutes = Router();

const CSP = [
  "default-src 'self'",
  "script-src 'self' https://connect.facebook.net",
  "img-src 'self' data: https://www.facebook.com",
  "connect-src 'self' https://www.facebook.com https://connect.facebook.net",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "frame-src https://www.facebook.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const jsonScript = (value) => JSON.stringify(value).replace(/</g, "\\u003c");
const htmlAttr = (value) => String(value).replace(/[&"<>]/g, (c) => ({ "&": "&amp;", '"': "&quot;", "<": "&lt;", ">": "&gt;" })[c]);

function staticData(def) {
  if (!def.static) {
    def.static = {
      catalog: readJson(path.join(def.config, "catalog.json")),
      regions: readJson(path.join(def.config, "regions-58.json")),
    };
  }
  return def.static;
}

// Display catalog: names and sizes from the page source, prices from the ERP
// product mappings (or the ERP catalog price), exactly as intake computes them.
async function checkoutCatalog(def, workspace, page) {
  const { catalog } = staticData(def);
  const result = {};
  const unmapped = [];
  for (const [product, info] of Object.entries(catalog)) {
    const price = {};
    for (const design of Object.keys(info.price)) {
      const mapping = (page.products || []).find((m) => m.key === `${product}:${design}`);
      const item = mapping && await resolveCatalogItem(workspaceBrand(workspace), String(mapping.catalogItemId), {}).catch(() => null);
      if (!item) unmapped.push(`${product}:${design}`);
      price[design] = item ? mapping.unitPrice ?? item.price : info.price[design];
    }
    result[product] = { name: info.name, size: info.size, price };
  }
  return { catalog: result, unmapped };
}

// Delivery fees and wilayas from the ERP (58-wilaya scheme, ABEX rates), the
// same tables intake uses. A wilaya without a rate shows "to confirm".
async function checkoutDelivery(def) {
  const { regions } = staticData(def);
  const [wilayas, agency] = await Promise.all([
    Wilaya.find({ active: true }).select("agencyId").lean(),
    DeliveryAgency.findOne({ code: "ABEX" }).select("_id").lean(),
  ]);
  const byId = new Map(wilayas.map((w) => [String(w._id), w.agencyId]));
  const rates = {};
  const unavailable = {};
  if (agency)
    for (const r of await DeliveryRate.find({ agencyId: agency._id, active: true }).lean()) {
      const code = byId.get(String(r.wilayaId));
      if (!code) continue;
      rates[code] = { home: r.homePrice, desk: r.deskPrice };
      const blocked = unavailableMethods(r);
      if (blocked.length) unavailable[code] = blocked;
    }
  const active = new Set(wilayas.map((w) => w.agencyId));
  return {
    delivery: { wilayaScheme: 58, rates, unavailable },
    regions: regions.filter(([code]) => active.has(code)),
  };
}

const cache = new Map();
async function checkoutConfig(found) {
  const key = `${found.page._id}:${found.workspace.__v}`;
  const hit = cache.get(found.def.key);
  if (hit && hit.key === key && hit.at > Date.now() - 30000) return hit.value;
  const [{ catalog, unmapped }, { delivery, regions }] = await Promise.all([
    checkoutCatalog(found.def, found.workspace, found.page),
    checkoutDelivery(found.def),
  ]);
  const value = { catalog, delivery, regions, unmapped };
  cache.set(found.def.key, { key, at: Date.now(), value });
  return value;
}

// Tracking for this visit: only the one profile assigned to the page, only
// the browser events the administrator enabled, plus a signed assignment the
// checkout returns so the order keeps this visit's dataset.
function visitTracking(found) {
  const config = publicIntakeConfig(found);
  const profile = trackingProfile(found.workspace, found.page, found.trackingWorkspace);
  return {
    pixelId: config.pixel?.pixelId || null,
    events: config.pixel?.events || [],
    assignment: profile ? signAssignment({ pageId: found.page._id, profileId: profile._id, datasetId: profile.pixelId }) : null,
  };
}

function publicConfig(config, found) {
  const { catalog, delivery, regions } = config;
  return { catalog, delivery, regions, available: Boolean(found.page.intakeEnabled), tracking: visitTracking(found) };
}

function render(def, template, config, url) {
  const absolute = (p) => new URL(p, url).href;
  const schema = {
    "@context": "https://schema.org",
    "@graph": Object.entries(config.catalog).map(([key, product]) => ({
      "@type": "Product",
      name: `LogiX ${product.name} — ${product.size}`,
      brand: { "@type": "Brand", name: "LogiX" },
      image: absolute(`landing/thumbs/${key}.webp`),
      offers: Object.entries(product.price).map(([design, price]) => ({
        "@type": "Offer",
        name: design === "standard" ? "Design Standard" : "Design Personnalisé",
        priceCurrency: "DZD",
        price,
        url: absolute("#order"),
      })),
    })),
  };
  return template
    .replace("<!-- SEO_RUNTIME -->", () => `
      <meta property="og:image" content="${htmlAttr(absolute("landing/share.webp"))}">
      <link rel="canonical" href="${htmlAttr(url)}"><meta property="og:url" content="${htmlAttr(url)}">
      <script type="application/ld+json">${jsonScript(schema)}</script>`)
    .replace("<!-- CHECKOUT_CONFIG -->", () => `
      <script id="checkout-config" type="application/json">${jsonScript(config)}</script>`);
}

const unavailablePage = `<!doctype html><html lang="ar-DZ" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>LogiX</title><body style="font-family:sans-serif;padding:2rem">الكوموند ما راهيش متاحة دروك. عاود جرّب شوية من بعد.</body></html>`;

// Maps the page's checkout body to the ERP intake contract.
function intakeBody(body, req) {
  const s = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const a = body.attribution && typeof body.attribution === "object" ? body.attribution : {};
  const consent = body.consent === true;
  const forwarded = String(req.get("x-forwarded-for") || "").split(",")[0].trim();
  return {
    items: [{ key: `${s(body.product, 40)}:${s(body.design, 40)}`, quantity: body.quantity }],
    customer: { name: s(body.name, 200), phone: s(body.phone, 40), shop: s(body.shop, 200) },
    shipping: { wilayaCode: s(body.wilaya, 4), commune: s(body.communeName, 150) || s(body.commune, 150), method: body.method },
    notes: s(body.notes, 1000),
    expected: Number.isFinite(body.expected?.items) ? { items: body.expected.items } : undefined,
    consent,
    attribution: consent ? {
      utm_source: s(a.utm_source, 250), utm_medium: s(a.utm_medium, 250), utm_campaign: s(a.utm_campaign, 250),
      utm_content: s(a.utm_content, 250), utm_term: s(a.utm_term, 250), fbclid: s(a.fbclid, 500),
      campaign_id: s(a.campaign_id, 32), adset_id: s(a.adset_id, 32), ad_id: s(a.ad_id, 32),
      placement: s(a.placement, 100), lp_variant: s(a.lp_variant, 50),
      fbp: s(a.fbp, 200), fbc: s(a.fbc, 600), eventSourceUrl: s(a.eventSourceUrl, 2048),
    } : {},
    client: consent ? { ip: (forwarded || req.ip || "").replace(/^::ffff:/, "").slice(0, 45), userAgent: s(req.get("user-agent"), 500) } : {},
    landingVersion: undefined,
  };
}

// Field codes understood by the page (config/copy.json messages).
const PAGE_FIELDS = { name: "name", phone: "phone", wilaya: "wilaya", commune: "commune", method: "method", product: "product", shop: "shop", notes: "notes" };

for (const def of Object.values(BUILTIN_PAGES)) {
  const router = Router();
  // Re-read index.html when a rebuild replaces it (new asset hashes).
  const template = () => {
    const file = path.join(def.dist, "index.html");
    if (!existsSync(file)) return null;
    const mtime = statSync(file).mtimeMs;
    if (def.templateAt !== mtime) {
      def.template = readFileSync(file, "utf8");
      def.templateAt = mtime;
    }
    return def.template;
  };
  router.use((req, res, next) => {
    res.set("Content-Security-Policy", CSP);
    res.set("Referrer-Policy", "strict-origin-when-cross-origin");
    res.set("X-Frame-Options", "DENY");
    next();
  });
  const load = async () => {
    const found = await findBuiltinPage(def.key);
    return found && { ...found, def };
  };

  router.get("/", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const found = await load();
    const html = template();
    if (!found || !html) return res.status(503).type("html").send(unavailablePage);
    const config = publicConfig(await checkoutConfig(found), found);
    countLandingEvent(found.workspace.organizationId, found.page._id, "visits", req);
    res.type("html").send(render(def, html, config, publishedUrl(def)));
  });

  // Anonymous checkout-start counter (Landing Pages performance).
  router.post("/api/event", express.json({ limit: "1kb" }), async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (req.body?.type === "checkout_start") {
      const found = await load();
      if (found) countLandingEvent(found.workspace.organizationId, found.page._id, "checkoutStarts", req);
    }
    res.status(204).end();
  });

  router.get("/api/config", async (_req, res) => {
    res.set("Cache-Control", "no-store");
    const found = await load();
    if (!found) return res.status(503).json({ code: "generic" });
    res.json(publicConfig(await checkoutConfig(found), found));
  });

  router.post(
    "/api/orders",
    rateLimit({ windowMs: 10 * 60000, limit: process.env.NODE_ENV === "test" ? 1000 : 20, standardHeaders: true, legacyHeaders: false, message: { code: "generic" } }),
    express.json({ limit: "16kb" }),
    async (req, res) => {
      res.set("Cache-Control", "no-store");
      const key = String(req.get("Idempotency-Key") || "");
      if (!/^[a-f\d-]{36}$/i.test(key) || !req.body || typeof req.body !== "object" || Array.isArray(req.body))
        return res.status(400).json({ code: "generic" });
      const found = await load();
      if (!found?.page.intakeEnabled) return res.status(503).json({ code: "generic" });
      // Commune id → name from the page's bundled region data.
      const region = staticData(def).regions.find(([code]) => code === req.body.wilaya);
      const commune = region?.[2].find(([id]) => id === String(req.body.commune));
      if (region && !commune) return res.status(422).json({ errors: { commune: "commune" } });
      const body = intakeBody({ ...req.body, communeName: commune?.[1] }, req);
      const pinned = verifyAssignment(req.body.assignment, { pageId: found.page._id });
      try {
        const result = await createIntakeOrder(found, body, key, { pinned });
        await MetaWorkspace.updateOne(
          { _id: found.workspace._id, "pages._id": found.page._id },
          { $set: { "pages.$.health.lastOrderAt": new Date() } },
        ).catch(() => {});
        res.status(result.created ? 201 : 200).json({
          reference: result.order.orderNumber,
          total: result.order.totalOrderValue,
          items: result.order.productRevenue,
          currency: "DZD",
        });
      } catch (error) {
        if (error.code === "INTAKE_INVALID" && error.errors)
          return res.status(422).json({
            errors: Object.fromEntries(Object.entries(error.errors).map(([f, c]) => [PAGE_FIELDS[f] || "product", c])),
          });
        if (error.code === "INTAKE_PRICE") return res.status(409).json({ code: "price" });
        // Request errors (reused key...) go back to the browser; anything else
        // is an ERP setup problem (no default source, inactive product...), so it
        // is recorded on the page for the admin and the visitor gets a retry message.
        if (String(error.code || "").startsWith("INTAKE_") && error.status >= 400 && error.status < 500)
          return res.status(error.status).json({ code: "generic" });
        const ref = randomUUID();
        const setup = error.status >= 400 && error.status < 500;
        console.error("[LANDING] Checkout failed", def.key, ref, error.name, error.code || "");
        await MetaWorkspace.updateOne(
          { _id: found.workspace._id, "pages._id": found.page._id },
          { $set: { "pages.$.health.lastErrorAt": new Date(), "pages.$.health.lastError": setup
            ? `Checkout rejected by the ERP: ${String(error.message).slice(0, 200)} (ref ${ref})`
            : `Checkout failed (${error.name}, ref ${ref})` } },
        ).catch(() => {});
        res.status(503).json({ code: "generic" });
      }
    },
  );

  router.use(
    express.static(def.dist, {
      index: false,
      fallthrough: true,
      setHeaders(res, filename) {
        res.set("Cache-Control", /[/\\]assets[/\\]/.test(filename) ? "public, max-age=31536000, immutable" : "public, max-age=3600");
      },
    }),
  );
  router.use((_req, res) => res.status(404).type("text").send("Not found"));

  // Relative asset paths need the trailing slash.
  landingRoutes.get(def.mount, (req, res, next) =>
    req.originalUrl.split("?")[0] === def.mount ? res.redirect(301, def.mount + "/" + (req.originalUrl.includes("?") ? "?" + req.originalUrl.split("?")[1] : "")) : next());
  landingRoutes.use(def.mount, router);
}

import express, { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { MetaWorkspace, ShopifyWebhookDelivery } from "../models/meta.js";
import { Order, OrderEvent } from "../models/index.js";
import { AppError } from "../errors.js";
import { requireLiveIntake, verifyIntake } from "../services/intake/intakeService.js";
import { ENDPOINTS } from "../services/intake/intakeContract.js";
import { executeEndpoint } from "../modules/landing/external/api.js";
import { recordRequest } from "../modules/landing/external/log.js";
import { verifyShopifyWebhook } from "../services/shopify/shopifySync.js";
import { withOrganization } from "../core/tenancy/context.js";
import { LEGACY_ORGANIZATION_ID } from "../core/tenancy/legacy.js";

// Landing-page servers only. Mounted before CORS, JSON parsing, the browser
// Origin check and CRM authentication: requests are authenticated by HMAC.
export const intakeRoutes = Router();
const limiter = (limit) =>
  rateLimit({
    windowMs: 60000, limit: process.env.NODE_ENV === "test" ? 1000 : limit, standardHeaders: true, legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({ code: "RATE_LIMITED", message: "Too many requests. Retry after the time in the Retry-After header." }),
  });
// Anonymous statistics have their own allowance, so a busy page never uses
// up the one of its orders.
const general = limiter(240);
const statistics = limiter(600);
intakeRoutes.use(
  (req, res, next) => (req.path === "/events" ? statistics : general)(req, res, next),
  express.raw({ type: "application/json", limit: "16kb" }),
  (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  },
);
const json = (req) => {
  try {
    return req.body?.length ? JSON.parse(req.body.toString("utf8")) : {};
  } catch {
    throw new AppError("Malformed JSON.", 400, "INTAKE_INVALID");
  }
};

// Every endpoint of the contract, and nothing else.
for (const endpoint of ENDPOINTS)
  intakeRoutes[endpoint.method.toLowerCase()](endpoint.path, async (req, res) => {
    const started = Date.now();
    const log = (status, extra) =>
      recordRequest({ endpoint: endpoint.id, method: req.method, path: req.path, status, ms: Date.now() - started, requestId: req.id, ...extra });
    let found;
    try {
      found = await verifyIntake(req);
      // Pages connected through Settings → Meta Tracking keep the historical
      // contract: nothing is readable while their intake is off.
      if (!found.external) requireLiveIntake(found);
      const { status, body } = await executeEndpoint(endpoint.id, found, {
        params: req.params, query: req.query, body: endpoint.method === "GET" ? {} : json(req), idempotencyKey: req.get("Idempotency-Key"),
      });
      if (endpoint.id === "config")
        await MetaWorkspace.updateOne(
          { _id: found.workspace._id, "pages._id": found.page._id },
          { $set: { "pages.$.health.lastConfigAt": new Date() } },
        ).catch(() => {});
      res.status(status).json(body);
      await log(status, { found, kind: endpoint.changes ? "PRODUCTION" : "CONNECTION" });
    } catch (error) {
      const status = sendError(error, res);
      await log(status, { found, landingPageId: error.landingPageId, error: { code: error.code || "INTAKE_ERROR", reason: status < 500 || error.status === 503 ? error.reason || error.message : "Internal error" } });
    }
  });

// Narrow error contract for page servers: no stack, no internal detail.
function sendError(error, res) {
  const documented = error instanceof AppError && error.status === 503;
  const status = error.status >= 400 && error.status < 500 ? error.status : 503;
  if (status === 503 && !documented) console.error("[INTAKE] Request failed", error.name, error.code || "", process.env.NODE_ENV === "test" ? error.stack : "");
  res.status(status).json({
    code: status === 503 && !documented ? "INTAKE_ERROR" : error.code || "INTAKE_ERROR",
    ...(error.errors ? { errors: error.errors } : {}),
    ...(error.problems ? { details: error.problems.map(({ field, code, message, path }) => ({ field, code, message, path })) } : {}),
    ...(error.quote ? { quote: error.quote } : {}),
    ...(status < 500 || documented ? { message: error.message } : {}),
  });
  return status;
}
intakeRoutes.use((_req, res) => res.status(404).json({ code: "NOT_FOUND", message: "Unknown endpoint." }));
intakeRoutes.use((error, _req, res, _next) => {
  sendError(error, res);
});

// Shopify webhooks: HMAC over the raw body; each delivery processed once.
// The ERP never writes back to Shopify here, so no sync loop is possible.
export const shopifyWebhookRoutes = Router();
// The environment-configured Shopify store belongs to the legacy workspace.
shopifyWebhookRoutes.use((_req, _res, next) => withOrganization(LEGACY_ORGANIZATION_ID, next));
shopifyWebhookRoutes.post("/", express.raw({ type: "*/*", limit: "1mb" }), async (req, res) => {
  if (!verifyShopifyWebhook(req.body, req.get("X-Shopify-Hmac-SHA256")))
    return res.status(401).json({ code: "UNAUTHORIZED" });
  const id = String(req.get("X-Shopify-Webhook-Id") || "").slice(0, 100);
  const topic = String(req.get("X-Shopify-Topic") || "");
  if (!id) return res.status(400).json({ code: "MISSING_ID" });
  let payload;
  try {
    payload = JSON.parse(req.body.toString("utf8"));
  } catch {
    return res.status(400).json({ code: "INVALID" });
  }
  const shopifyOrderId = String(payload?.id || "");
  try {
    await ShopifyWebhookDelivery.create({ _id: id, topic, shopifyOrderId });
  } catch (error) {
    if (error.code === 11000) return res.status(200).json({ duplicate: true });
    throw error;
  }
  if (["orders/updated", "orders/cancelled", "orders/paid"].includes(topic) && /^\d+$/.test(shopifyOrderId)) {
    const order = await Order.findOne({ "shopify.orderId": shopifyOrderId }).select("_id shopify").lean();
    if (order) {
      await Order.updateOne(
        { _id: order._id },
        {
          $set: {
            "shopify.financialStatus": String(payload.financial_status || "").toUpperCase() || order.shopify.financialStatus,
            "shopify.lastSyncedAt": new Date(),
            ...(payload.cancelled_at ? { "shopify.cancelledAt": new Date(payload.cancelled_at) } : {}),
          },
        },
      );
      if (topic !== "orders/updated")
        await OrderEvent.create({
          orderId: order._id, kind: "INTEGRATION", type: `SHOPIFY_${topic.split("/")[1].toUpperCase()}`,
          source: "SHOPIFY", actor: { name: "Shopify" }, message: `Shopify reported ${topic}`,
        });
    }
  }
  res.status(200).json({ ok: true });
});

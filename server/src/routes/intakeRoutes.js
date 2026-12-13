import express, { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { MetaWorkspace, ShopifyWebhookDelivery } from "../models/meta.js";
import { Order, OrderEvent } from "../models/index.js";
import { AppError } from "../errors.js";
import {
  authenticateIntake,
  createIntakeOrder,
  intakeReceipt,
  publicIntakeConfig,
} from "../services/intake/intakeService.js";
import { verifyShopifyWebhook } from "../services/shopify/shopifySync.js";
import { withOrganization } from "../core/tenancy/context.js";
import { LEGACY_ORGANIZATION_ID } from "../core/tenancy/legacy.js";

// Landing-page servers only. Mounted before CORS, JSON parsing, the browser
// Origin check and CRM authentication: requests are authenticated by HMAC.
export const intakeRoutes = Router();
intakeRoutes.use(
  rateLimit({ windowMs: 60000, limit: process.env.NODE_ENV === "test" ? 1000 : 120, standardHeaders: true, legacyHeaders: false }),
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
const touch = (found, field) =>
  MetaWorkspace.updateOne(
    { _id: found.workspace._id, "pages._id": found.page._id },
    { $set: { [`pages.$.health.${field}`]: new Date() } },
  ).catch(() => {});

intakeRoutes.get("/config", async (req, res) => {
  const found = await authenticateIntake(req);
  await touch(found, "lastConfigAt");
  res.json(publicIntakeConfig(found));
});
intakeRoutes.post("/orders", async (req, res) => {
  const found = await authenticateIntake(req);
  const result = await createIntakeOrder(found, json(req), req.get("Idempotency-Key"));
  res.status(result.created ? 201 : 200).json(intakeReceipt(result));
});
// Narrow error contract for page servers: no stack, no internal detail.
intakeRoutes.use((error, req, res, _next) => {
  const status = error.status >= 400 && error.status < 500 ? error.status : 503;
  if (status === 503) console.error("[INTAKE] Order intake failed", error.name, error.code || "");
  res.status(status).json({
    code: error.code || "INTAKE_ERROR",
    ...(error.errors ? { errors: error.errors } : {}),
    ...(error.quote ? { quote: error.quote } : {}),
    ...(status < 500 ? { message: error.message } : {}),
  });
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

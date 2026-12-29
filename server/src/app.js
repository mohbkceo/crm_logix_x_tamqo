import express from "express";
import helmet from "helmet";
import cors from "cors";
import cookieParser from "cookie-parser";
import { rateLimit } from "express-rate-limit";
import mongoose from "mongoose";
import path from "node:path";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { ZodError } from "zod";
import { config } from "./config.js";
import { assert, AppError } from "./errors.js";
import authRoutes, { requireAuth } from "./auth.js";
import configRoutes from "./routes/configRoutes.js";
import orderRoutes from "./routes/orderRoutes.js";
import trackingRoutes from './routes/trackingRoutes.js';
import mediaRoutes, { issueMediaRouter } from './routes/mediaRoutes.js';
import expenseRoutes from "./routes/expenseRoutes.js";
import saleRoutes from "./routes/saleRoutes.js";
import importRoutes from "./routes/importRoutes.js";
import { analytics } from "./services/analyticsService.js";
import { DeliveryAgency } from "./models/delivery.js";

import { securityRoutes } from "./routes/securityRoutes.js";
import { agencyRoutes, verifyAgencyConnection } from "./routes/agencyRoutes.js";
import { teamRoutes, employeeOptions } from "./routes/teamRoutes.js";
import { deliverySyncRoutes } from "./routes/deliverySyncRoutes.js";
import { abexWebhookRoutes } from "./routes/abexWebhookRoutes.js";
import { telegramRoutes } from "./routes/telegramRoutes.js";
import { customerRoutes } from './routes/customerRoutes.js';
import { workspaceRoutes } from "./routes/workspaceRoutes.js";
import { metaRoutes, publicMetaConfig } from "./routes/metaRoutes.js";
import { intakeRoutes, shopifyWebhookRoutes } from "./routes/intakeRoutes.js";
import { autoOrderRoutes } from "./routes/autoOrderRoutes.js";
import { landingRoutes } from "./routes/landingRoutes.js";
import { studioPublicRoutes } from "./modules/landing/publicRoutes.js";
import { customerTrackingPublicRoutes } from "./modules/customerTracking/publicRoutes.js";
import { customerTrackingRoutes } from "./modules/customerTracking/routes.js";
import { advertisementRoutes } from "./modules/advertisements/routes.js";
import { landingPageRoutes } from "./modules/landing/routes.js";
import { metaAssetRoutes } from "./modules/landing/metaAssetRoutes.js";
import { aiConfigRoutes } from "./modules/ai/routes.js";
import { organizationContext, moduleGuard } from "./core/tenancy/middleware.js";
import { accountOrganizationRoutes, organizationRoutes } from "./modules/organizations/routes.js";
import { platformRoutes } from "./platform/routes.js";
import { createTelegramWebhookRouter, webhookHooks } from "./services/notifications/telegram/telegramWebhook.js";
import { P, can, organizationBrands, requirePermission } from "./authorization.js";
import { deliveryService } from "./services/delivery/deliveryService.js";
import { audit } from "./models/security.js";
import { deliveryStatusMapping } from "./services/delivery/deliveryStatusMapper.js";
import { abexWritesEnabled } from "./services/delivery/abexMapper.js";
import {
  publicErrorDetails,
  withAbexDetails,
} from "./services/delivery/abexErrors.js";
export const app = express();
app.disable("x-powered-by");
// Correlation ID for support: returned as a header and in every error body.
app.use((req, res, next) => {
  req.id = randomUUID();
  res.setHeader("X-Request-Id", req.id);
  next();
});
app.use(
  helmet({
    // Landing page compositions are delivered by Cloudinary; the editor also
    // previews images chosen for upload (blob:).
    contentSecurityPolicy: config.production
      ? { directives: { "img-src": ["'self'", "data:", "blob:", "https://res.cloudinary.com"] } }
      : false,
  }),
);
// Signed server-to-server requests need the original bytes. Only this exact
// route precedes JSON parsing, browser-origin checks, and CRM authentication.
app.use("/api/webhooks/delivery/abex", abexWebhookRoutes);
// Telegram server-to-server updates: verified by the webhook secret header,
// never by CRM sessions/CORS, and never treated as an authenticated user.
app.use("/api/webhooks/telegram", createTelegramWebhookRouter({ onAccepted: () => webhookHooks.wake() }));
// Landing-page servers (HMAC-signed) and Shopify (HMAC-signed raw body).
// Neither is a browser or a CRM session; both precede CORS and JSON parsing.
app.use("/api/intake/v1", intakeRoutes);
app.use("/api/webhooks/shopify", shopifyWebhookRoutes);
// Public built-in landing pages (/lp/<key>/): customer-facing, no CRM
// session, own CSP and checkout adapter onto the intake service.
app.use(landingRoutes);
// Landing pages created in the studio (/lp/<slug>/), their signed draft
// preview and their public image files.
app.use(studioPublicRoutes);
// Customer order tracking (/t/<token>): private links, read-only, own CSP.
app.use(customerTrackingPublicRoutes);
app.use(cors({ origin: config.clientUrl, credentials: true }));
app.use(express.json({ limit: "150kb" }), cookieParser());
app.use(
  "/api",
  rateLimit({
    windowMs: 60000,
    limit: process.env.NODE_ENV === "test" ? 1200 : 600,
    standardHeaders: true,
    legacyHeaders: false,
  }),
);
app.use("/api", (req, _res, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && req.headers.origin)
    assert(
      req.headers.origin === config.clientUrl,
      "Request origin is not allowed.",
      403,
    );
  next();
});
app.get("/api/health", (_req, res) =>
  res.status(mongoose.connection.readyState === 1 ? 200 : 503).json({
    status:
      mongoose.connection.readyState === 1 ? "ok" : "database unavailable",
  }),
);
app.use("/api/auth", authRoutes);
app.get("/api/public/meta/:id", publicMetaConfig);
import { miniAuth, miniRoutes } from "./routes/telegramMiniRoutes.js";
app.use("/api", (req,res,next)=>req.get("X-Telegram-Init") ? miniAuth(req,res,next) : requireAuth(req,res,next));
// Account-level routes: the user's organizations, onboarding and platform
// administration run outside any organization context.
app.use("/api/organizations", accountOrganizationRoutes);
app.use("/api/platform", platformRoutes);
// Everything below runs inside the selected organization (tenant isolation)
// and answers only for enabled modules.
app.use("/api", organizationContext, moduleGuard);
app.use("/api/telegram-mini",miniRoutes);
app.use("/api/org", organizationRoutes);
app.use("/api/settings/meta/:business", metaRoutes);
app.use("/api/landing-pages", landingPageRoutes);
app.use("/api/advertisements", advertisementRoutes);
app.use("/api/customer-tracking", customerTrackingRoutes);
app.use("/api/ai-config", aiConfigRoutes);
app.use("/api/meta-assets", metaAssetRoutes);
app.use('/api/customers', customerRoutes);
app.use("/api/workspace", workspaceRoutes);
app.use("/api", securityRoutes);
app.use("/api/delivery-agencies", agencyRoutes);
app.use("/api/delivery-sync", deliverySyncRoutes);
app.use("/api/analytics", teamRoutes);
app.get("/api/employees", employeeOptions);
app.use("/api/config", configRoutes);
app.use("/api/settings/telegram", telegramRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/auto-orders", autoOrderRoutes);
app.use('/api/tracking', trackingRoutes);
app.use('/api/order-media', mediaRoutes);
app.use('/api/issue-media', issueMediaRouter);
app.use("/api/expenses", expenseRoutes);
app.use("/api/sales", saleRoutes);
app.use("/api/imports", importRoutes);
app.get("/api/analytics/:scope", async (req, res) => {
  if (req.query.export)
    assert(can(req.user, P.analytics.export), "Export permission denied", 403);
  const scope = req.params.scope.toUpperCase();
  // All brands, shared (partnership) orders, or one brand of the current
  // organization (LOGIX and TAMQO in the legacy workspace).
  assert(
    ["ALL", "PARTNERSHIP"].includes(scope) || organizationBrands(req.user).includes(scope),
    "Unknown business",
    404,
  );
  res.json(await analytics(req.query, scope, req.user));
});
app.get(
  "/api/delivery/status",
  requirePermission(P.deliveryAgencies.view),
  async (req, res) => {
    const agency = await DeliveryAgency.findOne({
      code: "ABEX", integrationType: "API",
      ...(req.user.role === "SUPER_ADMIN" ? {} : { businesses: { $in: req.user.businessAccess } }),
    }).lean();
    const abex = agency?.apiProvider === "ABEX";
    const mapping = deliveryStatusMapping();
    res.json({
      provider: agency?.apiProvider || null,
      configured: Boolean(agency?.credentialsConfigured ||
        (agency?.apiProvider === "PROCOLIS" && process.env.DELIVERY_API_TOKEN && process.env.DELIVERY_API_KEY)),
      writesEnabled: abex && abexWritesEnabled(),
      statusMappingConfigured: abex ? true : Boolean(agency && mapping.configured),
      statusMappingError: abex ? null : mapping.error,
      invalidStatusMappings: abex ? 0 : mapping.invalidEntries || 0,
    });
  },
);
app.post(
  "/api/delivery/test",
  requirePermission(P.deliveryAgencies.testConnection),
  async (req, res) => {
    assert(
      req.user.role === "SUPER_ADMIN",
      "Use agency-specific connection tests",
      403,
    );
    const agency = await DeliveryAgency.findOne({ code: "ABEX", integrationType: "API" });
    assert(agency, "ABEX agency is not configured.", 404);
    res.json(await verifyAgencyConnection(agency));
  },
);
app.post(
  "/api/delivery/sync",
  requirePermission(P.deliverySync.run),
  async (req, res) => {
    const result = await deliveryService.syncBatch({ trigger: "MANUAL" });
    await audit(
      req.actor,
      "DELIVERY_SYNC_RUN",
      "DeliverySyncRun",
      result.runId,
      undefined,
      { status: result.status },
    );
    res.json(result);
  },
);
app.use("/api", (_req, _res, next) =>
  next(new AppError("Endpoint not found", 404)),
);
const dist = path.resolve(import.meta.dirname, "../../client/dist");
if (existsSync(dist)) {
  app.use("/telegram",(_req,res,next)=>{
    // Allow Mini Apps in Telegram Web without relaxing the CRM shell.
    const policy=res.getHeader("Content-Security-Policy");
    if(policy)res.setHeader("Content-Security-Policy",String(policy).replace("frame-ancestors 'self'","frame-ancestors 'self' https://web.telegram.org"));
    res.removeHeader("X-Frame-Options");
    next();
  });
  app.use(express.static(dist));
  app.get("/{*path}", (_req, res) =>
    res.sendFile(path.join(dist, "index.html")),
  );
}
app.use((err, req, res, _next) => {
  let status = err.status || 500,
    message = err.message,
    code = err.code || "INTERNAL_ERROR";
  if (err instanceof ZodError) {
    status = 400;
    message = err.issues
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("; ");
    code = "VALIDATION_ERROR";
  } else if (err.code === 11000) {
    status = 409;
    message = "A record with this unique value already exists.";
    code = "CONFLICT";
  } else if (err.name === "VersionError") {
    status = 409;
    message = "This record changed. Reload and try again.";
    code = "CONFLICT";
  } else if (err.name === "ValidationError" || err.name === "CastError") {
    status = 400;
    message = "Invalid record values.";
    code = "VALIDATION_ERROR";
  } else if (!(err instanceof AppError)) {
    message =
      status === 400
        ? "Malformed request."
        : "The request could not be completed.";
  }
  // message and code keep their existing meaning. Known shipping errors also
  // carry the related field, the next step, retry guidance and Arabic text.
  res.status(status).json({
    error: {
      message,
      code,
      ...(err instanceof AppError
        ? publicErrorDetails(withAbexDetails(err))
        : {}),
      requestId: req.id,
    },
  });
});

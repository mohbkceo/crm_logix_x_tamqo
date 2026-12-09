import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { Order, OrderEvent, Shipment } from "../models/index.js";
import { MetaEvent, MetaWorkspace } from "../models/meta.js";
import { NotificationOutbox } from "../models/telegram.js";
import { User } from "../models/security.js";
import { P, can, hasBusinessAccess } from "../authorization.js";
import { assert } from "../errors.js";
import { escapeRegex, objectId, pagination } from "../services/filters.js";
import { reportingRange, dayStart } from "../domain/period.js";
import { STATUSES } from "../constants.js";
import {
  CONFIRMATION_STATUSES,
  CONTACT_OUTCOMES,
  PENDING_CONFIRMATION,
} from "../../../shared/confirmation.js";
import {
  assignConfirmation,
  autoOrderScope,
  closeUnconfirmed,
  confirmByPhone,
  recordContactOutcome,
  refreshTelegram,
} from "../services/autoOrderService.js";
import { retryShopify } from "../services/shopify/shopifySync.js";
import { adSpend } from "../services/meta/metaInsights.js";

export const autoOrderRoutes = Router();
autoOrderRoutes.use((req, res, next) => {
  autoOrderScope(req.user);
  res.set("Cache-Control", "no-store");
  next();
});

const range = (query) => (!query.period || query.period === "all" ? null : reportingRange(query));
const id = z.string().regex(/^[a-f\d]{24}$/i);

function baseFilter(user, query) {
  const filter = { ...autoOrderScope(user) };
  if (query.landingPageId) filter["acquisition.landingPageId"] = objectId(id.parse(query.landingPageId));
  return filter;
}

// Queue and table filters. Every filter narrows one canonical order set.
function listFilter(user, query) {
  const filter = baseFilter(user, query);
  const period = range(query);
  if (period) filter.createdAt = { $gte: period.start, $lt: period.end };
  const queue = z.enum(["pending", "closed", "all"]).catch("pending").parse(query.queue);
  if (queue === "pending") filter["confirmation.status"] = { $in: PENDING_CONFIRMATION };
  if (queue === "closed") filter["confirmation.status"] = { $nin: PENDING_CONFIRMATION };
  if (query.confirmation) filter["confirmation.status"] = z.enum(CONFIRMATION_STATUSES).parse(query.confirmation);
  if (query.product) filter["acquisition.productKeys"] = z.string().max(80).parse(query.product);
  if (query.assignee === "none") filter["confirmation.assignee.userId"] = { $exists: false };
  else if (query.assignee) filter["confirmation.assignee.userId"] = objectId(id.parse(query.assignee));
  if (query.status) filter.status = z.enum(STATUSES).parse(query.status);
  if (query.shopify) filter["shopify.status"] = z.enum(["NOT_CONFIGURED", "NOT_MAPPED", "PENDING", "IN_PROGRESS", "SYNCED", "FAILED"]).parse(query.shopify);
  if (query.sourceId) filter["source.id"] = objectId(id.parse(query.sourceId));
  if (query.campaign) {
    const campaign = z.string().max(250).parse(query.campaign);
    filter.$and = [{ $or: [{ "acquisition.attribution.utm_campaign": campaign }, { "acquisition.attribution.campaign_id": campaign }] }];
  }
  if (query.search) {
    const text = z.string().trim().max(100).parse(query.search);
    const regex = { $regex: escapeRegex(text), $options: "i" };
    const digits = text.replace(/\D/g, "");
    (filter.$and ||= []).push({
      $or: [
        { orderNumber: regex },
        { "customer.name": regex },
        { "shopify.orderId": text },
        { "shopify.orderName": regex },
        ...(digits.length >= 4 ? [{ "customer.normalizedPhone": { $regex: escapeRegex(digits.replace(/^0/, "")) } }] : []),
      ],
    });
  }
  return filter;
}

const LIST_FIELDS =
  "orderNumber createdAt customer location items totalOrderValue productRevenue deliveryCharged status revision images confirmation.status confirmation.attempts confirmation.assignee confirmation.callbackAt confirmation.lastContactAt confirmation.confirmedAt confirmation.duplicateOfNumber acquisition.landingPageName acquisition.landingPageId acquisition.attribution.utm_campaign acquisition.consent shopify.status shopify.orderName shopify.orderId source confirmationHold";

autoOrderRoutes.get("/", async (req, res) => {
  const filter = listFilter(req.user, req.query);
  const p = pagination(req.query);
  const [items, total] = await Promise.all([
    Order.find(filter).select(LIST_FIELDS).sort({ createdAt: -1, _id: -1 }).skip(p.skip).limit(p.limit).lean(),
    Order.countDocuments(filter),
  ]);
  // Same customer phone on other open orders: a hint, never an automatic merge.
  const phones = [...new Set(items.map((o) => o.customer?.normalizedPhone).filter(Boolean))];
  const repeats = phones.length
    ? await Order.aggregate([
        { $match: { "customer.normalizedPhone": { $in: phones }, deletedAt: { $exists: false } } },
        { $group: { _id: "$customer.normalizedPhone", count: { $sum: 1 } } },
      ])
    : [];
  const repeatMap = new Map(repeats.map((r) => [r._id, r.count]));
  res.json({
    items: items.map((o) => ({ ...o, samePhoneOrders: Math.max(0, (repeatMap.get(o.customer?.normalizedPhone) || 1) - 1) })),
    total,
    page: p.page,
    limit: p.limit,
    refreshedAt: new Date(),
  });
});

const SHIPPED = ["SHIPPED", "OUT_FOR_DELIVERY", "DELIVERED", "FAILED_DELIVERY", "RETURNING", "RETURNED"];
const FAILED = ["FAILED_DELIVERY", "RETURNING", "RETURNED"];
const count = (cond) => ({ $sum: { $cond: [cond, 1, 0] } });

// Documented calculation rules (see docs/orders-auto.md). Each order is
// counted once, from the canonical Order document only.
autoOrderRoutes.get("/stats", async (req, res) => {
  const base = baseFilter(req.user, req.query);
  const period = range(req.query);
  const cohort = period ? { ...base, createdAt: { $gte: period.start, $lt: period.end } } : base;
  const today = dayStart();
  const [summary] = await Order.aggregate([
    { $match: cohort },
    {
      $group: {
        _id: null,
        received: { $sum: 1 },
        today: count({ $gte: ["$createdAt", today] }),
        duplicates: count({ $eq: ["$confirmation.status", "DUPLICATE"] }),
        pending: count({ $in: ["$confirmation.status", PENDING_CONFIRMATION] }),
        confirmed: count({ $eq: ["$confirmation.status", "CONFIRMED"] }),
        cancelled: count({
          $or: [
            { $eq: ["$confirmation.status", "CANCELLED"] },
            { $and: [{ $eq: ["$confirmation.status", "CONFIRMED"] }, { $eq: ["$status", "CANCELLED"] }] },
          ],
        }),
        shipped: count({ $and: [{ $eq: ["$confirmation.status", "CONFIRMED"] }, { $in: ["$status", SHIPPED] }] }),
        failed: count({ $and: [{ $eq: ["$confirmation.status", "CONFIRMED"] }, { $in: ["$status", FAILED] }] }),
        delivered: count({ $and: [{ $eq: ["$confirmation.status", "CONFIRMED"] }, { $eq: ["$status", "DELIVERED"] }] }),
        returned: count({ $and: [{ $eq: ["$confirmation.status", "CONFIRMED"] }, { $eq: ["$status", "RETURNED"] }] }),
        confirmedValue: { $sum: { $cond: [{ $eq: ["$confirmation.status", "CONFIRMED"] }, { $ifNull: ["$confirmation.verifiedValue", 0] }, 0] } },
      },
    },
  ]);
  // Delivered during the period, by actual delivery date (status history).
  const deliveredInPeriod = await Order.countDocuments({
    ...base,
    status: "DELIVERED",
    ...(period ? { statusHistory: { $elemMatch: { status: "DELIVERED", at: { $gte: period.start, $lt: period.end } } } } : {}),
  });
  const s = summary || { received: 0, today: 0, duplicates: 0, pending: 0, confirmed: 0, cancelled: 0, shipped: 0, failed: 0, delivered: 0, returned: 0, confirmedValue: 0 };
  const valid = s.received - s.duplicates;
  const rate = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);
  const settled = s.delivered + s.returned;
  res.json({
    period: period ? { start: period.start, end: period.end } : null,
    received: s.received,
    today: s.today,
    pending: s.pending,
    duplicates: s.duplicates,
    confirmed: s.confirmed,
    confirmationRate: rate(s.confirmed, valid),
    cancelled: s.cancelled,
    cancellationRate: rate(s.cancelled, valid),
    failedDelivery: s.failed,
    failedDeliveryRate: rate(s.failed, s.shipped),
    shippedCohort: s.shipped,
    deliverySuccessRate: rate(s.delivered, settled),
    settledCohort: settled,
    deliveredInPeriod,
    confirmedValue: s.confirmedValue,
    meta: can(req.user, P.meta.view) || can(req.user, P.meta.manage)
      ? await adSpend(req.user, period, s.confirmedValue).catch(() => ({ state: "UNAVAILABLE" }))
      : { state: "HIDDEN" },
    refreshedAt: new Date(),
  });
});

autoOrderRoutes.get("/options", async (req, res) => {
  const businesses = (req.user.role === "SUPER_ADMIN" ? ["LOGIX", "TAMQO"] : req.user.businessAccess)
    .filter((b) => hasBusinessAccess(req.user, b));
  const workspaces = await MetaWorkspace.find({ _id: { $in: businesses } }).lean();
  const pages = workspaces.flatMap((w) =>
    w.pages.map((p) => ({ _id: p._id, name: p.name, business: w._id, products: (p.products || []).map(({ key, label }) => ({ key, label })) })),
  );
  const employees = await User.find({
    status: "ACTIVE",
    $or: [{ role: "SUPER_ADMIN" }, { permissions: { $in: [P.autoOrders.outcome, P.autoOrders.confirm] }, businessAccess: { $in: businesses } }],
  }).select("name").sort({ name: 1 }).lean();
  const campaigns = await Order.distinct("acquisition.attribution.utm_campaign", autoOrderScope(req.user));
  res.json({ pages, employees, campaigns: campaigns.filter(Boolean).slice(0, 200) });
});

autoOrderRoutes.param("id", (_req, _res, next, value) => {
  id.parse(value);
  next();
});

autoOrderRoutes.get("/:id", async (req, res) => {
  const order = await Order.findOne({ _id: req.params.id, ...autoOrderScope(req.user) }).select("-originalData").lean();
  assert(order, "Automated order not found", 404);
  const [timeline, metaEvents, notifications, shipment] = await Promise.all([
    OrderEvent.find({ orderId: order._id }).select("-data").sort({ createdAt: -1 }).limit(100).lean(),
    MetaEvent.find({ orderId: order._id }).select("-payload -lockToken").sort({ createdAt: 1 }).lean(),
    NotificationOutbox.find({ orderId: order._id }).select("eventType status attempts lastError skipReason deliveries.destinationName deliveries.status completedAt").lean(),
    Shipment.findOne({ orderId: order._id }).select("tracking status syncStatus agencyName").lean(),
  ]);
  const showMatching = can(req.user, P.meta.manage);
  if (order.acquisition && !showMatching) delete order.acquisition.matching;
  if (order.acquisition) delete order.acquisition.intakeFingerprint;
  if (!can(req.user, P.meta.view) && !can(req.user, P.meta.manage) && order.acquisition) delete order.acquisition.tracking;
  res.json({
    ...order,
    timeline,
    metaEvents: can(req.user, P.meta.view) || can(req.user, P.meta.manage) ? metaEvents : undefined,
    notifications,
    shipment,
    permissions: {
      outcome: can(req.user, P.autoOrders.outcome),
      confirm: can(req.user, P.autoOrders.confirm),
      assign: can(req.user, P.autoOrders.assign),
      retryShopify: can(req.user, P.landingPages.manage),
    },
  });
});

const revision = z.number().int().min(0).optional();
const done = async (res, orderId, value) => {
  await refreshTelegram(orderId);
  res.json(value);
};

autoOrderRoutes.post("/:id/outcome", async (req, res) => {
  const body = z.object({
    status: z.enum([...CONTACT_OUTCOMES, "CANCELLED", "DUPLICATE"]),
    note: z.string().trim().max(1000).optional(),
    callbackAt: z.string().datetime({ offset: true }).optional(),
    duplicateOf: z.string().trim().max(40).optional(),
    revision,
  }).parse(req.body);
  const order = CONTACT_OUTCOMES.includes(body.status)
    ? await recordContactOutcome(req.user, req.params.id, body)
    : await closeUnconfirmed(req.user, req.params.id, body);
  await done(res, req.params.id, order);
});
autoOrderRoutes.post("/:id/confirm", async (req, res) => {
  const body = z.object({ attested: z.literal(true), note: z.string().trim().max(1000).optional(), revision }).parse(req.body);
  const result = await confirmByPhone(req.user, req.params.id, body);
  await done(res, req.params.id, { ...result.order.toObject(), alreadyConfirmed: result.alreadyConfirmed });
});
autoOrderRoutes.post("/:id/assign", async (req, res) => {
  const body = z.object({ assigneeId: id.nullable(), revision }).parse(req.body);
  await done(res, req.params.id, await assignConfirmation(req.user, req.params.id, body));
});
autoOrderRoutes.post("/:id/shopify/retry", async (req, res) => {
  assert(can(req.user, P.landingPages.manage), "Integration permission required", 403);
  const order = await Order.findOne({ _id: req.params.id, ...autoOrderScope(req.user) }).select("_id").lean();
  assert(order, "Automated order not found", 404);
  const updated = await retryShopify(new mongoose.Types.ObjectId(req.params.id));
  assert(updated, "Shopify synchronization is not in a retryable state.", 409);
  res.json({ status: updated.shopify.status });
});

import { Router } from "express";
import { z } from "zod";
import mongoose from "mongoose";
import { assert } from "../errors.js";
import { runUnscoped } from "../core/tenancy/context.js";
import { LEGACY_ORGANIZATION_ID, isLegacyOrganization } from "../core/tenancy/legacy.js";
import { Organization, Membership, Brand } from "../core/tenancy/models.js";
import { User, Session } from "../models/security.js";
import { Order } from "../models/index.js";
import { NotificationOutbox, TelegramUpdate, TelegramSetting } from "../models/telegram.js";
import { MetaEvent, MetaWorkspace } from "../models/meta.js";
import { DeliveryWebhookEvent } from "../models/deliveryWebhook.js";
import { DeliveryAgency, DeliverySyncRun } from "../models/delivery.js";
import { DomainEvent } from "../modules/events/model.js";
import { Plan, PlatformSetting, PlatformAuditLog, SupportAccessGrant, platformAudit } from "./models.js";
import { objectId } from "../services/filters.js";
import { OPTIONAL_MODULES } from "../../../shared/modules.js";

// Platform administration. Separate from organization administration: it
// manages organizations, accounts, plans and system health, and exposes
// counts and statuses only, never organization records or credentials.
export const platformRoutes = Router();
const r = platformRoutes;
r.use((req, _res, next) => {
  assert(req.user.platformRole === "PLATFORM_ADMIN", "Platform administrator required.", 403, "PLATFORM_FORBIDDEN");
  next();
});
// Every platform query is an explicit cross-organization read.
r.use((_req, _res, next) => runUnscoped(next));
const actor = (req) => ({ userId: req.user._id, name: req.user.name });
const orgKey = (id) => String(id ?? LEGACY_ORGANIZATION_ID);
// Legacy records written before the migration have no organizationId.
const groupByOrganization = (model, match = {}) =>
  model.aggregate([{ $match: match }, { $group: { _id: { $ifNull: ["$organizationId", LEGACY_ORGANIZATION_ID] }, count: { $sum: 1 } } }]);
const asMap = (rows) => new Map(rows.map((row) => [orgKey(row._id), row.count]));

r.get("/overview", async (_req, res) => {
  const [organizations, users, health] = await Promise.all([
    Organization.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
    User.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
    systemHealth(),
  ]);
  res.json({
    organizations: Object.fromEntries(organizations.map((o) => [o._id, o.count])),
    users: Object.fromEntries(users.map((u) => [u._id, u.count])),
    health,
  });
});

r.get("/organizations", async (_req, res) => {
  const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
  const [organizations, members, brands, orders, ordersThisMonth] = await Promise.all([
    Organization.find().sort({ createdAt: 1 }).lean(),
    Membership.aggregate([{ $match: { status: "ACTIVE" } }, { $group: { _id: "$organizationId", count: { $sum: 1 } } }]),
    groupByOrganization(Brand),
    groupByOrganization(Order, { deletedAt: { $exists: false } }),
    groupByOrganization(Order, { deletedAt: { $exists: false }, createdAt: { $gte: monthStart } }),
  ]);
  const [m, b, o, om] = [asMap(members), asMap(brands), asMap(orders), asMap(ordersThisMonth)];
  res.json(
    organizations.map((org) => ({
      _id: org._id,
      name: org.name,
      slug: org.slug,
      status: org.status,
      legacy: Boolean(org.legacy),
      planKey: org.planKey,
      businessModel: org.businessModel,
      modules: org.modules,
      createdAt: org.createdAt,
      suspendedReason: org.suspendedReason,
      usage: { members: m.get(String(org._id)) || 0, brands: b.get(String(org._id)) || 0, orders: o.get(String(org._id)) || 0, ordersThisMonth: om.get(String(org._id)) || 0 },
    })),
  );
});

r.patch("/organizations/:id", async (req, res) => {
  const id = objectId(req.params.id);
  const data = z
    .object({
      status: z.enum(["ACTIVE", "SUSPENDED"]).optional(),
      suspendedReason: z.string().trim().max(500).optional(),
      planKey: z.string().trim().max(40).optional(),
    })
    .strict()
    .parse(req.body);
  // The legacy workspace keeps its access during the whole transition.
  assert(!(isLegacyOrganization(id) && data.status === "SUSPENDED"), "The legacy workspace cannot be suspended.", 409);
  if (data.planKey) assert(await Plan.exists({ key: data.planKey, active: true }), "Unknown plan.");
  const update = {
    ...(data.planKey ? { planKey: data.planKey } : {}),
    ...(data.status === "SUSPENDED" ? { status: "SUSPENDED", suspendedAt: new Date(), suspendedReason: data.suspendedReason || "" } : {}),
    ...(data.status === "ACTIVE" ? { status: "ACTIVE", suspendedAt: null, suspendedReason: "" } : {}),
  };
  const organization = await Organization.findOneAndUpdate({ _id: id }, { $set: update }, { new: true }).lean();
  assert(organization, "Organization not found", 404);
  await platformAudit(actor(req), "ORGANIZATION_UPDATED", { organizationId: id, resourceType: "Organization", resourceId: id, metadata: data, ip: req.ip });
  res.json({ _id: organization._id, status: organization.status, planKey: organization.planKey });
});

r.get("/users", async (req, res) => {
  const q = String(req.query.q || "").trim().slice(0, 100);
  const filter = q ? { $or: [{ email: new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") }, { name: new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") }] } : {};
  const users = await User.find(filter).select("name email status platformRole signupSource lastLoginAt createdAt").sort({ createdAt: -1 }).limit(200).lean();
  const counts = asMap(await Membership.aggregate([{ $match: { userId: { $in: users.map((u) => u._id) }, status: "ACTIVE" } }, { $group: { _id: "$userId", count: { $sum: 1 } } }]));
  res.json(users.map((u) => ({ ...u, organizations: counts.get(String(u._id)) || 0 })));
});

r.patch("/users/:id", async (req, res) => {
  const id = objectId(req.params.id);
  const data = z.object({ status: z.enum(["ACTIVE", "DISABLED"]).optional(), platformAdmin: z.boolean().optional() }).strict().parse(req.body);
  assert(String(id) !== String(req.user._id), "You cannot change your own platform account here.", 409);
  const update = {
    ...(data.status ? { status: data.status } : {}),
    ...(data.platformAdmin === true ? { platformRole: "PLATFORM_ADMIN" } : {}),
  };
  const unset = data.platformAdmin === false ? { platformRole: 1 } : {};
  const user = await User.findOneAndUpdate({ _id: id }, { $set: update, ...(Object.keys(unset).length ? { $unset: unset } : {}) }, { new: true }).lean();
  assert(user, "User not found", 404);
  if (data.status === "DISABLED") await Session.updateMany({ userId: id, revokedAt: null }, { $set: { revokedAt: new Date() } });
  await platformAudit(actor(req), "PLATFORM_USER_UPDATED", { resourceType: "User", resourceId: id, metadata: data, ip: req.ip });
  res.json({ _id: user._id, status: user.status, platformRole: user.platformRole || null });
});

const planInput = z
  .object({
    key: z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9_-]{1,39}$/),
    name: z.string().trim().min(2).max(80),
    description: z.string().trim().max(300).optional(),
    modules: z.array(z.enum(OPTIONAL_MODULES)),
    limits: z.object({ members: z.number().int().min(0).nullable().optional(), brands: z.number().int().min(0).nullable().optional(), ordersPerMonth: z.number().int().min(0).nullable().optional() }).strict().optional(),
    monthlyPrice: z.number().min(0).optional(),
    active: z.boolean().optional(),
  })
  .strict();
r.get("/plans", async (_req, res) => res.json(await Plan.find().sort({ internal: -1, monthlyPrice: 1 }).lean()));
r.post("/plans", async (req, res) => {
  const plan = await Plan.create(planInput.parse(req.body));
  await platformAudit(actor(req), "PLAN_CREATED", { resourceType: "Plan", resourceId: plan.key, ip: req.ip });
  res.status(201).json(plan);
});
r.patch("/plans/:key", async (req, res) => {
  const plan = await Plan.findOne({ key: String(req.params.key) });
  assert(plan, "Plan not found", 404);
  const data = planInput.partial().omit({ key: true }).parse(req.body);
  // Removing a module from a plan never disables it for existing
  // organizations: entitlements are checked when modules are enabled.
  Object.assign(plan, data);
  await plan.save();
  await platformAudit(actor(req), "PLAN_UPDATED", { resourceType: "Plan", resourceId: plan.key, metadata: data, ip: req.ip });
  res.json(plan);
});

r.get("/settings", async (_req, res) => res.json(await PlatformSetting.findById("platform").lean()));
r.patch("/settings", async (req, res) => {
  const data = z.object({ publicSignupEnabled: z.boolean().optional(), defaultPlanKey: z.string().max(40).optional() }).strict().parse(req.body);
  if (data.defaultPlanKey) assert(await Plan.exists({ key: data.defaultPlanKey, active: true, internal: { $ne: true } }), "Unknown plan.");
  const settings = await PlatformSetting.findOneAndUpdate({ _id: "platform" }, { $set: { ...data, updatedBy: actor(req) } }, { new: true, upsert: true }).lean();
  await platformAudit(actor(req), "PLATFORM_SETTINGS_UPDATED", { metadata: data, ip: req.ip });
  res.json(settings);
});

// Connection status per organization: configured or not, never credentials.
r.get("/integrations", async (_req, res) => {
  const [telegram, meta, agencies] = await Promise.all([
    TelegramSetting.find().select("organizationId enabled webhookConfiguredAt lastNotificationError.at").lean(),
    MetaWorkspace.find().select("organizationId hasCredential profiles.hasToken profiles.health pages.intakeEnabled pages.health.lastErrorAt").lean(),
    DeliveryAgency.find().select("organizationId name apiProvider active credentialsConfigured").lean(),
  ]);
  const rows = new Map();
  const row = (id) => {
    const key = orgKey(id);
    if (!rows.has(key)) rows.set(key, { organizationId: key, telegram: null, meta: { workspaces: 0, connected: 0, pages: 0, pagesWithErrors: 0 }, delivery: [] });
    return rows.get(key);
  };
  for (const t of telegram) row(t.organizationId).telegram = { enabled: t.enabled, webhook: Boolean(t.webhookConfiguredAt), lastErrorAt: t.lastNotificationError?.at || null };
  for (const m of meta) {
    const x = row(m.organizationId).meta;
    x.workspaces++;
    if (m.hasCredential) x.connected++;
    x.pages += m.pages?.filter((p) => p.intakeEnabled).length || 0;
    x.pagesWithErrors += m.pages?.filter((p) => p.health?.lastErrorAt).length || 0;
  }
  for (const a of agencies) row(a.organizationId).delivery.push({ name: a.name, provider: a.apiProvider, active: a.active, configured: Boolean(a.credentialsConfigured) });
  res.json([...rows.values()]);
});

r.get("/jobs", async (_req, res) => res.json(await systemHealth()));

r.get("/audit", async (req, res) => {
  const filter = req.query.organizationId ? { organizationId: objectId(String(req.query.organizationId)) } : {};
  res.json(await PlatformAuditLog.find(filter).sort({ createdAt: -1 }).limit(200).lean());
});
r.get("/support-access", async (req, res) =>
  res.json(await SupportAccessGrant.find({ granteeUserId: req.user._id }).sort({ createdAt: -1 }).limit(50).lean()),
);

// Background job queues: depth, failures and the age of the oldest pending
// item. Contains no payloads.
async function systemHealth() {
  const queue = async (model, field, pending, failed) => {
    const [p, f, oldest] = await Promise.all([
      model.countDocuments({ [field]: { $in: pending } }),
      model.countDocuments({ [field]: { $in: failed } }),
      model.findOne({ [field]: { $in: pending } }).sort({ createdAt: 1 }).select("createdAt").lean(),
    ]);
    return { pending: p, failed: f, oldestPendingAt: oldest?.createdAt || null };
  };
  const [notifications, telegramUpdates, metaEvents, domainEvents, deliveryWebhooks, shopify, lastSync] = await Promise.all([
    queue(NotificationOutbox, "status", ["PENDING", "WAITING", "PROCESSING"], ["FAILED"]),
    queue(TelegramUpdate, "status", ["RECEIVED", "PROCESSING"], ["FAILED"]),
    queue(MetaEvent, "state", ["PENDING", "PROCESSING"], ["FAILED"]),
    queue(DomainEvent, "status", ["PENDING", "PROCESSING"], ["FAILED"]),
    queue(DeliveryWebhookEvent, "processingStatus", ["RECEIVED", "PROCESSING", "RETRY_PENDING"], ["FAILED"]),
    queue(Order, "shopify.status", ["PENDING", "IN_PROGRESS"], ["FAILED"]),
    DeliverySyncRun.findOne().sort({ startedAt: -1 }).select("status startedAt finishedAt").lean(),
  ]);
  return {
    database: mongoose.connection.readyState === 1 ? "ok" : "unavailable",
    queues: { notifications, telegramUpdates, metaEvents, domainEvents, deliveryWebhooks, shopify },
    deliverySync: lastSync ? { status: lastSync.status, startedAt: lastSync.startedAt, finishedAt: lastSync.finishedAt } : null,
  };
}

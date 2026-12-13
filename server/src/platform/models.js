import mongoose from "mongoose";
import { actorSchema } from "../models/security.js";
import { OPTIONAL_MODULES } from "../../../shared/modules.js";

const { Schema } = mongoose;

// Subscription plans and their feature entitlements. Prices are displayed
// only: there is no payment processing and no automatic enforcement of
// usage limits until the platform owner explicitly approves monetization.
const planSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, lowercase: true, match: /^[a-z][a-z0-9_-]{1,39}$/ },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    description: { type: String, trim: true, maxlength: 300, default: "" },
    // Optional modules an organization on this plan may enable.
    modules: [{ type: String, enum: OPTIONAL_MODULES }],
    limits: {
      members: { type: Number, min: 0, default: null },
      brands: { type: Number, min: 0, default: null },
      ordersPerMonth: { type: Number, min: 0, default: null },
    },
    monthlyPrice: { type: Number, min: 0, default: 0 },
    currency: { type: String, default: "DZD" },
    active: { type: Boolean, default: true },
    // Not selectable for new organizations (the legacy workspace plan).
    internal: { type: Boolean, default: false },
  },
  { timestamps: true, optimisticConcurrency: true },
);
export const Plan = mongoose.model("Plan", planSchema);

export const DEFAULT_PLANS = Object.freeze([
  {
    key: "legacy",
    name: "Legacy workspace",
    description: "Every module, no limits. Reserved for the original Logix × Tamqo workspace.",
    modules: [...OPTIONAL_MODULES],
    internal: true,
  },
  {
    key: "standard",
    name: "Standard",
    description: "Every module. Usage limits are reported, not enforced.",
    modules: [...OPTIONAL_MODULES],
  },
]);

export const PlatformSetting = mongoose.model(
  "PlatformSetting",
  new Schema(
    {
      _id: { type: String, default: "platform" },
      // Self-service organization sign-up is closed until the platform owner
      // opens it from Platform administration.
      publicSignupEnabled: { type: Boolean, default: false },
      defaultPlanKey: { type: String, default: "standard" },
      updatedBy: actorSchema,
    },
    { timestamps: true, optimisticConcurrency: true },
  ),
);

// Explicit, time-limited and audited support access. An organization owner
// grants it; a platform administrator gains read-only access to that
// organization only while the grant is active.
const supportGrantSchema = new Schema(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    granteeUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    reason: { type: String, trim: true, maxlength: 500, required: true },
    expiresAt: { type: Date, required: true },
    revokedAt: Date,
    grantedBy: actorSchema,
    revokedBy: actorSchema,
    lastUsedAt: Date,
  },
  { timestamps: true },
);
supportGrantSchema.index({ granteeUserId: 1, organizationId: 1, expiresAt: -1 });
export const SupportAccessGrant = mongoose.model("SupportAccessGrant", supportGrantSchema);

// Platform-level audit trail, separate from organization audit logs.
const platformAuditSchema = new Schema({
  actorId: { type: Schema.Types.ObjectId, index: true },
  actorName: String,
  action: { type: String, required: true, index: true },
  organizationId: { type: Schema.Types.ObjectId, index: true },
  resourceType: String,
  resourceId: String,
  metadata: Schema.Types.Mixed,
  ip: String,
  createdAt: { type: Date, default: Date.now, index: true },
});
export const PlatformAuditLog = mongoose.model("PlatformAuditLog", platformAuditSchema);

export const platformAudit = (actor, action, { organizationId, resourceType, resourceId, metadata, ip } = {}) =>
  PlatformAuditLog.create({
    actorId: actor?.userId,
    actorName: actor?.name || "System",
    action,
    organizationId,
    resourceType,
    resourceId: resourceId == null ? undefined : String(resourceId),
    metadata,
    ip,
  });

export async function ensurePlatformDefaults() {
  for (const plan of DEFAULT_PLANS)
    await Plan.updateOne({ key: plan.key }, { $setOnInsert: plan }, { upsert: true });
  await PlatformSetting.updateOne(
    { _id: "platform" },
    { $setOnInsert: { publicSignupEnabled: false, defaultPlanKey: "standard" } },
    { upsert: true },
  );
}

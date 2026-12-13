import mongoose from "mongoose";
import { actorSchema } from "../../models/security.js";
import { PERMISSIONS } from "../../../../shared/permissions.js";
import { OPERATIONAL_ROLES } from "../../../../shared/tracking.js";
import { MODULE_KEYS } from "../../../../shared/modules.js";
import { BUSINESS_TEMPLATES } from "../../../../shared/businessTemplates.js";
import { tenantScoped } from "./plugin.js";

const { Schema } = mongoose;

// Organization: the primary data isolation boundary.
const organizationSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 150 },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 80 },
    status: { type: String, enum: ["ACTIVE", "SUSPENDED", "ARCHIVED"], default: "ACTIVE", index: true },
    // The pre-platform Logix × Tamqo installation.
    legacy: { type: Boolean, default: false },
    businessModel: { type: String, enum: BUSINESS_TEMPLATES.map((t) => t.key) },
    // Enabled optional modules. Core modules are always active.
    modules: [{ type: String, enum: MODULE_KEYS }],
    planKey: { type: String, default: "standard" },
    currency: { type: String, default: "DZD", uppercase: true, maxlength: 3 },
    timezone: { type: String, default: "Africa/Algiers" },
    country: { type: String, default: "DZ", uppercase: true, maxlength: 2 },
    onboardingCompletedAt: Date,
    suspendedAt: Date,
    suspendedReason: { type: String, maxlength: 500 },
    createdBy: actorSchema,
  },
  { timestamps: true, optimisticConcurrency: true },
);
export const Organization = mongoose.model("Organization", organizationSchema);

// Brand: a commercial identity inside an organization. `code` is the stable
// identifier stored on order items, expenses and sales (the legacy business
// codes LOGIX and TAMQO are the codes of the legacy brands).
const brandSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    code: { type: String, required: true, uppercase: true, trim: true, match: /^[A-Z][A-Z0-9_]{1,29}$/ },
    legacyCode: { type: String, enum: ["LOGIX", "TAMQO"] },
    color: { type: String, match: /^#[0-9a-f]{6}$/i, default: "#475569" },
    active: { type: Boolean, default: true },
    isDefault: { type: Boolean, default: false },
    sortOrder: { type: Number, default: 0 },
  },
  { timestamps: true, optimisticConcurrency: true },
);
brandSchema.plugin(tenantScoped);
brandSchema.index({ organizationId: 1, code: 1 }, { unique: true });
export const Brand = mongoose.model("Brand", brandSchema);

const locationSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    type: { type: String, enum: ["STORE", "WAREHOUSE", "OFFICE", "PRODUCTION"], default: "OFFICE" },
    address: { type: String, trim: true, maxlength: 500, default: "" },
    active: { type: Boolean, default: true },
  },
  { timestamps: true, optimisticConcurrency: true },
);
locationSchema.plugin(tenantScoped);
locationSchema.index({ organizationId: 1, name: 1 }, { unique: true });
export const Location = mongoose.model("Location", locationSchema);

// Role: a named permission set of one organization.
const roleSchema = new Schema(
  {
    key: { type: String, required: true, lowercase: true, trim: true, match: /^[a-z][a-z0-9_]{1,39}$/ },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    description: { type: String, trim: true, maxlength: 300, default: "" },
    permissions: [{ type: String, enum: PERMISSIONS }],
    operationalRoles: [{ type: String, enum: OPERATIONAL_ROLES }],
    // Created from a template; owners cannot be demoted below the owner role.
    template: String,
    owner: { type: Boolean, default: false },
    system: { type: Boolean, default: false },
  },
  { timestamps: true, optimisticConcurrency: true },
);
roleSchema.plugin(tenantScoped);
roleSchema.index({ organizationId: 1, key: 1 }, { unique: true });
export const Role = mongoose.model("Role", roleSchema);

const teamSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, trim: true, maxlength: 300, default: "" },
  },
  { timestamps: true, optimisticConcurrency: true },
);
teamSchema.plugin(tenantScoped);
teamSchema.index({ organizationId: 1, name: 1 }, { unique: true });
export const Team = mongoose.model("Team", teamSchema);

// Membership: a global user account inside one organization. Memberships are
// the authorization source; they are resolved explicitly (never through the
// tenant plugin) because a user lists the organizations they belong to.
const membershipSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    status: { type: String, enum: ["ACTIVE", "DISABLED"], default: "ACTIVE" },
    roleId: { type: Schema.Types.ObjectId, ref: "Role" },
    // Legacy compatibility adapter: the member's permissions, role and
    // business access are read from the User record exactly as before the
    // platform, so the existing administration screens keep working.
    inheritUserGrants: { type: Boolean, default: false },
    // Brand access by brand code. allBrands grants every current and future brand.
    allBrands: { type: Boolean, default: true },
    brandCodes: [{ type: String, uppercase: true }],
    operationalRoles: [{ type: String, enum: OPERATIONAL_ROLES }],
    teamIds: [{ type: Schema.Types.ObjectId, ref: "Team" }],
    joinedAt: { type: Date, default: Date.now },
    invitedBy: actorSchema,
    lastActiveAt: Date,
  },
  { timestamps: true, optimisticConcurrency: true },
);
membershipSchema.index({ userId: 1, organizationId: 1 }, { unique: true });
membershipSchema.index({ organizationId: 1, status: 1 });
export const Membership = mongoose.model("Membership", membershipSchema);

// Single-use invitation link. Only the SHA-256 of the token is stored.
const invitationSchema = new Schema(
  {
    email: { type: String, required: true, lowercase: true, trim: true },
    roleId: { type: Schema.Types.ObjectId, ref: "Role", required: true },
    tokenHash: { type: String, required: true, unique: true, select: false },
    expiresAt: { type: Date, required: true },
    acceptedAt: Date,
    acceptedBy: { type: Schema.Types.ObjectId, ref: "User" },
    revokedAt: Date,
    invitedBy: actorSchema,
  },
  { timestamps: true },
);
invitationSchema.plugin(tenantScoped);
invitationSchema.index({ organizationId: 1, email: 1, createdAt: -1 });
export const Invitation = mongoose.model("Invitation", invitationSchema);

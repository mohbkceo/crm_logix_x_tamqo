import { Router } from "express";
import { z } from "zod";
import { createHash, randomBytes } from "node:crypto";
import { assert } from "../../errors.js";
import { P, can, requirePermission } from "../../authorization.js";
import { audit, User } from "../../models/security.js";
import { Organization, Brand, Location, Role, Membership, Team, Invitation } from "../../core/tenancy/models.js";
import { runUnscoped } from "../../core/tenancy/context.js";
import { isLegacyOrganization } from "../../core/tenancy/legacy.js";
import { resolveOrganization, organizationSummary, membershipsFor } from "../../core/tenancy/membership.js";
import { ensureDeliveryDefaults } from "../../services/delivery/deliveryDefaults.js";
import { createOrganization, selectOrganization, planFor, brandCodeFrom } from "./service.js";
import { PlatformSetting, SupportAccessGrant, platformAudit } from "../../platform/models.js";
import { Order, Shipment } from "../../models/index.js";
import { PERMISSIONS } from "../../../../shared/permissions.js";
import { OPERATIONAL_ROLES } from "../../../../shared/tracking.js";
import { MODULES, OPTIONAL_MODULES, activeModules } from "../../../../shared/modules.js";
import { BUSINESS_TEMPLATES } from "../../../../shared/businessTemplates.js";
import { ROLE_TEMPLATES } from "../../../../shared/roleTemplates.js";
import { objectId } from "../../services/filters.js";
import { workflowRoutes } from "../workflows/routes.js";
import { automationRoutes } from "../events/routes.js";
import { catalogRoutes } from "../catalog/routes.js";
import { financeRoutes } from "../finance/routes.js";

const sha256 = (value) => createHash("sha256").update(String(value)).digest("hex");
const actorOf = (req) => ({ userId: (req.account || req.user)._id, name: (req.account || req.user).name });

// ---------------------------------------------------------------------------
// Account-level: the organizations of the signed-in account (no tenant
// context: membership is the only source of organization identity here).
// ---------------------------------------------------------------------------
export const accountOrganizationRoutes = Router();
const account = accountOrganizationRoutes;

account.get("/", async (req, res) => {
  const resolved = await resolveOrganization(req.user, { session: req.session });
  res.json({
    current: resolved.organization ? String(resolved.organization._id) : null,
    organizations: resolved.memberships.map(({ organization, membership }) => ({
      ...organizationSummary(organization),
      membership: { _id: membership._id, status: membership.status },
    })),
  });
});

account.get("/templates", async (_req, res) => {
  const settings = await PlatformSetting.findById("platform").lean();
  const plan = await planFor(settings?.defaultPlanKey || "standard");
  res.json({
    businessTemplates: BUSINESS_TEMPLATES,
    modules: MODULES.map((m) => ({ ...m, entitled: m.core || Boolean(plan?.modules.includes(m.key)) })),
    roleTemplates: ROLE_TEMPLATES.map(({ key, name, description }) => ({ key, name, description })),
  });
});

const createInput = z
  .object({
    name: z.string().trim().min(2).max(150),
    businessModel: z.enum(BUSINESS_TEMPLATES.map((t) => t.key)),
    modules: z.array(z.enum(OPTIONAL_MODULES)).max(OPTIONAL_MODULES.length).optional(),
    brandName: z.string().trim().min(2).max(120).optional(),
    currency: z.string().trim().length(3).toUpperCase().optional(),
  })
  .strict();

// Onboarding: create an organization (steps 1–3 of the wizard).
account.post("/", async (req, res) => {
  const settings = await PlatformSetting.findById("platform").lean();
  assert(
    settings?.publicSignupEnabled || req.user.platformRole === "PLATFORM_ADMIN",
    "Creating organizations is not available. Contact the platform administrator.",
    403,
    "SIGNUP_DISABLED",
  );
  const organization = await createOrganization(req.user, createInput.parse(req.body));
  await selectOrganization(req.user, req.session, organization._id);
  await platformAudit(actorOf(req), "ORGANIZATION_CREATED", { organizationId: organization._id, resourceType: "Organization", resourceId: organization._id, ip: req.ip });
  res.status(201).json(organizationSummary(organization));
});

// Organization switcher: only organizations the account belongs to.
account.post("/switch", async (req, res) => {
  const organizationId = objectId(req.body?.organizationId);
  const resolved = await resolveOrganization(req.user, { requested: organizationId });
  assert(resolved.organization, "You are not a member of this organization.", 403, "ORGANIZATION_FORBIDDEN");
  await selectOrganization(req.user, req.session, resolved.organization._id);
  res.json(organizationSummary(resolved.organization));
});

account.post("/invitations/accept", async (req, res) => {
  const token = z.string().regex(/^[a-f\d]{64}$/).parse(req.body?.token);
  const result = await runUnscoped(async () => {
    const invitation = await Invitation.findOneAndUpdate(
      { tokenHash: sha256(token), acceptedAt: null, revokedAt: null, expiresAt: { $gt: new Date() } },
      { $set: { acceptedAt: new Date(), acceptedBy: req.user._id } },
    );
    assert(invitation, "This invitation is invalid or has expired.", 404);
    assert(invitation.email === req.user.email, "This invitation was sent to another email address.", 403);
    const organization = await Organization.findOne({ _id: invitation.organizationId, status: "ACTIVE" });
    assert(organization, "This organization is unavailable.", 403);
    await Membership.updateOne(
      { userId: req.user._id, organizationId: organization._id },
      {
        $set: { status: "ACTIVE", roleId: invitation.roleId, inheritUserGrants: false },
        $setOnInsert: { allBrands: true, joinedAt: new Date(), invitedBy: invitation.invitedBy },
      },
      { upsert: true },
    );
    return organization;
  });
  await selectOrganization(req.user, req.session, result._id);
  res.json(organizationSummary(result));
});

// ---------------------------------------------------------------------------
// Current organization administration (tenant context active).
// ---------------------------------------------------------------------------
export const organizationRoutes = Router();
const org = organizationRoutes;
const manageOrg = requirePermission(P.organization.manage);

org.use("/workflows", workflowRoutes);
org.use("/automations", automationRoutes);
org.use("/catalog", catalogRoutes);
org.use("/finance", financeRoutes);

org.get("/", async (req, res) => {
  const [brands, locations, plan, members] = await Promise.all([
    Brand.find().sort({ sortOrder: 1, name: 1 }).lean(),
    Location.find().sort({ name: 1 }).lean(),
    planFor(req.organization.planKey),
    Membership.countDocuments({ organizationId: req.organization._id, status: "ACTIVE" }),
  ]);
  res.json({
    organization: organizationSummary(req.organization),
    brands,
    locations,
    plan: plan && { key: plan.key, name: plan.name, modules: plan.modules, limits: plan.limits },
    usage: { members, brands: brands.length },
    membership: { _id: req.membership._id, support: Boolean(req.membership.support), role: req.user.organizationRole || null },
  });
});

org.patch("/", manageOrg, async (req, res) => {
  const data = z
    .object({
      name: z.string().trim().min(2).max(150).optional(),
      currency: z.string().trim().length(3).toUpperCase().optional(),
      timezone: z.string().trim().min(3).max(60).optional(),
      onboardingCompleted: z.boolean().optional(),
    })
    .strict()
    .parse(req.body);
  const update = {
    ...(data.name ? { name: data.name } : {}),
    ...(data.currency ? { currency: data.currency } : {}),
    ...(data.timezone ? { timezone: data.timezone } : {}),
    ...(data.onboardingCompleted ? { onboardingCompletedAt: req.organization.onboardingCompletedAt || new Date() } : {}),
  };
  const updated = await Organization.findOneAndUpdate({ _id: req.organization._id }, { $set: update }, { new: true });
  await audit(req.actor, "ORGANIZATION_UPDATED", "Organization", updated._id, undefined, update);
  res.json(organizationSummary(updated));
});

// Brands ---------------------------------------------------------------------
const brandInput = z
  .object({
    name: z.string().trim().min(2).max(120),
    code: z.string().trim().min(2).max(30).optional(),
    color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
    active: z.boolean().optional(),
    isDefault: z.boolean().optional(),
  })
  .strict();
org.get("/brands", async (_req, res) => res.json(await Brand.find().sort({ sortOrder: 1, name: 1 }).lean()));
org.post("/brands", manageOrg, async (req, res) => {
  const data = brandInput.parse(req.body);
  const plan = await planFor(req.organization.planKey);
  const count = await Brand.countDocuments();
  const brand = await Brand.create({ ...data, code: brandCodeFrom(data.code || data.name), sortOrder: count, isDefault: count === 0 });
  await audit(req.actor, "BRAND_CREATED", "Brand", brand._id, brand.code, { limit: plan?.limits?.brands ?? null });
  res.status(201).json(brand);
});
org.patch("/brands/:id", manageOrg, async (req, res) => {
  const data = brandInput.partial().parse(req.body);
  const brand = await Brand.findById(objectId(req.params.id));
  assert(brand, "Brand not found", 404);
  // Brand codes are stored on historical orders: they never change.
  assert(!data.code || brandCodeFrom(data.code) === brand.code, "A brand code cannot change once created.");
  assert(!(brand.legacyCode && data.active === false), "Legacy business units cannot be deactivated.");
  Object.assign(brand, { name: data.name ?? brand.name, color: data.color ?? brand.color, active: data.active ?? brand.active });
  await brand.save();
  await audit(req.actor, "BRAND_UPDATED", "Brand", brand._id, brand.code, data);
  res.json(brand);
});

// Locations ------------------------------------------------------------------
const locationInput = z
  .object({
    name: z.string().trim().min(2).max(120),
    type: z.enum(["STORE", "WAREHOUSE", "OFFICE", "PRODUCTION"]).optional(),
    address: z.string().trim().max(500).optional(),
    active: z.boolean().optional(),
  })
  .strict();
org.get("/locations", async (_req, res) => res.json(await Location.find().sort({ name: 1 }).lean()));
org.post("/locations", manageOrg, async (req, res) => {
  const location = await Location.create(locationInput.parse(req.body));
  await audit(req.actor, "LOCATION_CREATED", "Location", location._id);
  res.status(201).json(location);
});
org.patch("/locations/:id", manageOrg, async (req, res) => {
  const location = await Location.findById(objectId(req.params.id));
  assert(location, "Location not found", 404);
  Object.assign(location, locationInput.partial().parse(req.body));
  await location.save();
  await audit(req.actor, "LOCATION_UPDATED", "Location", location._id);
  res.json(location);
});

// Modules --------------------------------------------------------------------
// Work that would stop being visible when a module is turned off. Disabling
// never deletes data and background processing of pending work continues,
// but the administrator must acknowledge it.
const PENDING_WORK = {
  confirmation: () => Order.countDocuments({ confirmationHold: true, deletedAt: { $exists: false } }),
  production: () => Order.countDocuments({ "tracking.stage": { $in: ["PREPARING", "AT_PRODUCTION"] }, deletedAt: { $exists: false } }),
  design: () => Order.countDocuments({ "tracking.stage": "PREPARING", deletedAt: { $exists: false } }),
  delivery: () => Shipment.countDocuments({ status: { $nin: ["DELIVERED", "RETURNED", "CANCELLED"] } }),
};
org.get("/modules", async (req, res) => {
  const plan = await planFor(req.organization.planKey);
  const enabled = activeModules(req.organization);
  res.json(
    MODULES.map((m) => ({
      ...m,
      enabled: enabled.includes(m.key),
      entitled: m.core || Boolean(plan?.modules.includes(m.key)),
    })),
  );
});
org.put("/modules", manageOrg, async (req, res) => {
  const data = z
    .object({ modules: z.array(z.enum(OPTIONAL_MODULES)), acknowledgePending: z.boolean().optional() })
    .strict()
    .parse(req.body);
  const plan = await planFor(req.organization.planKey);
  const requested = [...new Set(data.modules)];
  const notEntitled = requested.filter((m) => !plan?.modules.includes(m));
  assert(!notEntitled.length, `Not included in your plan: ${notEntitled.join(", ")}`, 403, "NOT_ENTITLED");
  const disabled = activeModules(req.organization).filter((m) => OPTIONAL_MODULES.includes(m) && !requested.includes(m));
  const pending = {};
  for (const key of disabled) if (PENDING_WORK[key]) {
    const count = await PENDING_WORK[key]();
    if (count) pending[key] = count;
  }
  if (Object.keys(pending).length && !data.acknowledgePending)
    return res.status(409).json({
      error: {
        code: "PENDING_WORK",
        message: "Some modules still have pending work. It stays stored and processed; confirm to hide these modules.",
        pending,
        requestId: req.id,
      },
    });
  const updated = await Organization.findOneAndUpdate({ _id: req.organization._id }, { $set: { modules: requested } }, { new: true });
  if (requested.includes("delivery")) await ensureDeliveryDefaults();
  await audit(req.actor, "MODULES_UPDATED", "Organization", updated._id, undefined, { enabled: requested, disabled, pending });
  res.json(organizationSummary(updated));
});

// Roles ----------------------------------------------------------------------
const roleInput = z
  .object({
    name: z.string().trim().min(2).max(80),
    key: z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9_]{1,39}$/).optional(),
    description: z.string().trim().max(300).optional(),
    permissions: z.array(z.enum(PERMISSIONS.filter((p) => !p.startsWith("registrationKey.")))).max(PERMISSIONS.length),
    operationalRoles: z.array(z.enum(OPERATIONAL_ROLES)).optional(),
  })
  .strict();
const manageRoles = requirePermission(P.roles.manage);
org.get("/roles", requirePermission(P.members.view, P.roles.manage), async (_req, res) => {
  const [roles, counts] = await Promise.all([
    Role.find().sort({ owner: -1, name: 1 }).lean(),
    Membership.aggregate([{ $match: { organizationId: _req.organization._id, roleId: { $ne: null } } }, { $group: { _id: "$roleId", count: { $sum: 1 } } }]),
  ]);
  const byRole = new Map(counts.map((c) => [String(c._id), c.count]));
  res.json(roles.map((r) => ({ ...r, members: byRole.get(String(r._id)) || 0 })));
});
org.get("/permissions", (_req, res) =>
  res.json({ permissions: PERMISSIONS.filter((p) => !p.startsWith("registrationKey.")), operationalRoles: OPERATIONAL_ROLES, templates: ROLE_TEMPLATES }),
);
org.post("/roles", manageRoles, async (req, res) => {
  const data = roleInput.parse(req.body);
  const key = data.key || brandCodeFrom(data.name).toLowerCase();
  const role = await Role.create({ ...data, key, system: false });
  await audit(req.actor, "ROLE_CREATED", "Role", role._id, undefined, { key, permissions: role.permissions.length });
  res.status(201).json(role);
});
org.patch("/roles/:id", manageRoles, async (req, res) => {
  const role = await Role.findById(objectId(req.params.id));
  assert(role, "Role not found", 404);
  assert(!role.owner, "The owner role always has every permission.", 409);
  const data = roleInput.partial().omit({ key: true }).parse(req.body);
  Object.assign(role, data);
  await role.save();
  await audit(req.actor, "ROLE_UPDATED", "Role", role._id, undefined, { permissions: role.permissions.length });
  res.json(role);
});
org.delete("/roles/:id", manageRoles, async (req, res) => {
  const role = await Role.findById(objectId(req.params.id));
  assert(role, "Role not found", 404);
  assert(!role.owner, "The owner role cannot be deleted.", 409);
  assert(!(await Membership.exists({ roleId: role._id })), "Reassign this role's members first.", 409);
  await Role.deleteOne({ _id: role._id });
  await audit(req.actor, "ROLE_DELETED", "Role", role._id);
  res.status(204).end();
});

// Members --------------------------------------------------------------------
const manageMembers = requirePermission(P.members.manage);
org.get("/members", requirePermission(P.members.view, P.members.manage), async (req, res) => {
  const memberships = await Membership.find({ organizationId: req.organization._id }).sort({ joinedAt: 1 }).lean();
  const [users, roles] = await Promise.all([
    User.find({ _id: { $in: memberships.map((m) => m.userId) } }).select("name email status lastLoginAt role").lean(),
    Role.find().select("name key owner").lean(),
  ]);
  const userById = new Map(users.map((u) => [String(u._id), u]));
  const roleById = new Map(roles.map((r) => [String(r._id), r]));
  res.json(
    memberships.map((m) => {
      const u = userById.get(String(m.userId));
      return {
        _id: m._id,
        userId: m.userId,
        name: u?.name,
        email: u?.email,
        accountStatus: u?.status,
        lastLoginAt: u?.lastLoginAt,
        status: m.status,
        role: m.inheritUserGrants ? { name: `Legacy (${u?.role || "EMPLOYEE"})`, legacy: true } : roleById.get(String(m.roleId)) || null,
        allBrands: m.allBrands,
        brandCodes: m.brandCodes,
        operationalRoles: m.operationalRoles,
        teamIds: m.teamIds,
        joinedAt: m.joinedAt,
      };
    }),
  );
});

const ownerRoleIds = async () => (await Role.find({ owner: true }).select("_id").lean()).map((r) => String(r._id));
async function assertKeepsOwner(membership, change) {
  const owners = await ownerRoleIds();
  if (!owners.includes(String(membership.roleId))) return;
  const losesOwner = change.status === "DISABLED" || (change.roleId && !owners.includes(String(change.roleId)));
  if (!losesOwner) return;
  const others = await Membership.countDocuments({
    organizationId: membership.organizationId,
    _id: { $ne: membership._id },
    status: "ACTIVE",
    roleId: { $in: owners },
  });
  assert(others > 0, "An organization must keep at least one active owner.", 409);
}

org.patch("/members/:id", manageMembers, async (req, res) => {
  const data = z
    .object({
      roleId: z.string().regex(/^[a-f\d]{24}$/i).optional(),
      status: z.enum(["ACTIVE", "DISABLED"]).optional(),
      allBrands: z.boolean().optional(),
      brandCodes: z.array(z.string().trim().toUpperCase()).max(100).optional(),
      operationalRoles: z.array(z.enum(OPERATIONAL_ROLES)).optional(),
      teamIds: z.array(z.string().regex(/^[a-f\d]{24}$/i)).max(50).optional(),
    })
    .strict()
    .parse(req.body);
  const membership = await Membership.findOne({ _id: objectId(req.params.id), organizationId: req.organization._id });
  assert(membership, "Member not found", 404);
  assert(String(membership.userId) !== String(req.account._id) || !data.status, "You cannot disable your own membership.", 409);
  if (data.roleId) {
    const role = await Role.findById(data.roleId).lean();
    assert(role, "Role not found", 404);
    const owners = await ownerRoleIds();
    // Only owners appoint owners.
    assert(!role.owner || owners.includes(String(req.membership.roleId)), "Only an owner can appoint another owner.", 403);
  }
  if (data.brandCodes) {
    const valid = new Set((await Brand.find().select("code").lean()).map((b) => b.code));
    assert(data.brandCodes.every((c) => valid.has(c)), "Unknown brand.");
  }
  if (data.teamIds?.length)
    assert((await Team.countDocuments({ _id: { $in: data.teamIds } })) === data.teamIds.length, "Unknown team.");
  await assertKeepsOwner(membership, data);
  Object.assign(membership, data);
  // Assigning an organization role replaces legacy User grants explicitly.
  if (data.roleId) membership.inheritUserGrants = false;
  await membership.save();
  await audit(req.actor, "MEMBER_UPDATED", "Membership", membership._id, undefined, { ...data, userId: membership.userId });
  res.json({ _id: membership._id, status: membership.status, roleId: membership.roleId });
});

// Invitations: a single-use link the administrator shares with the person.
// Existing accounts accept it after signing in; the platform sends no email.
org.get("/invitations", manageMembers, async (_req, res) =>
  res.json(await Invitation.find({ acceptedAt: null, revokedAt: null, expiresAt: { $gt: new Date() } }).sort({ createdAt: -1 }).lean()),
);
org.post("/invitations", manageMembers, async (req, res) => {
  const data = z
    .object({ email: z.string().trim().email().toLowerCase(), roleId: z.string().regex(/^[a-f\d]{24}$/i) })
    .strict()
    .parse(req.body);
  const role = await Role.findById(data.roleId).lean();
  assert(role, "Role not found", 404);
  assert(!role.owner || (await ownerRoleIds()).includes(String(req.membership.roleId)), "Only an owner can invite an owner.", 403);
  const token = randomBytes(32).toString("hex");
  const invitation = await Invitation.create({
    email: data.email,
    roleId: role._id,
    tokenHash: sha256(token),
    expiresAt: new Date(Date.now() + 7 * 86400000),
    invitedBy: actorOf(req),
  });
  await audit(req.actor, "MEMBER_INVITED", "Invitation", invitation._id, undefined, { email: data.email, role: role.key });
  // The token is returned once and never stored in clear.
  res.status(201).json({ _id: invitation._id, email: invitation.email, expiresAt: invitation.expiresAt, token });
});
org.delete("/invitations/:id", manageMembers, async (req, res) => {
  const updated = await Invitation.updateOne({ _id: objectId(req.params.id), acceptedAt: null }, { $set: { revokedAt: new Date() } });
  assert(updated.matchedCount, "Invitation not found", 404);
  await audit(req.actor, "INVITATION_REVOKED", "Invitation", req.params.id);
  res.status(204).end();
});

// Teams ----------------------------------------------------------------------
const teamInput = z.object({ name: z.string().trim().min(2).max(120), description: z.string().trim().max(300).optional() }).strict();
org.get("/teams", requirePermission(P.members.view, P.members.manage), async (_req, res) => res.json(await Team.find().sort({ name: 1 }).lean()));
org.post("/teams", manageMembers, async (req, res) => res.status(201).json(await Team.create(teamInput.parse(req.body))));
org.patch("/teams/:id", manageMembers, async (req, res) => {
  const team = await Team.findById(objectId(req.params.id));
  assert(team, "Team not found", 404);
  Object.assign(team, teamInput.partial().parse(req.body));
  await team.save();
  res.json(team);
});
org.delete("/teams/:id", manageMembers, async (req, res) => {
  const id = objectId(req.params.id);
  assert(await Team.exists({ _id: id }), "Team not found", 404);
  await Membership.updateMany({ organizationId: req.organization._id, teamIds: id }, { $pull: { teamIds: id } });
  await Team.deleteOne({ _id: id });
  res.status(204).end();
});

// Support access -------------------------------------------------------------
// Owners grant a named platform administrator time-limited, read-only access.
const ownerOnly = async (req) => {
  assert(!req.membership.support, "Support access cannot grant support access.", 403);
  assert((await ownerRoleIds()).includes(String(req.membership.roleId)) || (isLegacyOrganization(req.organization._id) && req.user.role === "SUPER_ADMIN"), "Only an owner can manage support access.", 403);
};
org.get("/support-access", async (req, res) => {
  await ownerOnly(req);
  res.json(await runUnscoped(() => SupportAccessGrant.find({ organizationId: req.organization._id }).sort({ createdAt: -1 }).limit(50).lean()));
});
org.post("/support-access", async (req, res) => {
  await ownerOnly(req);
  const data = z
    .object({ email: z.string().trim().email().toLowerCase(), hours: z.number().int().min(1).max(72), reason: z.string().trim().min(5).max(500) })
    .strict()
    .parse(req.body);
  const grantee = await runUnscoped(() => User.findOne({ email: data.email, platformRole: "PLATFORM_ADMIN", status: "ACTIVE" }).lean());
  assert(grantee, "No platform administrator uses this email.", 404);
  const grant = await SupportAccessGrant.create({
    organizationId: req.organization._id,
    granteeUserId: grantee._id,
    reason: data.reason,
    expiresAt: new Date(Date.now() + data.hours * 3600000),
    grantedBy: actorOf(req),
  });
  await audit(req.actor, "SUPPORT_ACCESS_GRANTED", "SupportAccessGrant", grant._id, undefined, { grantee: grantee.email, hours: data.hours });
  await platformAudit(actorOf(req), "SUPPORT_ACCESS_GRANTED", { organizationId: req.organization._id, resourceType: "SupportAccessGrant", resourceId: grant._id });
  res.status(201).json(grant);
});
org.delete("/support-access/:id", async (req, res) => {
  await ownerOnly(req);
  const grant = await SupportAccessGrant.findOneAndUpdate(
    { _id: objectId(req.params.id), organizationId: req.organization._id, revokedAt: null },
    { $set: { revokedAt: new Date(), revokedBy: actorOf(req) } },
    { new: true },
  );
  assert(grant, "Grant not found", 404);
  await audit(req.actor, "SUPPORT_ACCESS_REVOKED", "SupportAccessGrant", grant._id);
  res.status(204).end();
});

export { membershipsFor, can };

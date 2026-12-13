import mongoose from "mongoose";
import { User } from "../../models/security.js";
import { Organization, Brand, Role, Membership } from "./models.js";
import { runUnscoped, toObjectId } from "./context.js";
import {
  LEGACY_ORGANIZATION_ID,
  LEGACY_ORGANIZATION_SLUG,
  LEGACY_BRANDS,
  isLegacyOrganization,
} from "./legacy.js";
import { OPTIONAL_MODULES, activeModules } from "../../../../shared/modules.js";
import { roleTemplate } from "../../../../shared/roleTemplates.js";
import { SupportAccessGrant, platformAudit } from "../../platform/models.js";

// Registers the legacy Logix × Tamqo organization, its two business units
// and a membership for every existing employee. Additive and idempotent:
// it never changes an existing record, so it is safe at every startup.
export async function ensureLegacyOrganization() {
  await runUnscoped(async () => {
    await Organization.updateOne(
      { _id: LEGACY_ORGANIZATION_ID },
      {
        $setOnInsert: {
          name: "Logix × Tamqo",
          slug: LEGACY_ORGANIZATION_SLUG,
          legacy: true,
          status: "ACTIVE",
          businessModel: "mixed",
          // Every module currently in use stays enabled. Automations run on
          // the generalized order services, which the legacy workspace does
          // not use yet, so they are not enabled here.
          modules: OPTIONAL_MODULES.filter((m) => m !== "automations"),
          planKey: "legacy",
          currency: "DZD",
          timezone: "Africa/Algiers",
          country: "DZ",
          onboardingCompletedAt: new Date(),
        },
      },
      { upsert: true },
    );
    for (const [index, brand] of LEGACY_BRANDS.entries())
      await Brand.updateOne(
        { organizationId: LEGACY_ORGANIZATION_ID, code: brand.code },
        {
          $setOnInsert: {
            name: brand.name,
            legacyCode: brand.legacyCode,
            color: brand.color,
            active: true,
            isDefault: index === 0,
            sortOrder: index,
          },
        },
        { upsert: true },
      );
    await ensureLegacyMemberships();
  });
}

// Employees created before the platform (or through the legacy employee
// administration and registration key) are members of the legacy
// workspace. Self-service platform sign-ups are never added automatically.
// Removing someone from the legacy workspace disables the membership, so
// this never re-adds a removed member.
export async function ensureLegacyMemberships() {
  const [users, members] = await Promise.all([
    User.find({ signupSource: { $ne: "PLATFORM" } }).distinct("_id"),
    Membership.distinct("userId", { organizationId: LEGACY_ORGANIZATION_ID }),
  ]);
  const have = new Set(members.map(String));
  const missing = users.filter((id) => !have.has(String(id)));
  if (!missing.length) return 0;
  await Membership.bulkWrite(
    missing.map((userId) => ({
      updateOne: {
        filter: { userId, organizationId: LEGACY_ORGANIZATION_ID },
        update: {
          $setOnInsert: {
            status: "ACTIVE",
            inheritUserGrants: true,
            allBrands: true,
            joinedAt: new Date(),
          },
        },
        upsert: true,
      },
    })),
  );
  return missing.length;
}

// Active memberships of a user in active organizations.
export async function membershipsFor(userId) {
  return runUnscoped(async () => {
    const memberships = await Membership.find({ userId, status: "ACTIVE" }).lean();
    if (!memberships.length) return [];
    const organizations = await Organization.find({
      _id: { $in: memberships.map((m) => m.organizationId) },
    }).lean();
    const byId = new Map(organizations.map((o) => [String(o._id), o]));
    return memberships
      .map((membership) => ({ membership, organization: byId.get(String(membership.organizationId)) }))
      .filter((m) => m.organization);
  });
}

// The organization of a request: an explicit header (validated against the
// user's memberships), then the session's selection, then the last used
// organization, then the legacy workspace, then the first membership. A
// client-supplied identifier is never trusted without a membership.
let legacyReady = false;
async function ensureLegacyWorkspaceRecord() {
  if (legacyReady) return;
  if (!(await runUnscoped(() => Organization.exists({ _id: LEGACY_ORGANIZATION_ID })))) await ensureLegacyOrganization();
  legacyReady = true;
}

export async function resolveOrganization(user, { requested, session } = {}) {
  if (user.signupSource !== "PLATFORM") await ensureLegacyWorkspaceRecord();
  let all = await membershipsFor(user._id);
  // Accounts created by legacy paths (bootstrap, scripts, direct inserts)
  // join the legacy workspace exactly as at startup. A removed member keeps a
  // DISABLED membership, so this never re-adds them.
  if (!all.length && user.signupSource !== "PLATFORM") {
    const created = await runUnscoped(() =>
      Membership.updateOne(
        { userId: user._id, organizationId: LEGACY_ORGANIZATION_ID },
        { $setOnInsert: { status: "ACTIVE", inheritUserGrants: true, allBrands: true, joinedAt: new Date() } },
        { upsert: true },
      ),
    );
    if (created.upsertedCount) all = await membershipsFor(user._id);
  }
  const active = all.filter((m) => m.organization.status === "ACTIVE");
  const find = (id) =>
    id && mongoose.isValidObjectId(String(id))
      ? active.find((m) => String(m.organization._id) === String(id))
      : null;
  if (requested) {
    const match = find(requested) || (await supportAccess(user, requested));
    return match
      ? { ...match, memberships: all }
      : { denied: true, memberships: all, suspended: all.some((m) => String(m.organization._id) === String(requested)) };
  }
  const match =
    find(session?.organizationId) ||
    find(user.lastOrganizationId) ||
    find(LEGACY_ORGANIZATION_ID) ||
    active[0];
  return match ? { ...match, memberships: all } : { memberships: all, suspended: all.length > 0 };
}

// A platform administrator enters an organization only through an active
// support grant issued by that organization, and only read-only.
async function supportAccess(user, organizationId) {
  if (user.platformRole !== "PLATFORM_ADMIN" || !mongoose.isValidObjectId(String(organizationId))) return null;
  return runUnscoped(async () => {
    const now = new Date();
    const grant = await SupportAccessGrant.findOneAndUpdate(
      { granteeUserId: user._id, organizationId, revokedAt: null, expiresAt: { $gt: now } },
      { $set: { lastUsedAt: now } },
    ).lean();
    if (!grant) return null;
    const organization = await Organization.findOne({ _id: organizationId, status: "ACTIVE" }).lean();
    if (!organization) return null;
    // First use within a minute window is audited; every grant use is visible.
    if (!grant.lastUsedAt || now - grant.lastUsedAt > 60000)
      await platformAudit({ userId: user._id, name: user.name }, "SUPPORT_ACCESS_USED", {
        organizationId,
        resourceType: "SupportAccessGrant",
        resourceId: grant._id,
      });
    return {
      organization,
      membership: { _id: grant._id, userId: user._id, organizationId, support: true, allBrands: true, status: "ACTIVE" },
    };
  });
}

// Compatibility adapter. Existing services authorize with `req.user.role`,
// `req.user.permissions`, `req.user.businessAccess` and
// `req.user.operationalRoles`. Inside an organization those values come from
// the membership: legacy members keep their User grants unchanged; other
// members get their organization role, brand access and operational roles.
export async function effectiveUser(user, membership, organization) {
  if (membership.inheritUserGrants && isLegacyOrganization(organization._id)) return user;
  if (membership.support) {
    const brands = await runUnscoped(() => Brand.find({ organizationId: organization._id }).lean());
    const support = User.hydrate({
      ...user.toObject({ depopulate: true }),
      role: "EMPLOYEE",
      permissions: roleTemplate("viewer").permissions,
      businessAccess: brands.map((b) => b.code),
      operationalRoles: [],
    });
    support.organizationBrands = brands.map((b) => b.code);
    support.supportAccess = true;
    return support;
  }
  const [role, brands] = await runUnscoped(() =>
    Promise.all([
      membership.roleId ? Role.findOne({ _id: membership.roleId, organizationId: organization._id }).lean() : null,
      Brand.find({ organizationId: organization._id, active: true }).sort({ sortOrder: 1, name: 1 }).lean(),
    ]),
  );
  const brandCodes = brands.map((b) => b.code);
  const businessAccess = membership.allBrands
    ? brandCodes
    : brandCodes.filter((code) => membership.brandCodes?.includes(code));
  const effective = User.hydrate({
    ...user.toObject({ depopulate: true }),
    role: role?.owner || role?.template === "admin" ? "ADMIN" : "EMPLOYEE",
    permissions: role?.permissions || [],
    businessAccess,
    operationalRoles: [...new Set([...(role?.operationalRoles || []), ...(membership.operationalRoles || [])])],
  });
  // Not persisted: used by shared/permissions.js for brand partnerships.
  effective.organizationBrands = brandCodes;
  effective.organizationRole = role ? { _id: role._id, key: role.key, name: role.name, owner: role.owner } : null;
  return effective;
}

export function organizationSummary(organization) {
  return {
    _id: organization._id,
    name: organization.name,
    slug: organization.slug,
    status: organization.status,
    legacy: Boolean(organization.legacy),
    businessModel: organization.businessModel || null,
    modules: activeModules(organization),
    currency: organization.currency,
    timezone: organization.timezone,
    onboardingCompletedAt: organization.onboardingCompletedAt || null,
  };
}

export const sameId = (a, b) => String(a) === String(b);
export { toObjectId };

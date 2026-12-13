import { assert } from "../../errors.js";
import { runInTenant } from "./context.js";
import { resolveOrganization, effectiveUser } from "./membership.js";
import { isLegacyOrganization } from "./legacy.js";
import { moduleEnabled, modulesForApiPath } from "../../../../shared/modules.js";

// Runs every authenticated API request inside the organization selected by
// the user. The account stays available as req.account; req.user becomes
// the effective member (see effectiveUser), so existing permission checks
// apply organization grants without modification.
export async function organizationContext(req, res, next) {
  const requested = req.get("x-organization-id") || undefined;
  const resolved = await resolveOrganization(req.user, { requested, session: req.session });
  req.account = req.user;
  assert(!resolved.denied, resolved.suspended
    ? "This organization is unavailable."
    : "You are not a member of this organization.", 403, "ORGANIZATION_FORBIDDEN");
  assert(
    resolved.organization,
    resolved.suspended
      ? "Your organization is unavailable. Contact the platform administrator."
      : "Create or join an organization to continue.",
    403,
    "ORGANIZATION_REQUIRED",
  );
  req.organization = resolved.organization;
  req.membership = resolved.membership;
  req.user = await effectiveUser(req.user, resolved.membership, resolved.organization);
  assert(
    !req.user.supportAccess || ["GET", "HEAD", "OPTIONS"].includes(req.method),
    "Support access is read-only.",
    403,
    "SUPPORT_READ_ONLY",
  );
  res.setHeader("X-Organization-Id", String(resolved.organization._id));
  runInTenant(
    {
      organizationId: resolved.organization._id,
      userId: req.account._id,
      membershipId: resolved.membership._id,
    },
    () => next(),
  );
}

// Backend module enforcement: an API owned by optional modules answers only
// when one of them is enabled for the organization. Disabling a module never
// touches its data; background processing of pending work continues.
export function moduleGuard(req, _res, next) {
  const keys = modulesForApiPath(req.baseUrl + req.path);
  if (keys.length && req.organization)
    assert(
      keys.some((key) => moduleEnabled(req.organization, key)),
      "This module is not enabled for your organization.",
      403,
      "MODULE_DISABLED",
    );
  next();
}

// Routes that manage installation-wide resources of the legacy workspace
// (global employee accounts, the registration key, the platform delivery
// scheduler). Other organizations use their organization-scoped equivalents.
export function legacyWorkspaceOnly(req, _res, next) {
  assert(
    req.organization && isLegacyOrganization(req.organization._id),
    "Not available for this organization. Use Team and Settings instead.",
    404,
    "NOT_FOUND",
  );
  next();
}

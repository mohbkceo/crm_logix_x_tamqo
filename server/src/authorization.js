import {
  P,
  can,
  hasBusinessAccess,
  BUSINESSES,
} from "../../shared/permissions.js";
import { assert } from "./errors.js";
import { currentIsLegacy } from "./core/tenancy/context.js";
export { P, can, hasBusinessAccess };
// Brand codes of the user's organization (the legacy business codes for the
// legacy workspace's members, whose grants come from their User record).
export const organizationBrands = (user) => user?.organizationBrands || BUSINESSES;
export const requirePermission =
  (...permissions) =>
  (req, _res, next) => {
    assert(
      permissions.some((p) => can(req.user, p)),
      "Permission denied",
      403,
    );
    next();
  };
export function requireBusinesses(user, businesses) {
  assert(
    businesses.length > 0 &&
      businesses.every(
        (b) => organizationBrands(user).includes(b) && hasBusinessAccess(user, b),
      ),
    "Business access denied",
    403,
  );
}
export function requireAnyBusiness(user, businesses) {
  assert(
    businesses.length > 0 &&
      businesses.some(
        (b) => organizationBrands(user).includes(b) && hasBusinessAccess(user, b),
      ),
    "Business access denied",
    403,
  );
}
export const orderBusinesses = (order) => [
  ...new Set(order.items.map((i) => i.business)),
];
function businessTypes(user) {
  const allowed =
    user.role === "SUPER_ADMIN" ? BUSINESSES : user.businessAccess;
  const types = allowed.filter((b) => BUSINESSES.includes(b)).map((b) => `${b}_ONLY`);
  if (BUSINESSES.every((b) => allowed.includes(b))) types.push("PARTNERSHIP");
  return types;
}
// Brand visibility. The legacy workspace keeps its historical business-type
// classification; other organizations scope by the brands on each order: an
// order is visible when every one of its brands is accessible.
function brandScope(user) {
  if (currentIsLegacy()) return { businessType: { $in: businessTypes(user) } };
  const allowed = user.role === "SUPER_ADMIN" ? organizationBrands(user) : user.businessAccess || [];
  return {
    businessType: { $in: ["SINGLE_BRAND", "MULTI_BRAND"] },
    brandCodes: { $exists: true, $not: { $elemMatch: { $nin: allowed } } },
  };
}
// Operational order visibility (Orders, analytics, customers, workspace,
// Telegram lists). Automated orders on confirmation hold are excluded until
// they are confirmed by phone, so a lead is never counted as a sale.
export function orderScope(user, own = false, includeDeleted = false) {
  return {
    ...brandScope(user),
    confirmationHold: { $ne: true },
    ...(includeDeleted ? {} : { deletedAt: { $exists: false } }),
    ...(own ? { "createdBy.userId": user._id } : {}),
  };
}
// Business isolation only (Orders (auto) uses its own queue filters).
export const BUSINESS_SCOPE = (user) => ({
  ...brandScope(user),
  deletedAt: { $exists: false },
});
export function requireOwnOrAll(
  user,
  resource,
  own = P.orders.updateOwn,
  all = P.orders.updateAll,
  businesses = orderBusinesses(resource),
  message = "Order access denied",
) {
  requireBusinesses(user, businesses);
  assert(
    can(user, all) ||
      (can(user, own) &&
        String(resource.createdBy?.userId) === String(user._id)),
    message,
    403,
  );
}
export function ownOrAllScope(user, own, all, message = "Access denied") {
  assert(can(user, own) || can(user, all), message, 403);
  return can(user, all) ? {} : { "createdBy.userId": user._id };
}
export function saleScope(user, own = false) {
  const allowed =
    user.role === "SUPER_ADMIN" ? organizationBrands(user) : user.businessAccess;
  return {
    business: { $in: allowed },
    ...(own ? { "createdBy.userId": user._id } : {}),
  };
}
export function businessContext(user, value) {
  if (value == null || value === "" || value === "ALL") return null;
  assert(organizationBrands(user).includes(value), "Unknown business");
  requireBusinesses(user, [value]);
  return value;
}

export function orderContext(user, value) {
  const business = businessContext(user, value);
  return business ? { "items.business": business } : {};
}
export function analyticsScope(user, scope = "ALL") {
  assert(
    [
      P.analytics.viewOwn,
      P.analytics.viewBusiness,
      P.analytics.viewGlobal,
    ].some((p) => can(user, p)),
    "Analytics permission required",
    403,
  );
  if (scope === "PARTNERSHIP")
    assert(
      can(user, P.partnership.view) && hasBusinessAccess(user, "PARTNERSHIP"),
      "Partnership access denied",
      403,
    );
  else if (organizationBrands(user).includes(scope)) requireBusinesses(user, [scope]);
  const own =
    !can(user, P.analytics.viewBusiness) && !can(user, P.analytics.viewGlobal);
  const filter = orderScope(user, own);
  if (!can(user, P.partnership.view))
    // Shared (multi-brand) orders are partnership data.
    filter.businessType.$in = filter.businessType.$in.filter(
      (b) => b !== "PARTNERSHIP" && b !== "MULTI_BRAND",
    );
  return filter;
}

import { AsyncLocalStorage } from "node:async_hooks";
import mongoose from "mongoose";
import { LEGACY_ORGANIZATION_ID, isLegacyOrganization } from "./legacy.js";

// The organization context of the current request or job. It is derived on
// the server from an authenticated membership (requests) or from the record
// being processed (workers, webhooks), never from a client parameter alone.
//
// Three states:
//   - organization context  { organizationId, ... }  queries are scoped
//   - unscoped               { unscoped: true }        explicit platform/system
//                                                       access, used sparingly
//   - no context             null                      legacy single-tenant
//                                                       behaviour (startup,
//                                                       migrations, legacy
//                                                       workers)
const storage = new AsyncLocalStorage();

export const currentTenant = () => storage.getStore() || null;

export function activeOrganizationId() {
  const ctx = storage.getStore();
  return ctx && !ctx.unscoped ? ctx.organizationId || null : null;
}

export const toObjectId = (value) =>
  value instanceof mongoose.Types.ObjectId
    ? value
    : new mongoose.Types.ObjectId(String(value));

// Mongoose queries and aggregations are lazy: returned unawaited, they would
// execute later, outside the context. They are executed inside it instead.
const inside = (fn) => () => {
  const result = fn();
  return result && typeof result.exec === "function" && typeof result.then === "function"
    ? result.exec()
    : result;
};

export function runInTenant(ctx, fn) {
  assertOrganizationContext(ctx);
  return storage.run(
    Object.freeze({ ...ctx, organizationId: toObjectId(ctx.organizationId) }),
    inside(fn),
  );
}

// Workers and webhook handlers process one record at a time inside the
// organization that owns it. Records without an owner are legacy records.
export const withOrganization = (organizationId, fn) =>
  runInTenant(
    { organizationId: organizationId ?? LEGACY_ORGANIZATION_ID, system: true },
    fn,
  );

// Explicit cross-organization access: platform administration aggregates,
// membership resolution and background claims. Every call site is a
// deliberate, reviewed exception.
export const runUnscoped = (fn) =>
  storage.run(Object.freeze({ unscoped: true }), inside(fn));

// Query filter selecting an organization's records. Legacy records written
// before the migration have no organizationId and belong to the legacy
// workspace only.
export const organizationFilter = (organizationId) =>
  isLegacyOrganization(organizationId)
    ? { organizationId: { $in: [toObjectId(organizationId), null] } }
    : { organizationId: toObjectId(organizationId) };

// Organization-owned singletons (settings documents with a fixed _id) keep
// their historical key in the legacy workspace and get a distinct key in
// every other organization.
export function scopedKey(base, organizationId = activeOrganizationId()) {
  return !organizationId || isLegacyOrganization(organizationId)
    ? base
    : `${base}:${organizationId}`;
}

export const currentIsLegacy = () => {
  const id = activeOrganizationId();
  return !id || isLegacyOrganization(id);
};

function assertOrganizationContext(ctx) {
  if (!ctx?.organizationId || !mongoose.isValidObjectId(ctx.organizationId))
    throw new Error("A valid organizationId is required for a tenant context.");
}

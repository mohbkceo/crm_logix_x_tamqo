import mongoose from "mongoose";

// The existing Logix × Tamqo installation runs as one shared legacy
// organization. Its identifier is fixed so every installation, migration
// rehearsal and test resolves the same workspace without a lookup.
//
// Records written before the platform migration carry no organizationId.
// They belong to this organization: tenant filters for the legacy workspace
// match `organizationId: null` as well, so the application stays correct
// before, during and after the backfill.
export const LEGACY_ORGANIZATION_ID = new mongoose.Types.ObjectId(
  "6c6567616379000000000001",
);
export const LEGACY_ORGANIZATION_SLUG = "logix-tamqo";

// Business units of the legacy workspace. Their codes are the historical
// business identifiers stored on orders, expenses, sales and integrations.
export const LEGACY_BRANDS = Object.freeze([
  { code: "LOGIX", name: "Logix", color: "#2563eb", legacyCode: "LOGIX" },
  { code: "TAMQO", name: "Tamqo", color: "#059669", legacyCode: "TAMQO" },
]);
export const LEGACY_BRAND_CODES = Object.freeze(LEGACY_BRANDS.map((b) => b.code));

export const isLegacyOrganization = (id) =>
  id != null && String(id) === String(LEGACY_ORGANIZATION_ID);

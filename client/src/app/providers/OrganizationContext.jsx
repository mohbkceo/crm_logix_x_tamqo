import { createContext, useContext } from "react";
import { BUSINESSES } from "../../../../shared/permissions.js";
import { moduleEnabled } from "../../../../shared/modules.js";

// The organization the workspace is showing. Navigation reads it through
// currentOrganization() so every guard agrees with the API's module checks.
let current = null;
export const currentOrganization = () => current;
export const setCurrentOrganization = (organization) => {
  current = organization || null;
};
export const isLegacyWorkspace = () => !current || Boolean(current.legacy);
let platformAdmin = false;
export const setPlatformAdmin = (value) => {
  platformAdmin = Boolean(value);
};
export const isPlatformAdmin = () => platformAdmin;
export const hasModule = (key) => !key || !current || moduleEnabled(current, key);

// Brand codes and labels of the current organization (the legacy business
// units LOGIX and TAMQO in the legacy workspace).
export function organizationBrands() {
  return current?.brands?.length ? current.brands.map((b) => b.code) : BUSINESSES;
}
export function brandLabel(code) {
  if (code === "ALL") return isLegacyWorkspace() ? "All authorized businesses" : "All brands";
  if (code === "PARTNERSHIP") return isLegacyWorkspace() ? "Partnership" : "Shared orders";
  return current?.brands?.find((b) => b.code === code)?.name || code;
}

export const OrganizationContext = createContext(null);
export const useOrganization = () => useContext(OrganizationContext);

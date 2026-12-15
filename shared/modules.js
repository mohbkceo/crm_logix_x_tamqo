// Central module registry shared by the API (enforcement) and the client
// (navigation). A module groups existing functionality; enabling or disabling
// one never creates or deletes data.
//
// `api` lists the API path prefixes the module owns. A request to one of
// them is rejected when the module is disabled for the organization.
// `pages` lists the client paths the module owns.
export const MODULES = Object.freeze([
  // Core modules are always enabled.
  { key: "organization", label: "Organization management", core: true, description: "Brands, locations, members and settings." },
  { key: "identity", label: "Identity & access", core: true, description: "Members, roles, permissions and sessions." },
  { key: "customers", label: "Customers", core: true, description: "Customer records and order history.", pages: ["/commercial/customers"] },
  { key: "catalog", label: "Catalog", core: true, description: "Products, services and subscription plans.", pages: ["/catalog"] },
  { key: "orders", label: "Orders", core: true, description: "Order entry, editing, cancellation and refunds.", pages: ["/commercial/orders"] },
  { key: "finance", label: "Finance", core: true, description: "Payments, expenses, collections and profitability.", pages: ["/finance"] },
  { key: "customerTracking", label: "Customer order tracking", core: true, description: "Public tracking page customers open from a private link.", api: ["/api/customer-tracking"], pages: ["/settings/tracking-pages"] },
  { key: "activity", label: "Activity & audit", core: true, description: "Activity feed and audit history.", pages: ["/workspace/activity"] },

  // Optional modules.
  {
    key: "confirmation",
    label: "Order confirmation",
    description: "Telephone confirmation queue for automatically received orders.",
    api: ["/api/auto-orders"],
    pages: ["/commercial/orders-auto"],
  },
  {
    key: "design",
    label: "Design",
    description: "Design stage of customized products.",
    api: ["/api/tracking"],
    pages: ["/operations/design"],
  },
  {
    key: "production",
    label: "Production",
    description: "Production tracking, readiness and operational issues.",
    api: ["/api/tracking", "/api/issue-media"],
    pages: ["/operations/production", "/operations/issues"],
  },
  {
    key: "delivery",
    label: "Delivery",
    description: "Courier agencies, shipments, synchronization and webhooks.",
    api: ["/api/delivery-agencies", "/api/delivery-sync", "/api/delivery"],
    pages: ["/operations/delivery", "/settings/health"],
  },
  {
    key: "subscriptions",
    label: "Subscriptions",
    description: "Subscription plans, activation and renewals.",
    pages: ["/commercial/subscriptions"],
  },
  {
    key: "directSales",
    label: "Direct sales",
    description: "Counter and direct sales without the order workflow.",
    api: ["/api/sales"],
    pages: ["/commercial/direct-sales"],
  },
  {
    key: "marketing",
    label: "Marketing & tracking",
    description: "Meta Pixel, Conversions API, landing pages, advertisements and campaign insights.",
    api: ["/api/advertisements", "/api/settings/meta", "/api/landing-pages", "/api/ai-config", "/api/meta-assets"],
    pages: ["/marketing", "/settings/ai"],
  },
  {
    key: "partnerships",
    label: "Partnerships",
    description: "Revenue shared between brands of the organization.",
    pages: ["/intelligence/partnership"],
  },
  {
    key: "automations",
    label: "Automations",
    description: "Trigger → condition → action rules on business events.",
    api: ["/api/org/automations"],
    pages: ["/settings/automations"],
  },
]);

export const MODULE_KEYS = Object.freeze(MODULES.map((m) => m.key));
export const CORE_MODULES = Object.freeze(MODULES.filter((m) => m.core).map((m) => m.key));
export const OPTIONAL_MODULES = Object.freeze(MODULES.filter((m) => !m.core).map((m) => m.key));
export const moduleByKey = Object.freeze(Object.fromEntries(MODULES.map((m) => [m.key, m])));

// Modules active for an organization: core modules plus the enabled
// optional ones. A missing list (legacy records) means every module.
export function activeModules(organization) {
  if (!organization || !Array.isArray(organization.modules)) return [...MODULE_KEYS];
  return [...new Set([...CORE_MODULES, ...organization.modules.filter((m) => MODULE_KEYS.includes(m))])];
}

export const moduleEnabled = (organization, key) =>
  !key || activeModules(organization).includes(key);

// The optional modules owning an API path. A request is allowed when any
// of them is enabled (Design and Production share the tracking API).
export function modulesForApiPath(path) {
  let length = 0,
    keys = [];
  for (const m of MODULES)
    for (const prefix of m.api || [])
      if (path === prefix || path.startsWith(prefix + "/")) {
        if (prefix.length > length) (length = prefix.length), (keys = [m.key]);
        else if (prefix.length === length && !keys.includes(m.key)) keys.push(m.key);
      }
  return keys;
}

// The module owning a client page, if any.
export function moduleForPage(path) {
  let best = null;
  for (const m of MODULES)
    for (const prefix of m.pages || [])
      if ((path === prefix || path.startsWith(prefix + "/")) && (!best || prefix.length > best.prefix.length))
        best = { key: m.key, prefix };
  return best?.key || null;
}

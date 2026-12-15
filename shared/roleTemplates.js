import { P, PERMISSIONS } from "./permissions.js";

// Default role templates offered to every organization. Organizations may
// edit the resulting roles or create custom ones; templates are never
// restrictions on what an organization can configure.
//
// Resource scopes are expressed with the existing permission pairs:
//   own resources            *.viewOwn / *.updateOwn / *.deleteOwn
//   assigned resources       tracking.view (assignment-based queues)
//   brand resources          membership brand access
//   organization-wide        *.viewAll / *.updateAll / analytics.viewGlobal
const all = (group) => Object.values(P[group]);
const pick = (...groups) => groups.flat();

const ORG_ADMIN = PERMISSIONS.filter(
  // Platform-only and legacy installation-wide controls are never granted
  // through an organization role.
  (p) => !p.startsWith("registrationKey."),
);

export const ROLE_TEMPLATES = Object.freeze([
  {
    key: "owner",
    name: "Organization Owner",
    description: "Full control of the organization, including members and billing.",
    owner: true,
    permissions: ORG_ADMIN,
  },
  {
    key: "admin",
    name: "Administrator",
    description: "Manages settings, members, catalog and every operational area.",
    permissions: ORG_ADMIN,
  },
  {
    key: "operations_manager",
    name: "Operations Manager",
    description: "Runs orders, confirmation, production and delivery.",
    operationalRoles: ["PRODUCTION_MANAGER"],
    permissions: pick(
      all("orders"),
      all("autoOrders"),
      all("tracking"),
      all("tracking.issue"),
      P["tracking.contacts"].view,
      all("customers"),
      P.catalog.view,
      P.workflows.view,
      P.deliveryAgencies.view,
      P.deliverySync.view,
      P.deliverySync.run,
      P.analytics.viewBusiness,
      P.sessions.viewOwn,
      P.sessions.revokeOwn,
    ),
  },
  {
    key: "sales_agent",
    name: "Sales Agent",
    description: "Creates and follows up on own orders and direct sales.",
    permissions: pick(
      P.orders.viewOwn,
      P.orders.create,
      P.orders.updateOwn,
      P.orders.refreshTracking,
      P.sales.viewOwn,
      P.sales.create,
      P.sales.updateOwn,
      P.customers.view,
      P.catalog.view,
      P.analytics.viewOwn,
      P.sessions.viewOwn,
      P.sessions.revokeOwn,
    ),
  },
  {
    key: "confirmation_agent",
    name: "Confirmation Agent",
    description: "Calls customers to confirm automatically received orders.",
    operationalRoles: ["SALES_CONFIRMATION"],
    permissions: pick(
      P.autoOrders.view,
      P.autoOrders.outcome,
      P.autoOrders.confirm,
      P.orders.viewOwn,
      P.customers.view,
      P.catalog.view,
      P.sessions.viewOwn,
      P.sessions.revokeOwn,
    ),
  },
  {
    key: "production_agent",
    name: "Production Agent",
    description: "Works the design and production queues assigned to them.",
    operationalRoles: ["PRODUCTION"],
    permissions: pick(
      P.tracking.view,
      P.tracking.markReady,
      P.tracking.moveToProduction,
      P["tracking.issue"].create,
      P["tracking.issue"].view,
      P.sessions.viewOwn,
      P.sessions.revokeOwn,
    ),
  },
  {
    key: "finance_manager",
    name: "Finance Manager",
    description: "Payments, expenses, collections and financial reports.",
    permissions: pick(
      P.orders.viewAll,
      P.orders.refundAll,
      all("expenses"),
      P.finance.viewBalance,
      P.analytics.viewGlobal,
      P.analytics.export,
      P.partnership.view,
      P.sales.viewAll,
      P.imports.view,
      P.sessions.viewOwn,
      P.sessions.revokeOwn,
    ),
  },
  {
    key: "marketing_manager",
    name: "Marketing Manager",
    description: "Sales channels, landing pages, tracking and campaign results.",
    permissions: pick(
      all("meta"),
      all("landingPages"),
      all("advertisements"),
      P.trackingPages.manage,
      P.autoOrders.view,
      P.analytics.viewBusiness,
      P.integrations.view,
      P.catalog.view,
      P.sessions.viewOwn,
      P.sessions.revokeOwn,
    ),
  },
  {
    key: "viewer",
    name: "Viewer",
    description: "Read-only access to orders, customers and reports.",
    permissions: pick(
      P.orders.viewAll,
      P.customers.view,
      P.catalog.view,
      P.analytics.viewBusiness,
      P.sessions.viewOwn,
      P.sessions.revokeOwn,
    ),
  },
]);

export const roleTemplate = (key) => ROLE_TEMPLATES.find((r) => r.key === key);

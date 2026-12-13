import {
  Activity,
  BadgeDollarSign,
  BarChart3,
  Boxes,
  BriefcaseBusiness,
  ChartNoAxesCombined,
  CircleAlert,
  ClipboardList,
  PhoneCall,
  Database,
  Gauge,
  Handshake,
  LayoutDashboard,
  ListChecks,
  Package,
  PenTool,
  Plug,
  Receipt,
  Settings,
  Shield,
  ShoppingBag,
  Truck,
  UserRoundCog,
  Users,
  Wallet,
  Workflow,
} from "lucide-react";
import { Building2, CreditCard, KanbanSquare, Layers, PackageSearch, Repeat, ServerCog, ToggleLeft } from "lucide-react";
import { P, can, hasBusinessAccess } from "../../access";
import { hasModule, isLegacyWorkspace, isPlatformAdmin } from "../providers/OrganizationContext";

export const orderRead = [P.orders.viewOwn, P.orders.viewAll];
export const analyticsRead = [
  P.analytics.viewOwn,
  P.analytics.viewBusiness,
  P.analytics.viewGlobal,
];
export const trackingSettings = [
  P["tracking.settings"].manage,
  P["tracking.issueTypes"].manage,
];
const admins = ["ADMIN", "SUPER_ADMIN"];
const entry = (path, label, icon, permissions = [], extra = {}) => ({
  path,
  label,
  icon,
  permissions,
  ...extra,
});
export const sections = [
  [
    "Workspace",
    [
      entry("/workspace", "Overview", LayoutDashboard),
      entry("/workspace/my-work", "My Work", ListChecks, [], { work: true }),
      entry("/workspace/activity", "Activity", Activity, [], { work: true }),
    ],
  ],
  [
    "Commercial",
    [
      entry("/commercial/orders", "Orders", ShoppingBag, orderRead),
      entry("/commercial/orders-auto", "Confirmation", PhoneCall, [P.autoOrders.view], { module: "confirmation" }),
      entry("/commercial/direct-sales", "Direct Sales", BadgeDollarSign, [
        P.sales.viewOwn,
        P.sales.viewAll,
      ], { module: "directSales" }),
      entry("/commercial/customers", "Customers", Users, [P.customers.view]),
      entry(
        "/commercial/subscriptions",
        "Subscriptions",
        ClipboardList,
        orderRead,
        { business: "TAMQO", module: "subscriptions", legacyOnly: true },
      ),
    ],
  ],
  [
    "Operations",
    [
      entry("/operations/workflows", "Workflows", KanbanSquare, orderRead, { modern: true }),
      entry("/operations/design", "Design", PenTool, [P.tracking.view], {
        business: "LOGIX", module: "design", legacyOnly: true,
      }),
      entry("/operations/production", "Production", Boxes, [P.tracking.view], {
        business: "LOGIX", module: "production", legacyOnly: true,
      }),
      entry("/operations/delivery", "Delivery", Truck, [P.tracking.view], {
        business: "LOGIX", module: "delivery", legacyOnly: true,
      }),
      entry("/operations/issues", "Issues", CircleAlert, [P.tracking.view], {
        business: "LOGIX", module: "production", legacyOnly: true,
        and: [P["tracking.issue"].view],
      }),
    ],
  ],
  [
    "Finance",
    [
      entry("/finance", "Overview", Wallet, analyticsRead, {
        and: [P.finance.viewBalance],
      }),
      entry(
        "/finance/payments",
        "Payments & Collections",
        BadgeDollarSign,
        orderRead,
        { and: [P.finance.viewBalance] },
      ),
      entry("/finance/expenses", "Expenses", Receipt, [P.expenses.view]),
      entry("/finance/profitability", "Profitability", CreditCard, [
        P.finance.viewBalance,
        P.analytics.viewBusiness,
        P.analytics.viewGlobal,
      ]),
    ],
  ],
  [
    "Catalog",
    [
      entry(
        "/catalog/products",
        "Products",
        Package,
        [P.logixProducts.view, P.logixProducts.manage],
        { business: "LOGIX", legacyOnly: true },
      ),
      entry(
        "/catalog/plans",
        "Subscription Plans",
        ClipboardList,
        [P.tamqoPlans.view, P.tamqoPlans.manage],
        { business: "TAMQO", legacyOnly: true },
      ),
      entry("/catalog/items", "Products & Services", PackageSearch, [
        P.catalog.view,
        P.catalog.manage,
      ]),
    ],
  ],
  [
    "Intelligence",
    [
      entry(
        "/intelligence/business",
        "Business Analytics",
        ChartNoAxesCombined,
        analyticsRead,
      ),
      entry("/intelligence/sales", "Sales Analytics", BarChart3, analyticsRead),
      entry(
        "/intelligence/operations",
        "Operations Analytics",
        Gauge,
        analyticsRead,
      ),
      entry(
        "/intelligence/employees",
        "Employee Performance",
        Users,
        analyticsRead,
      ),
      entry(
        "/intelligence/partnership",
        "Partnership",
        Handshake,
        analyticsRead,
        { and: [P.partnership.view], business: "PARTNERSHIP", module: "partnerships" },
      ),
    ],
  ],
  [
    "Team",
    [
      entry("/team/members", "Members", Users, [P.members.view, P.members.manage]),
      entry(
        "/organization/employees",
        "Employees",
        BriefcaseBusiness,
        [P.users.view],
        { roles: admins, legacyOnly: true },
      ),
      entry(
        "/organization/permissions",
        "Legacy Permissions",
        UserRoundCog,
        [P.users.view],
        { roles: admins, and: [P.users.permissions], legacyOnly: true },
      ),
      entry("/team/roles", "Roles & Permissions", Shield, [P.roles.manage]),
      entry("/team/departments", "Departments", Layers, [P.members.view, P.members.manage]),
    ],
  ],
  [
    "Settings",
    [
      entry("/settings/general", "General", Settings, [
        P.sources.view,
        P.sources.manage,
        P.wilayas.view,
        P.wilayas.manage,
        P.settings.manage,
      ]),
      entry("/settings/organization", "Organization & Brands", Building2, [
        P.organization.view,
        P.organization.manage,
      ]),
      entry("/settings/modules", "Modules", ToggleLeft, [P.organization.manage]),
      entry("/settings/workflows", "Production Workflow", Workflow, trackingSettings, {
        roles: admins, legacyOnly: true,
      }),
      entry("/settings/workflow-definitions", "Workflows", Workflow, [
        P.workflows.view,
        P.workflows.manage,
      ]),
      entry("/settings/automations", "Automations", Repeat, [
        P.automations.view,
        P.automations.manage,
      ], { module: "automations" }),
      entry("/settings/integrations", "Integrations", Plug, [
        P.meta.manage,
        P.meta.view,
        P.meta.rules,
        P.meta.events,
        P.landingPages.manage,
        P.settings.view,
        P.deliveryAgencies.view,
      ]),
      entry("/settings/data", "Data Management", Database, [], { data: true }),
      entry(
        "/settings/security",
        "Security",
        Shield,
        [P.audit.view, P.sessions.viewOwn],
        { alternateRole: "SUPER_ADMIN" },
      ),
      entry("/settings/health", "System Health", Activity, [
        P.deliverySync.view,
      ], { module: "delivery", legacyOnly: true }),
    ],
  ],
  [
    "Platform",
    [entry("/platform", "Platform administration", ServerCog, [], { platform: true })],
  ],
];

export const allPages = Object.fromEntries(
  sections.flatMap(([group, pages]) =>
    pages.map((page) => [page.path, { ...page, group }]),
  ),
);

export function mayOpen(user, page, context = "ALL") {
  const legacy = isLegacyWorkspace();
  if (page.platform) return isPlatformAdmin();
  return (
    hasModule(page.module) &&
    (!page.legacyOnly || legacy) &&
    (!page.modern || !legacy) &&
    (!page.roles || page.roles.includes(user.role)) &&
    (!page.work ||
      orderRead.some((permission) => can(user, permission)) ||
      (context !== "TAMQO" &&
        hasBusinessAccess(user, "LOGIX") &&
        can(user, P.tracking.view))) &&
    (!page.data ||
      can(user, P.imports.view) ||
      (can(user, P.analytics.export) &&
        analyticsRead.some((permission) => can(user, permission)))) &&
    (!page.permissions.length ||
      page.alternateRole === user.role ||
      page.permissions.some((permission) => can(user, permission))) &&
    (!page.and || page.and.every((permission) => can(user, permission))) &&
    // Legacy business gates apply to the legacy workspace; other
    // organizations are governed by their enabled modules.
    (!page.business ||
      !legacy ||
      (hasBusinessAccess(user, page.business) &&
        (["ALL", page.business].includes(context) ||
          page.business === "PARTNERSHIP")))
  );
}

export function activePage(pathname) {
  return Object.values(allPages)
    .sort((a, b) => b.path.length - a.path.length)
    .find(
      (page) => pathname === page.path || pathname.startsWith(page.path + "/"),
    );
}

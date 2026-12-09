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
import { P, can, hasBusinessAccess } from "../../access";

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
      entry("/commercial/orders-auto", "Orders (auto)", PhoneCall, [P.autoOrders.view]),
      entry("/commercial/direct-sales", "Direct Sales", BadgeDollarSign, [
        P.sales.viewOwn,
        P.sales.viewAll,
      ]),
      entry("/commercial/customers", "Customers", Users, [P.customers.view]),
      entry(
        "/commercial/subscriptions",
        "Subscriptions",
        ClipboardList,
        orderRead,
        { business: "TAMQO" },
      ),
    ],
  ],
  [
    "Operations",
    [
      entry("/operations/design", "Design", PenTool, [P.tracking.view], {
        business: "LOGIX",
      }),
      entry("/operations/production", "Production", Boxes, [P.tracking.view], {
        business: "LOGIX",
      }),
      entry("/operations/delivery", "Delivery", Truck, [P.tracking.view], {
        business: "LOGIX",
      }),
      entry("/operations/issues", "Issues", CircleAlert, [P.tracking.view], {
        business: "LOGIX",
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
        { business: "LOGIX" },
      ),
      entry(
        "/catalog/plans",
        "Subscription Plans",
        ClipboardList,
        [P.tamqoPlans.view, P.tamqoPlans.manage],
        { business: "TAMQO" },
      ),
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
        { and: [P.partnership.view], business: "PARTNERSHIP" },
      ),
    ],
  ],
  [
    "Organization",
    [
      entry(
        "/organization/employees",
        "Employees",
        BriefcaseBusiness,
        [P.users.view],
        { roles: admins },
      ),
      entry(
        "/organization/permissions",
        "Roles & Permissions",
        UserRoundCog,
        [P.users.view],
        { roles: admins, and: [P.users.permissions] },
      ),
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
      entry("/settings/workflows", "Workflows", Workflow, trackingSettings, {
        roles: admins,
      }),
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
      ]),
    ],
  ],
];

export const allPages = Object.fromEntries(
  sections.flatMap(([group, pages]) =>
    pages.map((page) => [page.path, { ...page, group }]),
  ),
);

export function mayOpen(user, page, context = "ALL") {
  return (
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
    (!page.business ||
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

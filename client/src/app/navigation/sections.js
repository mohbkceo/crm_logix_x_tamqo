import {
  Activity,
  BadgeDollarSign,
  BarChart3,
  Boxes,
  BriefcaseBusiness,
  Building2,
  ChartNoAxesCombined,
  CircleAlert,
  ClipboardList,
  CreditCard,
  Database,
  Gauge,
  Handshake,
  House,
  Images,
  KanbanSquare,
  Layers,
  LayoutTemplate,
  ChartLine,
  MapPinned,
  Megaphone,
  Sparkles,
  ListChecks,
  Package,
  PackageSearch,
  PenTool,
  PhoneCall,
  Plug,
  Receipt,
  Repeat,
  ServerCog,
  Settings,
  Shield,
  ShieldCheck,
  ShoppingBag,
  ToggleLeft,
  Truck,
  UserRoundCog,
  Users,
  UsersRound,
  Wallet,
  Workflow,
} from "lucide-react";
import { P, can, hasBusinessAccess } from "../../access";
import { hasModule, isLegacyWorkspace, isPlatformAdmin } from "../providers/OrganizationContext";

export const orderRead = [P.orders.viewOwn, P.orders.viewAll];
export const analyticsRead = [
  P.analytics.viewOwn,
  P.analytics.viewBusiness,
  P.analytics.viewGlobal,
];
export const landingRead = [
  P.landingPages.view,
  P.landingPages.manage,
  P.landingPages.publish,
  P.meta.manage,
];
export const advertisementRead = Object.values(P.advertisements);
export const trackingSettings = [
  P["tracking.settings"].manage,
  P["tracking.issueTypes"].manage,
];
const admins = ["ADMIN", "SUPER_ADMIN"];
// One destination of the workspace. `index` marks the page a section's own
// navigation item opens; the other pages of the section are listed beneath
// it while the section is active. Paths never change: they are deep links.
const entry = (path, label, icon, permissions = [], extra = {}) => ({
  path,
  label,
  icon,
  permissions,
  ...extra,
});

// Information architecture. Each section: [name, pages, { icon, placement }].
// Settings pages render inside the settings area rather than the sidebar.
export const sections = [
  [
    "Home",
    [
      entry("/workspace", "Home", House, [], { index: true, keywords: "overview dashboard" }),
      entry("/workspace/my-work", "My work", ListChecks, [], { work: true, keywords: "queue assigned tasks" }),
      entry("/workspace/activity", "Activity", Activity, [], { work: true, keywords: "history changes feed" }),
    ],
    { icon: House },
  ],
  [
    "Orders",
    [
      entry("/commercial/orders", "Orders", ShoppingBag, orderRead, { index: true, keywords: "sales list" }),
      entry("/commercial/orders-auto", "Confirmation", PhoneCall, [P.autoOrders.view], {
        module: "confirmation",
        keywords: "auto orders landing calls confirm",
      }),
      entry("/commercial/direct-sales", "Direct sales", BadgeDollarSign, [
        P.sales.viewOwn,
        P.sales.viewAll,
      ], { module: "directSales", keywords: "pos counter" }),
      entry(
        "/commercial/subscriptions",
        "Subscriptions",
        ClipboardList,
        orderRead,
        { business: "TAMQO", module: "subscriptions", legacyOnly: true, keywords: "activation plans renewals" },
      ),
    ],
    { icon: ShoppingBag },
  ],
  [
    "Operations",
    [
      entry("/operations/workflows", "Workflow board", KanbanSquare, orderRead, { modern: true, keywords: "stages kanban fulfillment" }),
      entry("/operations/design", "Design", PenTool, [P.tracking.view], {
        business: "LOGIX", module: "design", legacyOnly: true, keywords: "tracking preparing",
      }),
      entry("/operations/production", "Production", Boxes, [P.tracking.view], {
        business: "LOGIX", module: "production", legacyOnly: true, keywords: "tracking manufacturing",
      }),
      entry("/operations/delivery", "Delivery", Truck, [P.tracking.view], {
        business: "LOGIX", module: "delivery", legacyOnly: true, keywords: "shipping courier abex",
      }),
      entry("/operations/issues", "Issues", CircleAlert, [P.tracking.view], {
        business: "LOGIX", module: "production", legacyOnly: true,
        and: [P["tracking.issue"].view], keywords: "problems reports",
      }),
    ],
    { icon: Boxes, aliases: ["/tracking", "/operations/order"] },
  ],
  [
    "Marketing",
    [
      entry("/marketing/landing-pages", "Landing pages", LayoutTemplate, landingRead, {
        index: true, module: "marketing", keywords: "landing page lp ai generate sections publish",
      }),
      entry("/marketing/performance", "Page performance", ChartLine, landingRead, {
        module: "marketing", keywords: "landing conversion roas spend ad set",
      }),
      entry("/marketing/advertisements", "Advertisements", Images, advertisementRead, {
        module: "marketing", keywords: "promotion banner ad image tracking page sponsor",
      }),
      entry("/marketing/ad-accounts", "Ad accounts", Megaphone, [P.meta.manage], {
        module: "marketing", keywords: "meta facebook ad account dataset pixel agency share",
      }),
    ],
    { icon: Megaphone },
  ],
  [
    "Customers",
    [entry("/commercial/customers", "Customers", Users, [P.customers.view], { index: true, keywords: "clients contacts" })],
    { icon: Users },
  ],
  [
    "Products",
    [
      entry("/catalog/items", "Products & services", PackageSearch, [
        P.catalog.view,
        P.catalog.manage,
      ], { keywords: "catalog items services" }),
      entry(
        "/catalog/products",
        "Physical products",
        Package,
        [P.logixProducts.view, P.logixProducts.manage],
        { business: "LOGIX", legacyOnly: true, keywords: "logix plaques catalog" },
      ),
      entry(
        "/catalog/plans",
        "Subscription plans",
        ClipboardList,
        [P.tamqoPlans.view, P.tamqoPlans.manage],
        { business: "TAMQO", legacyOnly: true, keywords: "tamqo catalog" },
      ),
    ],
    { icon: Package },
  ],
  [
    "Finance",
    [
      entry("/finance", "Finance", Wallet, analyticsRead, {
        and: [P.finance.viewBalance], index: true, keywords: "overview revenue balance",
      }),
      entry(
        "/finance/payments",
        "Payments & collections",
        BadgeDollarSign,
        orderRead,
        { and: [P.finance.viewBalance], keywords: "outstanding cod collected prepaid" },
      ),
      entry("/finance/expenses", "Expenses", Receipt, [P.expenses.view], { keywords: "costs spending" }),
      entry("/finance/profitability", "Profitability", CreditCard, [
        P.finance.viewBalance,
        P.analytics.viewBusiness,
        P.analytics.viewGlobal,
      ], { keywords: "margin contribution" }),
    ],
    { icon: Wallet },
  ],
  [
    "Analytics",
    [
      entry(
        "/intelligence/business",
        "Business",
        ChartNoAxesCombined,
        analyticsRead,
        { index: true, keywords: "reports intelligence kpi" },
      ),
      entry("/intelligence/sales", "Sales", BarChart3, analyticsRead, { keywords: "reports" }),
      entry(
        "/intelligence/operations",
        "Operations",
        Gauge,
        analyticsRead,
        { keywords: "reports delivery rate" },
      ),
      entry(
        "/intelligence/employees",
        "Employee performance",
        Users,
        analyticsRead,
        { keywords: "team reports" },
      ),
      entry(
        "/intelligence/partnership",
        "Partnership",
        Handshake,
        analyticsRead,
        { and: [P.partnership.view], business: "PARTNERSHIP", module: "partnerships", keywords: "shared orders" },
      ),
    ],
    { icon: BarChart3 },
  ],
  [
    "Team",
    [
      entry("/team/members", "Members", UsersRound, [P.members.view, P.members.manage], { index: true, keywords: "people invite staff" }),
      entry(
        "/organization/employees",
        "Employees",
        BriefcaseBusiness,
        [P.users.view],
        { roles: admins, legacyOnly: true, keywords: "users accounts staff" },
      ),
      entry(
        "/organization/permissions",
        "Legacy permissions",
        UserRoundCog,
        [P.users.view],
        { roles: admins, and: [P.users.permissions], legacyOnly: true, keywords: "access" },
      ),
      entry("/team/roles", "Roles & permissions", Shield, [P.roles.manage], { keywords: "access" }),
      entry("/team/departments", "Departments", Layers, [P.members.view, P.members.manage], { keywords: "teams" }),
    ],
    { icon: UsersRound },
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
      ], {
        description: "Order sources, shipping regions and default business settings.",
        keywords: "sources wilayas shipping prices",
      }),
      entry("/settings/organization", "Organization & brands", Building2, [
        P.organization.view,
        P.organization.manage,
      ], {
        description: "Company profile, currency, brands and locations.",
        keywords: "company brand locations",
      }),
      entry("/settings/tracking-pages", "Customer tracking page", MapPinned, [P.trackingPages.manage], {
        description: "Look, messages, support contacts and advertisements of the page customers follow their order on.",
        keywords: "public order tracking link customer journey logo color language",
      }),
      entry("/settings/modules", "Modules", ToggleLeft, [P.organization.manage], {
        description: "Turn platform capabilities on or off for this organization.",
        keywords: "features enable disable",
      }),
      entry("/settings/workflows", "Production workflow", Workflow, trackingSettings, {
        roles: admins, legacyOnly: true,
        description: "Tracking stages, issue types and readiness rules for production.",
        keywords: "tracking issue types",
      }),
      entry("/settings/workflow-definitions", "Workflows", Workflow, [
        P.workflows.view,
        P.workflows.manage,
      ], {
        description: "Stages, approvals and requirements orders move through.",
        keywords: "stages pipeline",
      }),
      entry("/settings/automations", "Automations", Repeat, [
        P.automations.view,
        P.automations.manage,
      ], {
        module: "automations",
        description: "Rules that react to order events with predefined actions.",
        keywords: "rules triggers webhooks",
      }),
      entry("/settings/ai", "AI Configuration", Sparkles, [P.ai.manage, P.landingPages.view, P.landingPages.manage], {
        module: "marketing",
        description: "OpenAI keys, image models, quality and spending limits for each brand.",
        keywords: "openai gpt image api key ai generation",
      }),
      entry("/settings/integrations", "Integrations", Plug, [
        P.meta.manage,
        P.meta.view,
        P.meta.rules,
        P.meta.events,
        P.landingPages.manage,
        P.settings.view,
        P.deliveryAgencies.view,
      ], {
        description: "Delivery providers, Telegram, media storage, Meta tracking and landing pages.",
        keywords: "abex telegram meta pixel cloudinary shopify delivery agencies webhooks",
      }),
      entry("/settings/data", "Data management", Database, [], {
        data: true,
        description: "Import external orders and export reports.",
        keywords: "import export excel",
      }),
      entry(
        "/settings/security",
        "Security",
        ShieldCheck,
        [P.audit.view, P.sessions.viewOwn],
        {
          alternateRole: "SUPER_ADMIN",
          description: "Sessions, registration keys and the audit log.",
          keywords: "audit sessions registration",
        },
      ),
      entry("/settings/health", "System health", Activity, [
        P.deliverySync.view,
      ], {
        module: "delivery", legacyOnly: true,
        description: "Delivery synchronization runs and courier webhook events.",
        keywords: "sync logs webhooks",
      }),
    ],
    { icon: Settings, placement: "settings" },
  ],
  [
    "Platform",
    [entry("/platform", "Platform administration", ServerCog, [], { platform: true, index: true })],
    { icon: ServerCog, placement: "footer" },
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

// Sections as the sidebar shows them for this user and business context:
// only permitted pages, the section item opening its index page (or the
// first permitted page), and the remaining pages as sub-items.
export function visibleSections(user, context) {
  return sections
    .map(([name, pages, meta]) => {
      const permitted = pages.filter((page) => mayOpen(user, page, context));
      if (!permitted.length) return null;
      const main = permitted.find((page) => page.index) || null;
      return {
        name,
        icon: meta.icon,
        placement: meta.placement || "main",
        pages: permitted,
        to: (main || permitted[0]).path,
        main,
        aliases: meta.aliases || [],
        children: permitted.length > 1 ? permitted.filter((page) => page !== main) : [],
      };
    })
    .filter(Boolean);
}

// Settings pages available to this user, in display order.
export function settingsPages(user, context) {
  return sections
    .find(([name]) => name === "Settings")[1]
    .filter((page) => mayOpen(user, page, context));
}

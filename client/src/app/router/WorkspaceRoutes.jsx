import { lazy } from "react";
import {
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { P, can, hasBusinessAccess } from "../../access";
import { isLegacyWorkspace, organizationBrands } from "../providers/OrganizationContext";
import { Empty, PageHeader } from "../../components";
import { Lock } from "lucide-react";
import {
  allPages,
  analyticsRead,
  mayOpen,
  orderRead,
  settingsPages,
} from "../navigation/sections";
import { SettingsHome } from "../layouts/SettingsLayout";

const screen = (load, name) =>
  lazy(() => load().then((module) => ({ default: module[name] })));
const orders = () => import("../../pages/Orders");
const admin = () => import("../../pages/Administration");
const tracking = () => import("../../pages/Tracking");
const workspace = () => import("../../modules/workspace/Workspace");
const settings = () => import("../../modules/settings/SettingsSections");
const Overview = screen(workspace, "Overview");
const MyWork = screen(workspace, "MyWork");
const ActivityFeed = screen(workspace, "ActivityFeed");
const Payments = screen(workspace, "Payments");
const Orders = screen(orders, "Orders");
const AutoOrders = screen(() => import("../../pages/AutoOrders"), "AutoOrders");
const OrderDetails = screen(orders, "OrderDetails");
const OrderForm = screen(() => import("../../pages/OrderForm"), "OrderForm");
const Tracking = screen(tracking, "Tracking");
const TrackingOrder = screen(tracking, "TrackingOrder");
const Issues = screen(
  () => import("../../modules/operations/Issues"),
  "Issues",
);
const Expenses = screen(() => import("../../pages/Expenses"), "Expenses");
const Sales = screen(() => import("../../pages/Sales"), "Sales");
const Reports = screen(() => import("../../pages/Reports"), "Reports");
const Customers = screen(() => import("../../pages/Customers"), "Customers");
const Settings = screen(() => import("../../pages/Settings"), "Settings");
const Workflows = screen(
  () => import("../../pages/TrackingSettings"),
  "TrackingSettings",
);
const DataManagement = screen(settings, "DataManagement");
const SystemHealth = screen(
  () => import("../../pages/DeliverySyncLogs"),
  "DeliverySyncLogs",
);
const Profile = screen(
  () => import("../../pages/TrackingSettings"),
  "MyProfile",
);
const TeamAnalytics = screen(admin, "TeamAnalytics");
const Employees = screen(admin, "UserManagement");
const Sessions = screen(admin, "SessionList");
const Integrations = screen(settings, "Integrations");
const orgSettings = () => import("../../modules/organization/OrganizationSettings");
const team = () => import("../../modules/organization/Team");
const workflows = () => import("../../modules/organization/Workflows");
const catalogPages = () => import("../../modules/organization/Catalog");
const OrganizationSettings = screen(orgSettings, "OrganizationSettings");
const Modules = screen(orgSettings, "Modules");
const Members = screen(team, "Members");
const Roles = screen(team, "Roles");
const Departments = screen(team, "Departments");
const WorkflowDefinitions = screen(workflows, "WorkflowDefinitions");
const WorkflowBoard = screen(workflows, "WorkflowBoard");
const Automations = screen(() => import("../../modules/organization/Automations"), "Automations");
const CatalogItems = screen(catalogPages, "CatalogItems");
const Profitability = screen(catalogPages, "Profitability");
const GenericOrderForm = screen(() => import("../../modules/organization/GenericOrderForm"), "GenericOrderForm");
const PlatformAdmin = screen(() => import("../../modules/platform/PlatformAdmin"), "PlatformAdmin");
const Security = screen(settings, "Security");
const landing = () => import("../../modules/landing/LandingPages");
const LandingPages = screen(landing, "LandingPages");
const LandingPerformance = screen(landing, "LandingPerformance");
const LandingEditor = screen(() => import("../../modules/landing/LandingEditor"), "LandingEditor");
const ConnectExternalPage = screen(() => import("../../modules/landing/external/Wizard"), "ConnectExternalPage");
const AiConfiguration = screen(() => import("../../modules/landing/AiConfiguration"), "AiConfiguration");
const MetaAssets = screen(() => import("../../modules/landing/MetaAssets"), "MetaAssets");

const advertisements = () => import("../../modules/advertisements/Advertisements");
const Advertisements = screen(advertisements, "Advertisements");
const AdvertisementEditor = screen(advertisements, "AdvertisementEditor");
const TrackingPages = screen(() => import("../../modules/customerTracking/TrackingPages"), "TrackingPages");

function Unavailable() {
  return (
    <div className="panel">
      <Empty
        heading="h1"
        icon={Lock}
        title="Access has not been assigned"
        text="Check your selected business and assigned permissions, or ask an administrator for access."
        action={
          <Link className="button" to="/workspace">
            Back to overview
          </Link>
        }
      />
    </div>
  );
}

function Legacy({ to, context, tab }) {
  const location = useLocation();
  const params = useParams();
  const search = new URLSearchParams(location.search);
  if (context) search.set("context", context);
  if (tab) search.set("tab", tab);
  return (
    <Navigate
      replace
      to={{
        pathname: to.replace(":id", params.id || ""),
        search: search.toString(),
        hash: location.hash,
      }}
      state={location.state}
    />
  );
}

function Operations({ department, business }) {
  const [search] = useSearchParams();
  const allowed = [
    "READY_TO_SHIP",
    "SHIPPED",
    "OUT_FOR_DELIVERY",
    "DELIVERED",
    "FAILED_DELIVERY",
    "RETURNING",
    "RETURNED",
  ];
  const initial =
    department === "delivery" && allowed.includes(search.get("courierStatus"))
      ? search.get("courierStatus")
      : "";
  return (
    <Tracking
      key={initial}
      context={business}
      department={department}
      initialCourierStatus={initial}
    />
  );
}

export function WorkspaceRoutes({ user, business, compact, onDensityChange }) {
  const location = useLocation();
  const scope = business.toLowerCase();
  const page = (route, element) =>
    mayOpen(user, allPages[route], business) ? element : <Unavailable />;
  const permitted = (permissions) =>
    permissions.some((permission) => can(user, permission));
  const guard = (condition, element) => (condition ? element : <Unavailable />);
  const legacyReport = (context) =>
    guard(
      permitted(analyticsRead) && hasBusinessAccess(user, context),
      <Legacy to="/intelligence/business" context={context} />,
    );
  const legacyExpenses = (context) =>
    guard(
      can(user, P.expenses.view) && hasBusinessAccess(user, context),
      <Legacy to="/finance/expenses" context={context} />,
    );
  return (
    <Routes>
      <Route path="/" element={<Legacy to="/workspace" />} />
      <Route path="/workspace" element={<Overview key={business} />} />
      <Route
        path="/workspace/my-work"
        element={page("/workspace/my-work", <MyWork key={business} />)}
      />
      <Route
        path="/workspace/activity"
        element={page("/workspace/activity", <ActivityFeed key={business} />)}
      />
      <Route
        path="/commercial/orders"
        element={page(
          "/commercial/orders",
          <Orders key={business + location.search} />,
        )}
      />
      <Route
        path="/commercial/orders-auto"
        element={page("/commercial/orders-auto", <AutoOrders key={business} />)}
      />
      <Route
        path="/commercial/orders/new"
        element={guard(
          can(user, P.orders.create) &&
            organizationBrands().some((brand) => hasBusinessAccess(user, brand)),
          isLegacyWorkspace() ? <OrderForm /> : <GenericOrderForm />,
        )}
      />
      <Route
        path="/commercial/orders/:id"
        element={guard(
          permitted(orderRead),
          <OrderDetails key={location.pathname} />,
        )}
      />
      <Route
        path="/commercial/orders/:id/edit"
        element={guard(
          // Other organizations change orders through their workflow.
          permitted([P.orders.updateOwn, P.orders.updateAll]) && isLegacyWorkspace(),
          <OrderForm />,
        )}
      />
      <Route
        path="/commercial/subscriptions"
        element={page(
          "/commercial/subscriptions",
          <Orders
            key={"subscriptions" + business + location.search}
            subscriptions
          />,
        )}
      />
      <Route
        path="/commercial/customers"
        element={page(
          "/commercial/customers",
          <Customers key={business + location.search} />,
        )}
      />
      <Route
        path="/commercial/direct-sales"
        element={page(
          "/commercial/direct-sales",
          <Sales key={business + location.search} />,
        )}
      />
      {["design", "production", "delivery"].map((department) => (
        <Route
          key={department}
          path={`/operations/${department}`}
          element={page(
            `/operations/${department}`,
            <Operations
              key={department + business}
              department={department}
              business={business}
            />,
          )}
        />
      ))}
      <Route
        path="/operations/issues"
        element={page("/operations/issues", <Issues key={business} />)}
      />
      <Route
        path="/operations/order/:id"
        element={guard(
          can(user, P.tracking.view),
          <TrackingOrder key={location.pathname + location.search} />,
        )}
      />
      <Route
        path="/tracking"
        element={guard(
          can(user, P.tracking.view),
          <Tracking key={location.key} context={business} />,
        )}
      />
      <Route
        path="/finance"
        element={page(
          "/finance",
          <Reports key={"finance" + scope} scope={scope} mode="finance" />,
        )}
      />
      <Route
        path="/finance/payments"
        element={page("/finance/payments", <Payments key={business} />)}
      />
      <Route
        path="/finance/expenses"
        element={page(
          "/finance/expenses",
          <Expenses key={business + location.search} />,
        )}
      />
      <Route
        path="/catalog/products"
        element={page(
          "/catalog/products",
          <Settings key="products" mode="products" />,
        )}
      />
      <Route
        path="/catalog/plans"
        element={page("/catalog/plans", <Settings key="plans" mode="plans" />)}
      />
      {["business", "sales", "operations", "partnership"].map((mode) => (
        <Route
          key={mode}
          path={`/intelligence/${mode}`}
          element={page(
            `/intelligence/${mode}`,
            <Reports
              key={mode + scope}
              mode={mode}
              scope={mode === "partnership" ? "partnership" : scope}
            />,
          )}
        />
      ))}
      <Route
        path="/intelligence/employees"
        element={page(
          "/intelligence/employees",
          <TeamAnalytics key={business + location.search} scope={business} />,
        )}
      />
      <Route
        path="/organization/employees"
        element={page(
          "/organization/employees",
          <Employees key={business + location.search} />,
        )}
      />
      <Route
        path="/organization/permissions"
        element={page(
          "/organization/permissions",
          <Employees key={business + "permissions"} accessMode />,
        )}
      />
      <Route
        path="/settings/general"
        element={page(
          "/settings/general",
          <Settings key={business + "general"} mode="general" />,
        )}
      />
      <Route
        path="/settings/workflows"
        element={page("/settings/workflows", <Workflows />)}
      />
      <Route
        path="/settings/integrations"
        element={page("/settings/integrations", <Integrations />)}
      />
      <Route
        path="/settings/data"
        element={page("/settings/data", <DataManagement />)}
      />
      <Route
        path="/settings/security"
        element={page("/settings/security", <Security />)}
      />
      <Route
        path="/settings/health"
        element={page("/settings/health", <SystemHealth />)}
      />
      <Route path="/settings/organization" element={page("/settings/organization", <OrganizationSettings />)} />
      <Route path="/settings/modules" element={page("/settings/modules", <Modules />)} />
      <Route path="/settings/workflow-definitions" element={page("/settings/workflow-definitions", <WorkflowDefinitions />)} />
      <Route path="/settings/automations" element={page("/settings/automations", <Automations />)} />
      <Route path="/team/members" element={page("/team/members", <Members />)} />
      <Route path="/team/roles" element={page("/team/roles", <Roles />)} />
      <Route path="/team/departments" element={page("/team/departments", <Departments />)} />
      <Route path="/operations/workflows" element={page("/operations/workflows", <WorkflowBoard />)} />
      <Route path="/catalog/items" element={page("/catalog/items", <CatalogItems />)} />
      <Route path="/finance/profitability" element={page("/finance/profitability", <Profitability />)} />
      <Route path="/platform" element={page("/platform", <PlatformAdmin />)} />
      <Route path="/marketing/landing-pages" element={page("/marketing/landing-pages", <LandingPages key={business} />)} />
      <Route path="/marketing/landing-pages/connect" element={page("/marketing/landing-pages", <ConnectExternalPage />)} />
      <Route path="/marketing/landing-pages/:id" element={page("/marketing/landing-pages", <LandingEditor key={location.pathname} />)} />
      <Route path="/marketing/performance" element={page("/marketing/performance", <LandingPerformance key={business} />)} />
      <Route path="/marketing/ad-accounts" element={page("/marketing/ad-accounts", <MetaAssets />)} />
      <Route path="/marketing/advertisements" element={page("/marketing/advertisements", <Advertisements key={business} />)} />
      <Route path="/marketing/advertisements/:id" element={page("/marketing/advertisements", <AdvertisementEditor key={location.pathname} />)} />
      <Route path="/settings/tracking-pages" element={page("/settings/tracking-pages", <TrackingPages />)} />
      <Route path="/settings/ai" element={page("/settings/ai", <AiConfiguration />)} />
      <Route path="/account/profile" element={<Profile />} />
      <Route
        path="/account/sessions"
        element={guard(can(user, P.sessions.viewOwn), <Sessions />)}
      />
      <Route
        path="/account/preferences"
        element={
          <>
            <PageHeader title="Preferences" />
            <div className="panel modal-body">
              <label className="erp-density">
                <input
                  type="checkbox"
                  checked={compact}
                  onChange={(event) => onDensityChange(event.target.checked)}
                />{" "}
                Compact tables
              </label>
            </div>
          </>
        }
      />
      <Route path="/orders" element={<Legacy to="/commercial/orders" />} />
      <Route
        path="/orders/new"
        element={<Legacy to="/commercial/orders/new" />}
      />
      <Route
        path="/orders/:id"
        element={<Legacy to="/commercial/orders/:id" />}
      />
      <Route
        path="/orders/:id/edit"
        element={<Legacy to="/commercial/orders/:id/edit" />}
      />
      <Route
        path="/customers"
        element={<Legacy to="/commercial/customers" />}
      />
      <Route path="/sales" element={<Legacy to="/commercial/direct-sales" />} />
      <Route path="/team" element={<Legacy to="/intelligence/employees" />} />
      <Route path="/tamqo" element={legacyReport("TAMQO")} />
      <Route path="/logix" element={legacyReport("LOGIX")} />
      <Route
        path="/partnership"
        element={<Legacy to="/intelligence/partnership" />}
      />
      <Route path="/tamqo/expenses" element={legacyExpenses("TAMQO")} />
      <Route path="/logix/expenses" element={legacyExpenses("LOGIX")} />
      <Route
        path="/settings"
        element={<SettingsHome pages={settingsPages(user, business)} />}
      />
      <Route
        path="/settings/tracking"
        element={<Legacy to="/settings/workflows" />}
      />
      <Route
        path="/settings/import-data"
        element={<Legacy to="/settings/data" />}
      />
      <Route
        path="/settings/delivery-sync"
        element={<Legacy to="/settings/health" />}
      />
      <Route
        path="/settings/agencies"
        element={guard(
          can(user, P.deliveryAgencies.view),
          <Legacy to="/settings/integrations" tab="agencies" />,
        )}
      />
      <Route
        path="/settings/users"
        element={<Legacy to="/organization/employees" />}
      />
      <Route
        path="/settings/registration"
        element={guard(
          user.role === "SUPER_ADMIN",
          <Legacy to="/settings/security" tab="registration" />,
        )}
      />
      <Route
        path="/settings/audit"
        element={guard(
          can(user, P.audit.view),
          <Legacy to="/settings/security" tab="audit" />,
        )}
      />
      <Route
        path="/settings/profile"
        element={<Legacy to="/account/profile" />}
      />
      <Route
        path="/settings/sessions"
        element={<Legacy to="/account/sessions" />}
      />
      <Route path="*" element={<Legacy to="/workspace" />} />
    </Routes>
  );
}

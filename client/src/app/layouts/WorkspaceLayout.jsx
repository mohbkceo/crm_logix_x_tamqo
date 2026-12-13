import { Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import {
  CircleUserRound,
  LogOut,
  Menu,
  MonitorSmartphone,
  Plus,
  Search,
  Settings as SettingsIcon,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { ConfigContext, useApi } from "../../api";
import { ErrorBox, Loading, Popover, ToastProvider } from "../../components";
import { UserContext, P, can } from "../../access";
import {
  BusinessProvider,
  businessLabels,
  useBusiness,
} from "../providers/BusinessContext";
import {
  activePage,
  mayOpen,
  settingsPages,
  visibleSections,
} from "../navigation/sections";
import { CommandMenu } from "../navigation/CommandMenu";
import { WorkspaceRoutes } from "../router/WorkspaceRoutes";
import { SettingsLayout } from "./SettingsLayout";
import { useOrganization } from "../providers/OrganizationContext";

const initials = (name = "") =>
  name
    .split(/[\s×x&]+/i)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0])
    .join("")
    .toUpperCase() || "W";

// Organization switcher. Switching remounts the workspace: nothing from the
// previous organization (state, caches, selections, pending requests) remains.
function OrganizationSwitcher() {
  const { organization, organizations, switchTo } = useOrganization();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (organizations.length < 2) return null;
  return (
    <label className="erp-business erp-organization">
      <span>Organization</span>
      <select
        value={organization._id}
        disabled={busy}
        onChange={async (event) => {
          setBusy(true);
          setError("");
          try {
            await switchTo(event.target.value);
          } catch (e) {
            setError(e.message);
            setBusy(false);
          }
        }}
      >
        {organizations.map((o) => (
          <option key={o._id} value={o._id}>
            {o.name}
          </option>
        ))}
      </select>
      {error && <small className="field-error">{error}</small>}
    </label>
  );
}

const mobileQuery = "(max-width: 760px)";

// One sidebar section. Its sub-pages are listed only while the section is
// active, as in Shopify Admin: the sidebar stays short and predictable.
function NavigationSection({ section, pathname }) {
  const Icon = section.icon;
  const within = (path) => pathname === path || pathname.startsWith(path + "/");
  const inSection =
    section.pages.some((page) => within(page.path)) || section.aliases.some(within);
  const onMain =
    section.main &&
    (pathname === section.main.path ||
      (pathname.startsWith(section.main.path + "/") &&
        !section.children.some(
          (child) => pathname === child.path || pathname.startsWith(child.path + "/"),
        )));
  return (
    <li>
      <Link
        to={section.to}
        className={`erp-nav-item${inSection ? " section-active" : ""}${onMain ? " current" : ""}`}
        aria-current={onMain ? "page" : undefined}
      >
        <Icon size={18} aria-hidden="true" />
        <span>{section.name}</span>
      </Link>
      {inSection && section.children.length > 0 && (
        <ul className="erp-nav-sub" aria-label={section.name}>
          {section.children.map((page) => (
            <li key={page.path}>
              <NavLink to={page.path} end={page.path === "/finance"}>
                {page.label}
              </NavLink>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function Shell({ user, logout }) {
  const { organization, support, createOrganization, platformAdmin } = useOrganization();
  const profilePolicy = useApi("/auth/profile-policy");
  const configuration = useApi("/config");
  const { business, options, select } = useBusiness();
  const location = useLocation();
  const currentPage = activePage(location.pathname);
  const active =
    currentPage && mayOpen(user, currentPage, business) ? currentPage : null;
  const [mobile, setMobile] = useState(
    () => window.matchMedia(mobileQuery).matches,
  );
  const [collapsed, setCollapsed] = useState(mobile);
  const [searchOpen, setSearchOpen] = useState(false);
  const [compact, setCompact] = useState(
    () => localStorage.getItem(`erp.compact.${user._id}`) === "true",
  );
  const sidebarRef = useRef(null);
  const toggleRef = useRef(null);
  const ordersArea = /^\/(commercial\/)?orders(\/(new|[^/]+\/edit))?$/.test(
    location.pathname,
  );
  const settingsHome = location.pathname === "/settings";
  const settingsArea = settingsHome || location.pathname.startsWith("/settings/");
  const sections = visibleSections(user, business);
  const settings = settingsPages(user, business);

  useEffect(() => {
    const media = window.matchMedia(mobileQuery);
    const sync = () => {
      setMobile(media.matches);
      setCollapsed(media.matches);
    };
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);
  // Registered before paint: the shortcut works as soon as the shell shows.
  useLayoutEffect(() => {
    function onKey(event) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCollapsed((value) => mobile || value);
        setSearchOpen((value) => !value);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mobile]);
  useEffect(() => {
    if (!mobile || collapsed) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const sidebar = sidebarRef.current;
    sidebar.querySelector("button")?.focus();
    const handleKey = (event) => {
      if (event.key === "Escape") setCollapsed(true);
      if (event.key !== "Tab") return;
      const focusable = [
        ...sidebar.querySelectorAll("button:not([disabled]), a[href], select"),
      ].filter((element) => element.getClientRects().length);
      if (event.shiftKey && document.activeElement === focusable[0]) {
        event.preventDefault();
        focusable.at(-1)?.focus();
      } else if (
        !event.shiftKey &&
        document.activeElement === focusable.at(-1)
      ) {
        event.preventDefault();
        focusable[0]?.focus();
      }
    };
    document.addEventListener("keydown", handleKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", handleKey);
      if (!document.querySelector("dialog[open]")) toggleRef.current?.focus();
    };
  }, [mobile, collapsed]);

  function changeBusiness(next) {
    const destination =
      active && !mayOpen(user, active, next) ? "/workspace" : location.pathname;
    select(next, destination);
    if (mobile) setCollapsed(true);
  }
  function changeDensity(value) {
    localStorage.setItem(`erp.compact.${user._id}`, String(value));
    setCompact(value);
  }
  const contextLabel =
    business === "ALL" ? null : businessLabels[business];
  const canCreate =
    options.length > 1 && can(user, P.orders.create) && !ordersArea;
  const routes = (
    <WorkspaceRoutes
      user={user}
      business={business}
      compact={compact}
      onDensityChange={changeDensity}
    />
  );

  return (
    <ConfigContext.Provider value={configuration}>
      <ToastProvider>
        <div
          className={`app-shell erp-shell ${collapsed ? "collapsed" : ""}${compact ? " erp-compact" : ""}`}
        >
          <a className="skip-link" href="#workspace-content">
            Skip to content
          </a>
          <header className="topbar">
            <div className="topbar-start">
              <button
                className="icon-button"
                aria-label="Toggle navigation"
                aria-expanded={!collapsed}
                aria-controls="workspace-navigation"
                ref={toggleRef}
                onClick={() => setCollapsed(!collapsed)}
              >
                <Menu size={18} />
              </button>
              <Link className="brand" to="/workspace" title={organization.name}>
                <span className="brand-symbol" aria-hidden="true">
                  {initials(organization.name)}
                </span>
                <strong>{organization.name}</strong>
              </Link>
            </div>
            <button
              className="erp-search-trigger"
              aria-label="Search workspace"
              aria-keyshortcuts="Control+K Meta+K"
              onClick={() => setSearchOpen(true)}
            >
              <Search size={16} aria-hidden="true" />
              <span>
                Search{contextLabel ? ` in ${contextLabel}` : ""}
              </span>
              <kbd>Ctrl K</kbd>
            </button>
            <div className="topbar-end">
              {canCreate && (
                <Link
                  className="primary small erp-create"
                  to="/commercial/orders/new"
                  aria-label="Create order"
                >
                  <Plus size={15} aria-hidden="true" />
                  <span>Create order</span>
                </Link>
              )}
              <Popover
                className="erp-account"
                label={`${user.name}, Account menu`}
                trigger={
                  <>
                    <span className="avatar" aria-hidden="true">
                      {initials(user.name)}
                    </span>
                    <span className="erp-account-name">{user.name}</span>
                  </>
                }
              >
                <div className="erp-account-head">
                  <strong>{user.name}</strong>
                  <small>{user.email || organization.name}</small>
                </div>
                <Link to="/account/profile">
                  <CircleUserRound size={16} aria-hidden="true" /> My Profile
                </Link>
                {can(user, P.sessions.viewOwn) && (
                  <Link to="/account/sessions">
                    <MonitorSmartphone size={16} aria-hidden="true" /> My Sessions
                  </Link>
                )}
                <Link to="/account/preferences">
                  <SlidersHorizontal size={16} aria-hidden="true" /> Preferences
                </Link>
                {(platformAdmin || !organization.legacy) && (
                  <button type="button" onClick={createOrganization}>
                    <Plus size={16} aria-hidden="true" /> Create organization
                  </button>
                )}
                {!user.development && (
                  <>
                    <hr />
                    <button type="button" onClick={logout}>
                      <LogOut size={16} aria-hidden="true" /> Sign Out
                    </button>
                  </>
                )}
              </Popover>
            </div>
          </header>
          {mobile && !collapsed && (
            <button
              className="nav-backdrop"
              aria-label="Dismiss navigation"
              tabIndex={-1}
              onClick={() => setCollapsed(true)}
            />
          )}
          <aside
            className="sidebar"
            id="workspace-navigation"
            ref={sidebarRef}
            aria-label="Workspace navigation"
            role={mobile && !collapsed ? "dialog" : undefined}
            aria-modal={mobile && !collapsed ? true : undefined}
            inert={collapsed}
            onClick={(event) => {
              if (mobile && event.target.closest("a")) setCollapsed(true);
            }}
          >
            <button
              className="icon-button nav-close"
              aria-label="Close navigation"
              onClick={() => setCollapsed(true)}
            >
              <X size={18} />
            </button>
            <div className="erp-context">
              <OrganizationSwitcher />
              {options.length > 1 && (
                <label className="erp-business">
                  <span>{organization.legacy ? "Business context" : "Brand"}</span>
                  <select
                    value={business}
                    onChange={(event) => changeBusiness(event.target.value)}
                  >
                    {options.map((option) => (
                      <option key={option} value={option}>
                        {businessLabels[option]}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            <nav className="erp-navigation" aria-label="Main">
              <ul>
                {sections
                  .filter((section) => section.placement === "main")
                  .map((section) => (
                    <NavigationSection
                      key={section.name}
                      section={section}
                      pathname={location.pathname}
                    />
                  ))}
              </ul>
            </nav>
            <nav className="erp-nav-footer" aria-label="Administration">
              <ul>
                {settings.length > 0 && (
                  <li>
                    <Link
                      to="/settings"
                      className={`erp-nav-item${settingsArea ? " section-active current" : ""}`}
                      aria-current={settingsArea ? "page" : undefined}
                    >
                      <SettingsIcon size={18} aria-hidden="true" />
                      <span>Settings</span>
                    </Link>
                  </li>
                )}
                {sections
                  .filter((section) => section.placement === "footer")
                  .map((section) => (
                    <NavigationSection
                      key={section.name}
                      section={section}
                      pathname={location.pathname}
                    />
                  ))}
              </ul>
            </nav>
          </aside>
          <div className="main-shell" inert={mobile && !collapsed}>
            <main id="workspace-content" tabIndex={-1}>
              {support && (
                <p className="note warning" role="status">
                  Read-only support access to {organization.name}. Every request is audited.
                </p>
              )}
              {profilePolicy.data?.requireWhatsApp && !user.whatsappPhone && (
                <p className="note">
                  Complete your WhatsApp contact in{" "}
                  <Link className="text-link" to="/account/profile">
                    My Profile
                  </Link>
                  .
                </p>
              )}
              <ErrorBox error={configuration.error} />
              {configuration.loading && !configuration.data ? (
                <Loading />
              ) : (
                <Suspense fallback={<Loading />}>
                  {settingsArea && !settingsHome ? (
                    <SettingsLayout pages={settings}>{routes}</SettingsLayout>
                  ) : (
                    routes
                  )}
                </Suspense>
              )}
            </main>
          </div>
          {searchOpen && <CommandMenu onClose={() => setSearchOpen(false)} />}
        </div>
      </ToastProvider>
    </ConfigContext.Provider>
  );
}

export function WorkspaceLayout({ user, logout }) {
  return (
    <UserContext.Provider value={user}>
      <BusinessProvider user={user}>
        <Shell user={user} logout={logout} />
      </BusinessProvider>
    </UserContext.Provider>
  );
}

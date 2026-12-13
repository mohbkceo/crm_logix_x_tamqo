import { Suspense, useEffect, useRef, useState } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import {
  ChevronDown,
  Command,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  X,
} from "lucide-react";
import { ConfigContext, useApi } from "../../api";
import { ErrorBox, Loading } from "../../components";
import { UserContext, P, can } from "../../access";
import {
  BusinessProvider,
  businessLabels,
  useBusiness,
} from "../providers/BusinessContext";
import { activePage, mayOpen, sections } from "../navigation/sections";
import { CommandMenu } from "../navigation/CommandMenu";
import { WorkspaceRoutes } from "../router/WorkspaceRoutes";
import { useOrganization } from "../providers/OrganizationContext";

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

function NavigationGroup({ name, pages, activeGroup, pathname }) {
  const [opened, setOpened] = useState(null);
  const active = name === activeGroup;
  const open =
    opened ??
    (active || ["Workspace", "Commercial", "Operations"].includes(name));
  useEffect(() => {
    if (active) setOpened(true);
  }, [active, pathname]);
  return (
    <div className="erp-navigation-group">
      <button
        className="erp-nav-group"
        type="button"
        aria-expanded={open}
        onClick={() => setOpened(!open)}
      >
        <span>{name}</span>
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      {open && (
        <nav aria-label={name}>
          {pages.map(({ path, label, icon: Icon }) => (
            <NavLink
              key={path}
              to={path}
              end={path === "/workspace" || path === "/finance"}
            >
              <Icon size={16} aria-hidden="true" />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>
      )}
    </div>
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
  const accountRef = useRef(null);
  const orderForm = /^\/(commercial\/)?orders\/(new|[^/]+\/edit)$/.test(
    location.pathname,
  );

  useEffect(() => {
    const media = window.matchMedia(mobileQuery);
    const sync = () => {
      setMobile(media.matches);
      setCollapsed(media.matches);
    };
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);
  useEffect(() => {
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
  const area =
    currentPage?.group ||
    (location.pathname.startsWith("/operations") ||
    location.pathname === "/tracking"
      ? "Operations"
      : "Account");
  const subpage = orderForm
    ? location.pathname.endsWith("/new")
      ? "New order"
      : "Edit order"
    : active &&
        location.pathname !== active.path &&
        active.path === "/commercial/orders"
      ? "Order details"
      : null;

  return (
    <ConfigContext.Provider value={configuration}>
      <div
        className={`app-shell erp-shell ${collapsed ? "collapsed" : ""}${compact ? " erp-compact" : ""}`}
      >
        <a className="skip-link" href="#workspace-content">
          Skip to content
        </a>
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
          <Link className="brand" to="/workspace">
            <span className="brand-symbol">
              <Command size={17} />
            </span>
            <strong>{organization.name}</strong>
          </Link>
          <OrganizationSwitcher />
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
          <div className="erp-navigation">
            {sections.map(([name, items]) => {
              const pages = items.filter((entry) =>
                mayOpen(user, entry, business),
              );
              return (
                pages.length > 0 && (
                  <NavigationGroup
                    key={name}
                    name={name}
                    pages={pages}
                    activeGroup={area}
                    pathname={location.pathname}
                  />
                )
              );
            })}
          </div>
        </aside>
        <div className="main-shell" inert={mobile && !collapsed}>
          <header className="topbar">
            <div className="erp-topbar-start">
              <button
                className="icon-button"
                aria-label="Toggle navigation"
                aria-expanded={!collapsed}
                aria-controls="workspace-navigation"
                ref={toggleRef}
                onClick={() => setCollapsed(!collapsed)}
              >
                {collapsed ? (
                  <PanelLeftOpen size={18} />
                ) : (
                  <PanelLeftClose size={18} />
                )}
              </button>
              <span className="erp-mobile-context">
                {business === "ALL"
                  ? "All businesses"
                  : businessLabels[business]}
              </span>
              <div
                className="breadcrumb erp-breadcrumb"
                aria-label="Breadcrumb"
              >
                <span>{area}</span>
                {active && (
                  <>
                    {" "}
                    /{" "}
                    {subpage ? (
                      <Link to={active.path}>{active.label}</Link>
                    ) : (
                      <b>{active.label}</b>
                    )}
                  </>
                )}
                {subpage && (
                  <>
                    {" "}
                    / <b>{subpage}</b>
                  </>
                )}
              </div>
            </div>
            <div className="erp-topbar-actions">
              <button
                className="erp-search-trigger"
                aria-label="Search workspace"
                onClick={() => setSearchOpen(true)}
              >
                <Search size={16} />
                <span>Search</span>
                <kbd>Ctrl K</kbd>
              </button>
              {!orderForm &&
                options.length > 1 &&
                can(user, P.orders.create) && (
                  <Link
                    className="primary small erp-create"
                    to="/commercial/orders/new"
                    aria-label="Create order"
                  >
                    <Plus size={15} />
                    <span>Create order</span>
                  </Link>
                )}
              <details
                className="erp-account"
                ref={accountRef}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    accountRef.current.open = false;
                    accountRef.current.querySelector("summary")?.focus();
                  }
                }}
              >
                <summary aria-label="Account menu">
                  <span className="avatar">
                    {user.name?.slice(0, 1) || "U"}
                  </span>
                  <ChevronDown size={13} />
                </summary>
                <div
                  className="erp-account-menu"
                  onClick={(event) => {
                    if (event.target.closest("a"))
                      accountRef.current.open = false;
                  }}
                >
                  <strong>{user.name}</strong>
                  <Link to="/account/profile">My Profile</Link>
                  {can(user, P.sessions.viewOwn) && (
                    <Link to="/account/sessions">My Sessions</Link>
                  )}
                  <Link to="/account/preferences">Preferences</Link>
                  {(platformAdmin || !organization.legacy) && (
                    <button type="button" onClick={createOrganization}>
                      <Plus size={15} /> Create organization
                    </button>
                  )}
                  {!user.development && (
                    <button onClick={logout}>
                      <LogOut size={15} /> Sign Out
                    </button>
                  )}
                </div>
              </details>
            </div>
          </header>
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
                <WorkspaceRoutes
                  user={user}
                  business={business}
                  compact={compact}
                  onDensityChange={changeDensity}
                />
              </Suspense>
            )}
          </main>
        </div>
        {searchOpen && <CommandMenu onClose={() => setSearchOpen(false)} />}
      </div>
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

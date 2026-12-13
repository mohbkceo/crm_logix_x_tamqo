import { NavLink } from "react-router-dom";
import { Link } from "react-router-dom";
import { ChevronRight } from "lucide-react";
import { Empty, PageHeader } from "../../components";

// Settings area: one list of configuration categories beside the selected
// category, as in Shopify Admin. Only categories the member may open are
// listed; each page keeps its own route and backend permission checks.
export function SettingsLayout({ pages, children }) {
  return (
    <div className="settings-layout">
      <nav className="settings-nav" aria-label="Settings">
        <h2>Settings</h2>
        {pages.map(({ path, label, icon: Icon }) => (
          <NavLink key={path} to={path}>
            <Icon size={16} aria-hidden="true" />
            {label}
          </NavLink>
        ))}
      </nav>
      <div className="settings-content">{children}</div>
    </div>
  );
}

// /settings: every category with what it controls.
export function SettingsHome({ pages }) {
  return (
    <>
      <PageHeader
        title="Settings"
        description="Configure how your organization works. Changes apply to everyone in this organization."
      />
      {pages.length ? (
        <nav className="settings-grid" aria-label="Settings categories">
          {pages.map(({ path, label, icon: Icon, description }) => (
            <Link key={path} to={path}>
              <span aria-hidden="true">
                <Icon size={18} />
              </span>
              <span>
                <strong>{label}</strong>
                {description && <small>{description}</small>}
              </span>
            </Link>
          ))}
        </nav>
      ) : (
        <Empty
          title="No settings are available to you"
          text="Ask an administrator for access to the settings you need."
          icon={ChevronRight}
        />
      )}
    </>
  );
}

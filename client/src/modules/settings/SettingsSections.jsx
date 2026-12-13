import { Link, useSearchParams } from "react-router-dom";
import { P, can, useUser } from "../../access";
import { useApi } from "../../api";
import { Badge, ErrorBox, Loading, PageHeader, Panel } from "../../components";
import { Agencies } from "../../pages/Agencies";
import { Settings } from "../../pages/Settings";
import { TelegramSettings } from "../../pages/TelegramSettings";
import { MetaSettings } from "../../pages/MetaSettings";
import { AuditView, RegistrationSettings } from "../../pages/Administration";
import { ImportData } from "../../pages/ImportData";
import { allPages, analyticsRead } from "../../app/navigation/sections";

// A settings page with category tabs. The description says what the page
// controls (from the navigation definition of `path`).
function SettingsTabs({ title, path, options, children }) {
  const [search, setSearch] = useSearchParams();
  const tab = options.some(([key]) => key === search.get("tab"))
    ? search.get("tab")
    : options[0]?.[0];
  return (
    <>
      <PageHeader title={title} description={allPages[path]?.description} />
      {options.length > 1 && <div className="tabs erp-tabs" role="group" aria-label={title}>
        {options.map(([key, label]) => (
          <button
            key={key}
            className={key === tab ? "active" : ""}
            aria-pressed={key === tab}
            onClick={() =>
              setSearch((current) => {
                const next = new URLSearchParams(current);
                next.set("tab", key);
                return next;
              })
            }
          >
            {label}
          </button>
        ))}
      </div>}
      {children(tab)}
    </>
  );
}

function MediaStatus() {
  const result = useApi("/workspace/media-status");
  return (
    <Panel
      title="Cloudinary"
      subtitle="Configuration for authenticated order images and issue attachments."
    >
      <div className="modal-body">
        <ErrorBox error={result.error} />
        {result.loading ? (
          <Loading />
        ) : (
          result.data && (
            <Badge>
              {result.data.configured ? "Configured" : "Configuration required"}
            </Badge>
          )
        )}
      </div>
    </Panel>
  );
}

export function Integrations() {
  const user = useUser();
  const options = [
    ...(can(user, P.deliveryAgencies.view)
      ? [
          ["agencies", "Delivery Agencies"],
          ["delivery", "ABEX"],
        ]
      : []),
    ...(can(user, P.settings.view)
      ? [
          ["telegram", "Telegram"],
          ["cloudinary", "Cloudinary"],
        ]
      : []),
    ...([P.meta.manage, P.meta.view, P.meta.rules, P.meta.events, P.landingPages.manage].some((p) => can(user, p))
      ? [["meta", "Meta Tracking"]]
      : []),
  ];
  return (
    <SettingsTabs title="Integrations" path="/settings/integrations" options={options}>
      {(tab) =>
        ({
          meta: <MetaSettings />,
          agencies: <Agencies heading="h2" />,
          delivery: <Settings mode="delivery" />,
          telegram: <TelegramSettings />,
          cloudinary: <MediaStatus />,
        })[tab]
      }
    </SettingsTabs>
  );
}

export function Security() {
  const user = useUser();
  const options = [
    ...(can(user, P.audit.view) ? [["audit", "Audit Log"]] : []),
    ...(user.role === "SUPER_ADMIN" ? [["registration", "Registration"]] : []),
    ...(can(user, P.sessions.viewOwn) ? [["sessions", "Sessions"]] : []),
  ];
  return (
    <SettingsTabs title="Security" path="/settings/security" options={options}>
      {(tab) =>
        ({
          audit: <AuditView heading="h2" />,
          registration: <RegistrationSettings heading="h2" />,
          sessions: (
            <Panel title="Session management">
              <div className="modal-body">
                <Link to="/account/sessions">My sessions</Link>
                {can(user, P["users.sessions"].view) &&
                  can(user, P.users.view) && (
                    <>
                      {" "}
                      ·{" "}
                      <Link to="/organization/employees">
                        Employee sessions
                      </Link>
                    </>
                  )}
              </div>
            </Panel>
          ),
        })[tab]
      }
    </SettingsTabs>
  );
}

export function DataManagement() {
  const user = useUser();
  const imports = can(user, P.imports.view);
  const exports =
    can(user, P.analytics.export) &&
    analyticsRead.some((permission) => can(user, permission));
  const options = [
    ...(imports ? [["imports", "Imports"]] : []),
    ...(exports ? [["exports", "Report exports"]] : []),
  ];
  return (
    <SettingsTabs title="Data management" path="/settings/data" options={options}>
      {(tab) =>
        tab === "imports" ? (
          <ImportData heading="h2" />
        ) : (
          <Panel title="Report exports">
            <div className="modal-body">
              <p>
                Select the report period and filters in Intelligence to export
                the corresponding records and metrics.
              </p>
              <Link className="text-link" to="/intelligence/business">
                Open Business Analytics
              </Link>
            </div>
          </Panel>
        )
      }
    </SettingsTabs>
  );
}

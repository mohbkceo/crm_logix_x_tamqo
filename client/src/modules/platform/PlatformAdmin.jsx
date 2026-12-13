import { useState } from "react";
import { ArrowLeft } from "lucide-react";
import { useApi, date, number, human } from "../../api";
import { Badge, DataTable, ErrorBox, Loading, PageHeader, Panel, Field } from "../../components";
import { useAction, send } from "../organization/shared";

const TABS = ["overview", "organizations", "users", "plans", "integrations", "audit", "settings"];

// Platform administration: organizations, accounts, plans, entitlements,
// usage and system health. Shows counts and statuses only, never
// organization records or credentials.
export function PlatformAdmin({ standalone = false, onBack }) {
  const [tab, setTab] = useState("overview");
  return (
    <div className={standalone ? "platform-standalone" : ""}>
      <PageHeader eyebrow="Platform" title="Platform administration" description="Separate from organization settings. No access to organization records without a support grant.">
        {standalone && (
          <button onClick={onBack}>
            <ArrowLeft size={15} /> Back
          </button>
        )}
      </PageHeader>
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "active" : ""} onClick={() => setTab(t)}>
            {human(t)}
          </button>
        ))}
      </div>
      {tab === "overview" && <Overview />}
      {tab === "organizations" && <Organizations />}
      {tab === "users" && <Users />}
      {tab === "plans" && <Plans />}
      {tab === "integrations" && <Integrations />}
      {tab === "audit" && <Audit />}
      {tab === "settings" && <PlatformSettings />}
    </div>
  );
}

function Overview() {
  const { data, error, loading } = useApi("/platform/overview");
  if (loading && !data) return <Loading />;
  const queues = Object.entries(data?.health?.queues || {}).map(([name, q]) => ({ name, ...q }));
  return (
    <>
      <ErrorBox error={error} />
      <div className="metrics">
        <div className="metric"><div className="metric-label">Active organizations</div><div className="metric-value">{number(data?.organizations?.ACTIVE)}</div></div>
        <div className="metric"><div className="metric-label">Suspended</div><div className="metric-value">{number(data?.organizations?.SUSPENDED)}</div></div>
        <div className="metric"><div className="metric-label">Active accounts</div><div className="metric-value">{number(data?.users?.ACTIVE)}</div></div>
        <div className="metric"><div className="metric-label">Database</div><div className="metric-value">{data?.health?.database}</div></div>
      </div>
      <Panel title="Background jobs" subtitle="Queue depth, failures and the oldest pending item.">
        <DataTable
          rowKey="name"
          rows={queues}
          columns={[
            { key: "name", label: "Queue", render: (r) => human(r.name) },
            { key: "pending", label: "Pending" },
            { key: "failed", label: "Failed", render: (r) => (r.failed ? <Badge tone="danger">{String(r.failed)}</Badge> : 0) },
            { key: "oldestPendingAt", label: "Oldest pending", render: (r) => date(r.oldestPendingAt, true) },
          ]}
        />
        {data?.health?.deliverySync && (
          <p className="note">
            Last courier sync: {human(data.health.deliverySync.status)} · {date(data.health.deliverySync.startedAt, true)}
          </p>
        )}
      </Panel>
    </>
  );
}

function Organizations() {
  const list = useApi("/platform/organizations");
  const plans = useApi("/platform/plans");
  const { busy, error, run } = useAction();
  const update = (id, body) => run(async () => { await send(`/platform/organizations/${id}`, "PATCH", body); list.reload(); });
  return (
    <Panel title="Organizations" subtitle="Status, plan and usage.">
      <ErrorBox error={error || list.error} />
      <DataTable
        rows={list.data}
        columns={[
          { key: "name", label: "Organization", render: (o) => <><strong>{o.name}</strong>{o.legacy && <> <Badge tone="info">Legacy</Badge></>}<br /><small>{o.slug}</small></> },
          { key: "businessModel", label: "Model", render: (o) => human(o.businessModel || "—") },
          { key: "usage", label: "Usage", render: (o) => `${number(o.usage.members)} members · ${number(o.usage.brands)} brands · ${number(o.usage.orders)} orders (${number(o.usage.ordersThisMonth)} this month)` },
          {
            key: "planKey",
            label: "Plan",
            render: (o) => (
              <select aria-label={`Plan of ${o.name}`} value={o.planKey} disabled={busy} onChange={(e) => update(o._id, { planKey: e.target.value })}>
                {(plans.data || []).map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
              </select>
            ),
          },
          { key: "status", label: "Status", render: (o) => <Badge>{o.status}</Badge> },
          {
            key: "actions",
            label: "",
            render: (o) =>
              o.legacy ? null : o.status === "ACTIVE" ? (
                <button disabled={busy} onClick={() => { const reason = window.prompt(`Suspend ${o.name}? Members lose access until reactivated. Reason:`); if (reason !== null) update(o._id, { status: "SUSPENDED", suspendedReason: reason }); }}>Suspend</button>
              ) : (
                <button disabled={busy} onClick={() => update(o._id, { status: "ACTIVE" })}>Reactivate</button>
              ),
          },
        ]}
      />
    </Panel>
  );
}

function Users() {
  const [q, setQ] = useState("");
  const list = useApi(`/platform/users?q=${encodeURIComponent(q)}`);
  const { busy, error, run } = useAction();
  const update = (id, body) => run(async () => { await send(`/platform/users/${id}`, "PATCH", body); list.reload(); });
  return (
    <Panel title="Accounts" subtitle="Global accounts across organizations." action={<input type="search" placeholder="Search name or email" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search accounts" />}>
      <ErrorBox error={error || list.error} />
      <DataTable
        rows={list.data}
        columns={[
          { key: "name", label: "Name", render: (u) => <><strong>{u.name}</strong><br /><small>{u.email}</small></> },
          { key: "organizations", label: "Organizations" },
          { key: "signupSource", label: "Origin", render: (u) => human(u.signupSource || "LEGACY") },
          { key: "lastLoginAt", label: "Last sign-in", render: (u) => date(u.lastLoginAt, true) },
          { key: "status", label: "Status", render: (u) => <Badge>{u.status}</Badge> },
          {
            key: "actions",
            label: "",
            render: (u) => (
              <span className="row-actions">
                <button disabled={busy} onClick={() => update(u._id, { status: u.status === "ACTIVE" ? "DISABLED" : "ACTIVE" })}>{u.status === "ACTIVE" ? "Disable" : "Enable"}</button>
                <button disabled={busy} onClick={() => update(u._id, { platformAdmin: !u.platformRole })}>{u.platformRole ? "Remove platform admin" : "Make platform admin"}</button>
              </span>
            ),
          },
        ]}
      />
    </Panel>
  );
}

function Plans() {
  const plans = useApi("/platform/plans");
  const templates = useApi("/organizations/templates");
  const { busy, error, run } = useAction();
  const optional = (templates.data?.modules || []).filter((m) => !m.core);
  const [draft, setDraft] = useState({ key: "", name: "", modules: [] });
  return (
    <>
      <Panel title="Plans and entitlements" subtitle="Prices are informational. No payment is processed and usage limits are reported, not enforced.">
        <ErrorBox error={error || plans.error} />
        <DataTable
          rowKey="key"
          rows={plans.data}
          columns={[
            { key: "name", label: "Plan", render: (p) => <><strong>{p.name}</strong> {p.internal && <Badge tone="info">Internal</Badge>}<br /><small>{p.key}</small></> },
            { key: "modules", label: "Optional modules", render: (p) => p.modules.map(human).join(", ") || "Core only" },
            { key: "limits", label: "Limits", render: (p) => ["members", "brands", "ordersPerMonth"].map((k) => `${human(k)}: ${p.limits?.[k] ?? "∞"}`).join(" · ") },
            { key: "active", label: "Status", render: (p) => <Badge>{p.active ? "ACTIVE" : "INACTIVE"}</Badge> },
          ]}
        />
      </Panel>
      <Panel title="New plan">
        <form
          className="form-grid"
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => { await send("/platform/plans", "POST", draft); setDraft({ key: "", name: "", modules: [] }); plans.reload(); });
          }}
        >
          <Field label="Key"><input required pattern="[a-z][a-z0-9_-]{1,39}" value={draft.key} onChange={(e) => setDraft({ ...draft, key: e.target.value.toLowerCase() })} /></Field>
          <Field label="Name"><input required value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Field>
          <fieldset className="module-list">
            <legend>Included modules</legend>
            {optional.map((m) => (
              <label key={m.key} className="check-row">
                <input type="checkbox" checked={draft.modules.includes(m.key)} onChange={(e) => setDraft({ ...draft, modules: e.target.checked ? [...draft.modules, m.key] : draft.modules.filter((k) => k !== m.key) })} />
                <span>{m.label}</span>
              </label>
            ))}
          </fieldset>
          <button className="primary" disabled={busy}>Create plan</button>
        </form>
      </Panel>
    </>
  );
}

function Integrations() {
  const { data, error } = useApi("/platform/integrations");
  const orgs = useApi("/platform/organizations");
  const name = (id) => orgs.data?.find((o) => String(o._id) === id)?.name || id;
  return (
    <Panel title="Integration health" subtitle="Connection status per organization. Credentials are never shown.">
      <ErrorBox error={error} />
      <DataTable
        rowKey="organizationId"
        rows={data}
        columns={[
          { key: "organizationId", label: "Organization", render: (r) => name(r.organizationId) },
          { key: "telegram", label: "Telegram", render: (r) => (r.telegram ? `${r.telegram.enabled ? "Enabled" : "Disabled"}${r.telegram.webhook ? " · webhook" : ""}${r.telegram.lastErrorAt ? ` · error ${date(r.telegram.lastErrorAt)}` : ""}` : "—") },
          { key: "meta", label: "Meta", render: (r) => `${r.meta.connected}/${r.meta.workspaces} connected · ${r.meta.pages} pages${r.meta.pagesWithErrors ? ` · ${r.meta.pagesWithErrors} with errors` : ""}` },
          { key: "delivery", label: "Delivery", render: (r) => r.delivery.map((d) => `${d.name}${d.configured ? "" : " (not configured)"}`).join(", ") || "—" },
        ]}
      />
    </Panel>
  );
}

function Audit() {
  const { data, error } = useApi("/platform/audit");
  return (
    <Panel title="Platform audit" subtitle="Platform actions and support access.">
      <ErrorBox error={error} />
      <DataTable
        rows={data}
        columns={[
          { key: "createdAt", label: "When", render: (a) => date(a.createdAt, true) },
          { key: "actorName", label: "Actor" },
          { key: "action", label: "Action", render: (a) => human(a.action) },
          { key: "organizationId", label: "Organization", render: (a) => a.organizationId || "—" },
          { key: "metadata", label: "Details", render: (a) => (a.metadata ? JSON.stringify(a.metadata) : "—") },
        ]}
      />
    </Panel>
  );
}

function PlatformSettings() {
  const settings = useApi("/platform/settings");
  const plans = useApi("/platform/plans");
  const { busy, error, run } = useAction();
  const save = (body) => run(async () => { await send("/platform/settings", "PATCH", body); settings.reload(); });
  if (settings.loading && !settings.data) return <Loading />;
  return (
    <Panel title="Platform settings">
      <ErrorBox error={error || settings.error} />
      <label className="check-row">
        <input type="checkbox" disabled={busy} checked={Boolean(settings.data?.publicSignupEnabled)} onChange={(e) => save({ publicSignupEnabled: e.target.checked })} />
        <span>
          <strong>Allow companies to sign up</strong>
          <small>New accounts create their own organization. Existing employees are unaffected.</small>
        </span>
      </label>
      <Field label="Default plan for new organizations">
        <select disabled={busy} value={settings.data?.defaultPlanKey || ""} onChange={(e) => save({ defaultPlanKey: e.target.value })}>
          {(plans.data || []).filter((p) => !p.internal && p.active).map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
        </select>
      </Field>
    </Panel>
  );
}

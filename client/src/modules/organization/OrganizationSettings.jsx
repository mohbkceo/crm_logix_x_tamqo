import { useState } from "react";
import { Plus } from "lucide-react";
import { useApi, date, human } from "../../api";
import { Badge, DataTable, ErrorBox, Field, Loading, Modal, PageHeader, Panel, SaveBar, useToast } from "../../components";
import { P, can, useUser } from "../../access";
import { useOrganization } from "../../app/providers/OrganizationContext";
import { useAction, send } from "./shared";

export function OrganizationSettings() {
  const user = useUser();
  const { reload: reloadSession } = useOrganization();
  const details = useApi("/org");
  const manage = can(user, P.organization.manage);
  if (details.loading && !details.data) return <Loading />;
  const data = details.data;
  const refresh = () => {
    details.reload();
    reloadSession();
  };
  return (
    <>
      <PageHeader title="Organization & brands" description="Your organization, its brands and its locations." />
      <ErrorBox error={details.error} />
      {data && (
        <>
          <General organization={data.organization} plan={data.plan} manage={manage} onSaved={refresh} />
          <Brands brands={data.brands} manage={manage} legacy={data.organization.legacy} onSaved={refresh} />
          <Locations locations={data.locations} manage={manage} onSaved={details.reload} />
          {(data.membership?.role?.owner || (data.organization.legacy && user.role === "SUPER_ADMIN")) && <SupportAccess />}
        </>
      )}
    </>
  );
}

function General({ organization, plan, manage, onSaved }) {
  const saved = { name: organization.name, currency: organization.currency, timezone: organization.timezone };
  const [form, setForm] = useState(saved);
  const { busy, error, run } = useAction();
  const toast = useToast();
  const dirty = Object.keys(saved).some((key) => saved[key] !== form[key]);
  const save = () =>
    run(async () => {
      await send("/org", "PATCH", form);
      toast("Organization saved.");
      onSaved();
    });
  return (
    <Panel title="General" subtitle={plan ? `Plan: ${plan.name}. Name, currency and time zone apply to every member and report.` : "Name, currency and time zone apply to every member and report."}>
      <ErrorBox error={error} />
      {manage && <SaveBar dirty={dirty} busy={busy} onSave={save} onDiscard={() => setForm(saved)} />}
      <form className="form-grid" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <Field label="Name"><input disabled={!manage} required minLength={2} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
        <Field label="Currency" hint="Three-letter code, for example DZD."><input disabled={!manage} required pattern="[A-Za-z]{3}" maxLength={3} value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })} /></Field>
        <Field label="Time zone"><input disabled={!manage} required value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })} /></Field>
        {manage && <button className="primary" disabled={busy || !dirty}>Save</button>}
      </form>
    </Panel>
  );
}

function Brands({ brands, manage, legacy, onSaved }) {
  const [editing, setEditing] = useState(null);
  const { busy, error, run } = useAction();
  return (
    <Panel
      title="Brands"
      subtitle={legacy ? "Logix and Tamqo are the business units of this workspace. Their codes are stored on historical records." : "Commercial identities of your organization. A brand's code never changes."}
      action={manage && <button onClick={() => setEditing({ name: "", color: "#475569" })}><Plus size={15} /> Add brand</button>}
    >
      <ErrorBox error={error} />
      <DataTable
        rows={brands}
        columns={[
          { key: "name", label: "Brand", render: (b) => <span className="brand-chip"><i style={{ background: b.color }} />{b.name}</span> },
          { key: "code", label: "Code", render: (b) => <code>{b.code}</code> },
          { key: "active", label: "Status", render: (b) => <Badge>{b.active ? "ACTIVE" : "INACTIVE"}</Badge> },
          { key: "edit", label: "", render: (b) => manage && <button onClick={() => setEditing(b)}>Edit</button> },
        ]}
      />
      {editing && (
        <Modal title={editing._id ? `Edit ${editing.name}` : "New brand"} onClose={() => setEditing(null)}>
          <form
            className="modal-body"
            onSubmit={(e) => {
              e.preventDefault();
              run(async () => {
                const body = { name: editing.name, color: editing.color, ...(editing._id ? { active: editing.active } : { code: editing.code || undefined }) };
                await send(editing._id ? `/org/brands/${editing._id}` : "/org/brands", editing._id ? "PATCH" : "POST", body);
                setEditing(null);
                onSaved();
              });
            }}
          >
            <Field label="Name"><input required minLength={2} value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></Field>
            {!editing._id && <Field label="Code" hint="Optional. Generated from the name; cannot change later."><input value={editing.code || ""} onChange={(e) => setEditing({ ...editing, code: e.target.value.toUpperCase() })} /></Field>}
            <Field label="Color"><input type="color" value={editing.color} onChange={(e) => setEditing({ ...editing, color: e.target.value })} /></Field>
            {editing._id && !editing.legacyCode && (
              <label className="check-row"><input type="checkbox" checked={editing.active} onChange={(e) => setEditing({ ...editing, active: e.target.checked })} /><span>Active</span></label>
            )}
            <button className="primary" disabled={busy}>Save brand</button>
          </form>
        </Modal>
      )}
    </Panel>
  );
}

function Locations({ locations, manage, onSaved }) {
  const [draft, setDraft] = useState({ name: "", type: "STORE", address: "" });
  const { busy, error, run } = useAction();
  return (
    <Panel title="Locations" subtitle="Stores, warehouses, offices and production facilities.">
      <ErrorBox error={error} />
      <DataTable
        rows={locations}
        columns={[
          { key: "name", label: "Location" },
          { key: "type", label: "Type", render: (l) => human(l.type) },
          { key: "address", label: "Address" },
          { key: "active", label: "Status", render: (l) => <Badge>{l.active ? "ACTIVE" : "INACTIVE"}</Badge> },
          { key: "toggle", label: "", render: (l) => manage && <button disabled={busy} onClick={() => run(async () => { await send(`/org/locations/${l._id}`, "PATCH", { active: !l.active }); onSaved(); })}>{l.active ? "Deactivate" : "Activate"}</button> },
        ]}
      />
      {manage && (
        <form className="form-grid inline" onSubmit={(e) => { e.preventDefault(); run(async () => { await send("/org/locations", "POST", draft); setDraft({ name: "", type: "STORE", address: "" }); onSaved(); }); }}>
          <Field label="Name"><input required minLength={2} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Field>
          <Field label="Type">
            <select value={draft.type} onChange={(e) => setDraft({ ...draft, type: e.target.value })}>
              {["STORE", "WAREHOUSE", "OFFICE", "PRODUCTION"].map((t) => <option key={t} value={t}>{human(t)}</option>)}
            </select>
          </Field>
          <Field label="Address"><input value={draft.address} onChange={(e) => setDraft({ ...draft, address: e.target.value })} /></Field>
          <button disabled={busy}><Plus size={15} /> Add location</button>
        </form>
      )}
    </Panel>
  );
}

function SupportAccess() {
  const grants = useApi("/org/support-access");
  const [draft, setDraft] = useState({ email: "", hours: 4, reason: "" });
  const { busy, error, run } = useAction();
  return (
    <Panel title="Support access" subtitle="Give a named platform administrator temporary, read-only access to this organization. Every use is audited.">
      <ErrorBox error={error || grants.error} />
      <DataTable
        rows={grants.data}
        empty="No support access granted."
        columns={[
          { key: "reason", label: "Reason" },
          { key: "expiresAt", label: "Expires", render: (g) => date(g.expiresAt, true) },
          { key: "lastUsedAt", label: "Last used", render: (g) => date(g.lastUsedAt, true) },
          { key: "state", label: "Status", render: (g) => <Badge>{g.revokedAt ? "REVOKED" : new Date(g.expiresAt) < new Date() ? "EXPIRED" : "ACTIVE"}</Badge> },
          { key: "revoke", label: "", render: (g) => !g.revokedAt && new Date(g.expiresAt) > new Date() && <button disabled={busy} onClick={() => run(async () => { await send(`/org/support-access/${g._id}`, "DELETE"); grants.reload(); })}>Revoke</button> },
        ]}
      />
      <form className="form-grid inline" onSubmit={(e) => { e.preventDefault(); run(async () => { await send("/org/support-access", "POST", { ...draft, hours: Number(draft.hours) }); setDraft({ email: "", hours: 4, reason: "" }); grants.reload(); }); }}>
        <Field label="Platform administrator email"><input type="email" required value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value })} /></Field>
        <Field label="Hours"><input type="number" min={1} max={72} required value={draft.hours} onChange={(e) => setDraft({ ...draft, hours: e.target.value })} /></Field>
        <Field label="Reason"><input required minLength={5} value={draft.reason} onChange={(e) => setDraft({ ...draft, reason: e.target.value })} /></Field>
        <button disabled={busy}>Grant access</button>
      </form>
    </Panel>
  );
}

export function Modules() {
  const modules = useApi("/org/modules");
  const { reload: reloadSession } = useOrganization();
  const { busy, error, run, setError } = useAction();
  const [pending, setPending] = useState(null);
  if (modules.loading && !modules.data) return <Loading />;
  const optional = (modules.data || []).filter((m) => !m.core);
  const enabled = optional.filter((m) => m.enabled).map((m) => m.key);
  async function save(next, acknowledgePending = false) {
    setPending(null);
    await run(async () => {
      try {
        await send("/org/modules", "PUT", { modules: next, acknowledgePending });
      } catch (e) {
        if (e.code === "PENDING_WORK") {
          setPending({ next, counts: e.info?.pending || {} });
          setError("");
          return;
        }
        throw e;
      }
      modules.reload();
      reloadSession();
    });
  }
  return (
    <>
      <PageHeader title="Modules" description="Turn on what your business uses. Turning a module off hides it; its data and pending work are kept." />
      <ErrorBox error={error || modules.error} />
      {pending && (
        <div className="note warning" role="alert">
          <p>Pending work in modules you are turning off: {Object.entries(pending.counts).map(([k, n]) => `${human(k)}: ${n}`).join(", ")}. It stays stored and keeps being processed.</p>
          <button className="primary" disabled={busy} onClick={() => save(pending.next, true)}>Turn off anyway</button>
          <button onClick={() => setPending(null)}>Keep enabled</button>
        </div>
      )}
      <Panel title="Core modules" subtitle="Always on.">
        <ul className="module-grid">
          {(modules.data || []).filter((m) => m.core).map((m) => <li key={m.key}><strong>{m.label}</strong><small>{m.description}</small></li>)}
        </ul>
      </Panel>
      <Panel title="Optional modules">
        <div className="module-list">
          {optional.map((m) => (
            <label key={m.key} className="check-row">
              <input
                type="checkbox"
                className="switch"
                disabled={busy || (!m.entitled && !m.enabled)}
                checked={m.enabled}
                onChange={(e) => save(e.target.checked ? [...enabled, m.key] : enabled.filter((k) => k !== m.key))}
              />
              <span>
                <strong>{m.label}</strong>
                <small>{m.entitled ? m.description : "Not included in your plan."}</small>
              </span>
            </label>
          ))}
        </div>
      </Panel>
    </>
  );
}

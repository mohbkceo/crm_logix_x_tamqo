import { useState } from "react";
import { Copy, Plus } from "lucide-react";
import { useApi, date, human } from "../../api";
import { Badge, DataTable, ErrorBox, Field, Loading, Modal, PageHeader, Panel } from "../../components";
import { P, can, useUser } from "../../access";
import { useOrganization } from "../../app/providers/OrganizationContext";
import { useAction, send, groupPermissions } from "./shared";

export function Members() {
  const user = useUser();
  const { organization } = useOrganization();
  const manage = can(user, P.members.manage);
  const members = useApi("/org/members");
  const roles = useApi(can(user, P.roles.manage) || manage ? "/org/roles" : null);
  const teams = useApi("/org/teams");
  const invitations = useApi(manage ? "/org/invitations" : null);
  const [editing, setEditing] = useState(null);
  const [invite, setInvite] = useState({ email: "", roleId: "" });
  const [link, setLink] = useState("");
  const { busy, error, run } = useAction();
  if (members.loading && !members.data) return <Loading />;
  const roleOptions = (roles.data || []).map((r) => ({ value: r._id, label: r.name }));
  return (
    <>
      <PageHeader eyebrow="Team" title="Members" description={organization.legacy ? "Members of this workspace. Legacy members keep the permissions managed in Employees until you assign them a role." : "People with access to this organization."} />
      <ErrorBox error={error || members.error} />
      <Panel title="Members">
        <DataTable
          rows={members.data}
          columns={[
            { key: "name", label: "Member", render: (m) => <><strong>{m.name}</strong><br /><small>{m.email}</small></> },
            { key: "role", label: "Role", render: (m) => (m.role?.legacy ? <Badge tone="info">{m.role.name}</Badge> : m.role?.name || "—") },
            { key: "brands", label: "Brands", render: (m) => (m.allBrands ? "All brands" : m.brandCodes.join(", ") || "None") },
            { key: "lastLoginAt", label: "Last sign-in", render: (m) => date(m.lastLoginAt, true) },
            { key: "status", label: "Status", render: (m) => <Badge>{m.status}</Badge> },
            { key: "edit", label: "", render: (m) => manage && m.userId !== user._id && <button onClick={() => setEditing({ ...m, roleId: m.role?._id || "" })}>Edit</button> },
          ]}
        />
      </Panel>
      {manage && (
        <Panel title="Invite someone" subtitle="Creates a single-use link valid for 7 days. Share it with the person; they sign in or create an account with the invited email.">
          {link && (
            <div className="note">
              <code className="invite-link">{link}</code>
              <button onClick={() => navigator.clipboard?.writeText(link)}><Copy size={14} /> Copy link</button>
            </div>
          )}
          <form
            className="form-grid inline"
            onSubmit={(e) => {
              e.preventDefault();
              run(async () => {
                const created = await send("/org/invitations", "POST", invite);
                setLink(`${window.location.origin}/join?token=${created.token}`);
                setInvite({ email: "", roleId: invite.roleId });
                invitations.reload();
              });
            }}
          >
            <Field label="Email"><input type="email" required value={invite.email} onChange={(e) => setInvite({ ...invite, email: e.target.value })} /></Field>
            <Field label="Role">
              <select required value={invite.roleId} onChange={(e) => setInvite({ ...invite, roleId: e.target.value })}>
                <option value="">Choose a role</option>
                {roleOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </Field>
            <button className="primary" disabled={busy}>Create invitation</button>
          </form>
          <DataTable
            rows={invitations.data}
            empty="No pending invitations."
            columns={[
              { key: "email", label: "Email" },
              { key: "expiresAt", label: "Expires", render: (i) => date(i.expiresAt, true) },
              { key: "revoke", label: "", render: (i) => <button disabled={busy} onClick={() => run(async () => { await send(`/org/invitations/${i._id}`, "DELETE"); invitations.reload(); })}>Revoke</button> },
            ]}
          />
        </Panel>
      )}
      {editing && (
        <Modal title={`Edit ${editing.name}`} onClose={() => setEditing(null)}>
          <form
            className="modal-body"
            onSubmit={(e) => {
              e.preventDefault();
              run(async () => {
                await send(`/org/members/${editing._id}`, "PATCH", {
                  ...(editing.roleId ? { roleId: editing.roleId } : {}),
                  status: editing.status,
                  allBrands: editing.allBrands,
                  brandCodes: editing.brandCodes,
                  teamIds: editing.teamIds || [],
                });
                setEditing(null);
                members.reload();
              });
            }}
          >
            <Field label="Role" hint={editing.role?.legacy ? "Assigning a role replaces the legacy permissions of this member." : undefined}>
              <select value={editing.roleId} onChange={(e) => setEditing({ ...editing, roleId: e.target.value })}>
                <option value="">{editing.role?.legacy ? "Keep legacy permissions" : "Choose a role"}</option>
                {roleOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </Field>
            <label className="check-row"><input type="checkbox" checked={editing.allBrands} onChange={(e) => setEditing({ ...editing, allBrands: e.target.checked })} /><span>Access to all brands</span></label>
            {!editing.allBrands && (
              <fieldset className="module-list">
                <legend>Brands</legend>
                {organization.brands.map((b) => (
                  <label key={b.code} className="check-row">
                    <input type="checkbox" checked={editing.brandCodes.includes(b.code)} onChange={(e) => setEditing({ ...editing, brandCodes: e.target.checked ? [...editing.brandCodes, b.code] : editing.brandCodes.filter((c) => c !== b.code) })} />
                    <span>{b.name}</span>
                  </label>
                ))}
              </fieldset>
            )}
            {(teams.data || []).length > 0 && (
              <fieldset className="module-list">
                <legend>Departments</legend>
                {teams.data.map((t) => (
                  <label key={t._id} className="check-row">
                    <input type="checkbox" checked={(editing.teamIds || []).includes(t._id)} onChange={(e) => setEditing({ ...editing, teamIds: e.target.checked ? [...(editing.teamIds || []), t._id] : editing.teamIds.filter((x) => x !== t._id) })} />
                    <span>{t.name}</span>
                  </label>
                ))}
              </fieldset>
            )}
            <Field label="Status">
              <select value={editing.status} onChange={(e) => setEditing({ ...editing, status: e.target.value })}>
                <option value="ACTIVE">Active</option>
                <option value="DISABLED">Disabled (no access, history kept)</option>
              </select>
            </Field>
            <button className="primary" disabled={busy}>Save member</button>
          </form>
        </Modal>
      )}
    </>
  );
}

export function Roles() {
  const roles = useApi("/org/roles");
  const catalog = useApi("/org/permissions");
  const [editing, setEditing] = useState(null);
  const { busy, error, run } = useAction();
  if (roles.loading && !roles.data) return <Loading />;
  const groups = groupPermissions(catalog.data?.permissions || []);
  return (
    <>
      <PageHeader eyebrow="Team" title="Roles & permissions" description="Roles are specific to this organization. Start from a template or build your own.">
        <button className="primary" onClick={() => setEditing({ name: "", description: "", permissions: [], operationalRoles: [] })}><Plus size={15} /> New role</button>
      </PageHeader>
      <ErrorBox error={error || roles.error} />
      <Panel title="Roles">
        <DataTable
          rows={roles.data}
          columns={[
            { key: "name", label: "Role", render: (r) => <><strong>{r.name}</strong>{r.owner && <> <Badge tone="info">Owner</Badge></>}<br /><small>{r.description}</small></> },
            { key: "permissions", label: "Permissions", render: (r) => r.permissions.length },
            { key: "members", label: "Members" },
            {
              key: "actions",
              label: "",
              render: (r) =>
                !r.owner && (
                  <span className="row-actions">
                    <button onClick={() => setEditing(r)}>Edit</button>
                    {!r.members && <button disabled={busy} onClick={() => window.confirm(`Delete the role ${r.name}?`) && run(async () => { await send(`/org/roles/${r._id}`, "DELETE"); roles.reload(); })}>Delete</button>}
                  </span>
                ),
            },
          ]}
        />
      </Panel>
      {editing && (
        <Modal wide title={editing._id ? `Edit ${editing.name}` : "New role"} onClose={() => setEditing(null)}>
          <form
            className="modal-body"
            onSubmit={(e) => {
              e.preventDefault();
              run(async () => {
                const body = { name: editing.name, description: editing.description, permissions: editing.permissions, operationalRoles: editing.operationalRoles };
                await send(editing._id ? `/org/roles/${editing._id}` : "/org/roles", editing._id ? "PATCH" : "POST", body);
                setEditing(null);
                roles.reload();
              });
            }}
          >
            {!editing._id && (
              <Field label="Start from template">
                <select defaultValue="" onChange={(e) => { const t = catalog.data?.templates.find((x) => x.key === e.target.value); if (t) setEditing({ ...editing, name: editing.name || t.name, description: t.description, permissions: t.permissions, operationalRoles: t.operationalRoles || [] }); }}>
                  <option value="">Blank role</option>
                  {(catalog.data?.templates || []).filter((t) => !t.owner).map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}
                </select>
              </Field>
            )}
            <Field label="Name"><input required minLength={2} value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></Field>
            <Field label="Description"><input value={editing.description || ""} onChange={(e) => setEditing({ ...editing, description: e.target.value })} /></Field>
            <fieldset className="module-list">
              <legend>Operational roles</legend>
              {(catalog.data?.operationalRoles || []).map((r) => (
                <label key={r} className="check-row">
                  <input type="checkbox" checked={editing.operationalRoles?.includes(r)} onChange={(e) => setEditing({ ...editing, operationalRoles: e.target.checked ? [...(editing.operationalRoles || []), r] : editing.operationalRoles.filter((x) => x !== r) })} />
                  <span>{human(r)}</span>
                </label>
              ))}
            </fieldset>
            <div className="permission-groups">
              {groups.map(([resource, permissions]) => (
                <fieldset key={resource}>
                  <legend>{human(resource.replaceAll(".", " "))}</legend>
                  {permissions.map((p) => (
                    <label key={p} className="check-row">
                      <input type="checkbox" checked={editing.permissions.includes(p)} onChange={(e) => setEditing({ ...editing, permissions: e.target.checked ? [...editing.permissions, p] : editing.permissions.filter((x) => x !== p) })} />
                      <span>{human(p.slice(resource.length + 1))}</span>
                    </label>
                  ))}
                </fieldset>
              ))}
            </div>
            <button className="primary" disabled={busy}>Save role</button>
          </form>
        </Modal>
      )}
    </>
  );
}

export function Departments() {
  const user = useUser();
  const teams = useApi("/org/teams");
  const [name, setName] = useState("");
  const { busy, error, run } = useAction();
  const manage = can(user, P.members.manage);
  return (
    <>
      <PageHeader eyebrow="Team" title="Departments" description="Group members into teams. Workflow stages can be assigned to a team." />
      <ErrorBox error={error || teams.error} />
      <Panel title="Departments">
        <DataTable
          rows={teams.data}
          columns={[
            { key: "name", label: "Department" },
            { key: "description", label: "Description" },
            { key: "delete", label: "", render: (t) => manage && <button disabled={busy} onClick={() => window.confirm(`Delete ${t.name}? Members are kept.`) && run(async () => { await send(`/org/teams/${t._id}`, "DELETE"); teams.reload(); })}>Delete</button> },
          ]}
        />
        {manage && (
          <form className="form-grid inline" onSubmit={(e) => { e.preventDefault(); run(async () => { await send("/org/teams", "POST", { name }); setName(""); teams.reload(); }); }}>
            <Field label="Name"><input required minLength={2} value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <button disabled={busy}><Plus size={15} /> Add department</button>
          </form>
        )}
      </Panel>
    </>
  );
}

import { useState } from "react";
import { Plus } from "lucide-react";
import { useApi, date, human } from "../../api";
import { Badge, DataTable, ErrorBox, Field, Loading, Modal, PageHeader, Panel } from "../../components";
import { P, can, useUser } from "../../access";
import { useAction, send } from "./shared";

const ACTION_FIELDS = {
  WEBHOOK: [["url", "HTTPS URL", "url"]],
  TELEGRAM_MESSAGE: [["destinationId", "Telegram destination ID"], ["text", "Message ({event}, {orderNumber}, {status})"]],
  META_CONVERSION: [["milestone", "Tracking milestone (e.g. CONFIRMED)"]],
  ASSIGN_MEMBER: [["userId", "Member user ID"]],
  ORDER_NOTE: [["text", "Note"]],
};

// Trigger → conditions → predefined actions. No code is ever executed.
export function Automations() {
  const user = useUser();
  const manage = can(user, P.automations.manage);
  const list = useApi("/org/automations");
  const meta = useApi("/org/automations/meta");
  const runs = useApi("/org/automations/runs");
  const [editing, setEditing] = useState(null);
  const [secrets, setSecrets] = useState([]);
  const { busy, error, run } = useAction();
  if (list.loading && !list.data) return <Loading />;
  const save = (a) =>
    run(async () => {
      const body = {
        name: a.name,
        trigger: a.trigger,
        conditions: a.conditions.filter((c) => c.field),
        actions: a.actions.map((x) => ({ type: x.type, config: Object.fromEntries(Object.entries(x.config).filter(([, v]) => v !== "")) })),
        active: a.active,
      };
      const saved = await send(a._id ? `/org/automations/${a._id}` : "/org/automations", a._id ? "PATCH" : "POST", body);
      setSecrets(saved.secrets || []);
      setEditing(null);
      list.reload();
    });
  return (
    <>
      <PageHeader eyebrow="Settings" title="Automations" description="When something happens, check conditions, then run predefined actions. Each action runs once per event.">
        {manage && <button className="primary" onClick={() => setEditing({ name: "", trigger: "order.created", conditions: [], actions: [{ type: "ORDER_NOTE", config: { text: "" } }], active: true })}><Plus size={15} /> New automation</button>}
      </PageHeader>
      <ErrorBox error={error || list.error} />
      {secrets.length > 0 && (
        <div className="note" role="status">
          Webhook signing secret (shown once — store it in the receiving system):
          {secrets.map((s) => <code key={s.index} className="invite-link">{s.secret}</code>)}
          <small>Verify X-Signature: v1 = HMAC-SHA256(secret, "{"{t}"}.{"{body}"}").</small>
        </div>
      )}
      <Panel title="Automations">
        <DataTable
          rows={list.data}
          empty="No automations yet."
          columns={[
            { key: "name", label: "Automation", render: (a) => <><strong>{a.name}</strong><br /><small>{a.trigger}{a.conditions.length ? ` · ${a.conditions.length} condition(s)` : ""}</small></> },
            { key: "actions", label: "Actions", render: (a) => a.actions.map((x) => human(x.type)).join(" → ") },
            { key: "runs", label: "Runs", render: (a) => `${a.runs} ok · ${a.failures} failed` },
            { key: "lastRunAt", label: "Last run", render: (a) => date(a.lastRunAt, true) },
            { key: "active", label: "Status", render: (a) => <Badge>{a.active ? "ACTIVE" : "PAUSED"}</Badge> },
            {
              key: "edit",
              label: "",
              render: (a) =>
                manage && (
                  <span className="row-actions">
                    <button onClick={() => setEditing({ ...a, actions: a.actions.map((x) => ({ type: x.type, config: Object.fromEntries(Object.entries(x.config).filter(([k]) => !["hasSecret", "encryptedSecret"].includes(k))) })) })}>Edit</button>
                    <button disabled={busy} onClick={() => window.confirm(`Delete ${a.name}?`) && run(async () => { await send(`/org/automations/${a._id}`, "DELETE"); list.reload(); })}>Delete</button>
                  </span>
                ),
            },
          ]}
        />
      </Panel>
      <Panel title="Recent runs">
        <DataTable rows={runs.data} empty="No runs yet." columns={[{ key: "createdAt", label: "When", render: (r) => date(r.createdAt, true) }, { key: "action", label: "Action", render: (r) => human(r.action) }, { key: "status", label: "Result", render: (r) => <Badge>{r.status}</Badge> }, { key: "detail", label: "Detail" }]} />
      </Panel>
      {editing && (
        <Modal wide title={editing._id ? `Edit ${editing.name}` : "New automation"} onClose={() => setEditing(null)}>
          <form className="modal-body" onSubmit={(e) => { e.preventDefault(); save(editing); }}>
            <div className="form-grid">
              <Field label="Name"><input required minLength={2} value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></Field>
              <Field label="When">
                <select value={editing.trigger} onChange={(e) => setEditing({ ...editing, trigger: e.target.value })}>
                  {(meta.data?.triggers || []).map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </Field>
              <label className="check-row"><input type="checkbox" checked={editing.active} onChange={(e) => setEditing({ ...editing, active: e.target.checked })} /><span>Active</span></label>
            </div>
            <h3>Only if</h3>
            {editing.conditions.map((c, i) => (
              <div key={i} className="form-grid inline">
                <Field label="Field" hint="e.g. order.acquisition.channel or event.source"><input value={c.field} onChange={(e) => setEditing({ ...editing, conditions: editing.conditions.map((x, j) => (j === i ? { ...x, field: e.target.value } : x)) })} /></Field>
                <Field label="Operator">
                  <select value={c.operator} onChange={(e) => setEditing({ ...editing, conditions: editing.conditions.map((x, j) => (j === i ? { ...x, operator: e.target.value } : x)) })}>
                    {(meta.data?.operators || []).map((o) => <option key={o} value={o}>{o}</option>)}
                  </select>
                </Field>
                <Field label="Value"><input value={c.value ?? ""} onChange={(e) => setEditing({ ...editing, conditions: editing.conditions.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} /></Field>
                <button type="button" onClick={() => setEditing({ ...editing, conditions: editing.conditions.filter((_, j) => j !== i) })}>Remove</button>
              </div>
            ))}
            <button type="button" onClick={() => setEditing({ ...editing, conditions: [...editing.conditions, { field: "", operator: "eq", value: "" }] })}><Plus size={14} /> Add condition</button>
            <h3>Then</h3>
            {editing.actions.map((a, i) => (
              <div key={i} className="form-grid inline">
                <Field label="Action">
                  <select value={a.type} onChange={(e) => setEditing({ ...editing, actions: editing.actions.map((x, j) => (j === i ? { type: e.target.value, config: {} } : x)) })}>
                    {Object.keys(ACTION_FIELDS).map((t) => <option key={t} value={t}>{human(t)}</option>)}
                  </select>
                </Field>
                {ACTION_FIELDS[a.type].map(([key, label, type]) => (
                  <Field key={key} label={label}><input type={type || "text"} value={a.config[key] || ""} onChange={(e) => setEditing({ ...editing, actions: editing.actions.map((x, j) => (j === i ? { ...x, config: { ...x.config, [key]: e.target.value } } : x)) })} /></Field>
                ))}
                {editing.actions.length > 1 && <button type="button" onClick={() => setEditing({ ...editing, actions: editing.actions.filter((_, j) => j !== i) })}>Remove</button>}
              </div>
            ))}
            <button type="button" onClick={() => setEditing({ ...editing, actions: [...editing.actions, { type: "ORDER_NOTE", config: {} }] })}><Plus size={14} /> Add action</button>
            <button className="primary" disabled={busy}>Save automation</button>
          </form>
        </Modal>
      )}
    </>
  );
}

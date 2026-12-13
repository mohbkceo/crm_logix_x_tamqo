import { useState } from "react";
import { Link } from "react-router-dom";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useApi, date, human, money } from "../../api";
import { Badge, DataTable, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Panel } from "../../components";
import { P, can, useUser } from "../../access";
import { MILESTONES, PRODUCT_TYPES } from "../../../../shared/workflows.js";
import { useAction, send } from "./shared";

// Workflow definitions: a simple stage list per workflow. Saving creates a
// new version; orders keep the version they started on.
export function WorkflowDefinitions() {
  const user = useUser();
  const manage = can(user, P.workflows.manage);
  const workflows = useApi("/org/workflows");
  const templates = useApi("/org/workflows/templates");
  const [editing, setEditing] = useState(null);
  const [history, setHistory] = useState(null);
  const { busy, error, run } = useAction();
  if (workflows.loading && !workflows.data) return <Loading />;
  const installed = new Set((workflows.data || []).map((w) => w.key));
  const available = (templates.data || []).filter((t) => !installed.has(t.key));
  return (
    <>
      <PageHeader eyebrow="Settings" title="Workflows" description="The stages your orders go through. Each stage maps to a standard milestone so reports and integrations stay consistent.">
        {manage && <button className="primary" onClick={() => setEditing({ isNew: true, key: "", name: "", description: "", productTypes: [], stages: [{ key: "new", name: "New order", milestone: "NEW" }, { key: "done", name: "Completed", milestone: "COMPLETED" }] })}><Plus size={15} /> New workflow</button>}
      </PageHeader>
      <ErrorBox error={error || workflows.error} />
      <Panel title="Active workflows">
        <DataTable
          rows={workflows.data}
          empty="No workflows yet. Install a template below."
          columns={[
            { key: "name", label: "Workflow", render: (w) => <><strong>{w.name}</strong><br /><small>{w.description}</small></> },
            { key: "stages", label: "Stages", render: (w) => w.stages.map((s) => s.name).join(" → ") },
            { key: "productTypes", label: "Applies to", render: (w) => w.productTypes.map(human).join(", ") || "All products" },
            { key: "version", label: "Version", render: (w) => <button className="text-link" onClick={() => setHistory(w.key)}>v{w.version}</button> },
            { key: "edit", label: "", render: (w) => manage && <button onClick={() => setEditing({ ...w, isNew: false })}>Edit</button> },
          ]}
        />
      </Panel>
      {manage && available.length > 0 && (
        <Panel title="Templates">
          <ul className="module-grid">
            {available.map((t) => (
              <li key={t.key}>
                <strong>{t.name}</strong>
                <small>{t.stages.map((s) => s.name).join(" → ")}</small>
                <button disabled={busy} onClick={() => run(async () => { await send("/org/workflows/install", "POST", { templates: [t.key] }); workflows.reload(); })}>Install</button>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {history && <Versions workflowKey={history} onClose={() => setHistory(null)} />}
      {editing && (
        <WorkflowEditor
          initial={editing}
          busy={busy}
          onClose={() => setEditing(null)}
          onSave={(definition) =>
            run(async () => {
              const { key, isNew, ...rest } = definition;
              const body = { name: rest.name, description: rest.description, productTypes: rest.productTypes, stages: rest.stages.map(cleanStage) };
              if (isNew) await send("/org/workflows", "POST", { key, definition: body });
              else await send(`/org/workflows/${key}`, "PUT", body);
              setEditing(null);
              workflows.reload();
            })
          }
        />
      )}
    </>
  );
}

const cleanStage = (s) =>
  Object.fromEntries(
    Object.entries({
      key: s.key,
      name: s.name,
      milestone: s.milestone,
      operationalRoles: s.operationalRoles,
      roleKeys: s.roleKeys,
      requiredFields: s.requiredFields?.filter(Boolean),
      requiresProof: s.requiresProof,
      requiresApproval: s.requiresApproval,
      requiresAssignee: s.requiresAssignee,
      deadlineHours: s.deadlineHours ? Number(s.deadlineHours) : undefined,
      transitions: s.transitions,
      legacyStage: s.legacyStage,
    }).filter(([, v]) => v !== undefined && v !== null && !(Array.isArray(v) && !v.length)),
  );

function Versions({ workflowKey, onClose }) {
  const { data } = useApi(`/org/workflows/${workflowKey}/versions`);
  return (
    <Modal title="Versions" onClose={onClose}>
      <div className="modal-body">
        <DataTable rows={data} columns={[{ key: "version", label: "Version" }, { key: "createdAt", label: "Saved", render: (v) => date(v.createdAt, true) }, { key: "current", label: "", render: (v) => v.current && <Badge>CURRENT</Badge> }, { key: "stages", label: "Stages", render: (v) => v.stages.map((s) => s.name).join(" → ") }]} />
      </div>
    </Modal>
  );
}

function WorkflowEditor({ initial, onSave, onClose, busy }) {
  const [w, setW] = useState(initial);
  const setStage = (i, patch) => setW({ ...w, stages: w.stages.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const move = (i, d) => {
    const stages = [...w.stages];
    [stages[i], stages[i + d]] = [stages[i + d], stages[i]];
    setW({ ...w, stages });
  };
  return (
    <Modal wide title={w.isNew ? "New workflow" : `Edit ${w.name} (saves version ${w.version + 1})`} onClose={onClose}>
      <form className="modal-body" onSubmit={(e) => { e.preventDefault(); onSave(w); }}>
        <div className="form-grid">
          {w.isNew && <Field label="Key" hint="Lowercase letters, digits and underscores."><input required pattern="[a-z][a-z0-9_]{1,39}" value={w.key} onChange={(e) => setW({ ...w, key: e.target.value })} /></Field>}
          <Field label="Name"><input required minLength={2} value={w.name} onChange={(e) => setW({ ...w, name: e.target.value })} /></Field>
          <Field label="Description"><input value={w.description || ""} onChange={(e) => setW({ ...w, description: e.target.value })} /></Field>
        </div>
        <fieldset className="module-list">
          <legend>Applies to product types (none: all)</legend>
          {PRODUCT_TYPES.map((t) => (
            <label key={t} className="check-row">
              <input type="checkbox" checked={w.productTypes.includes(t)} onChange={(e) => setW({ ...w, productTypes: e.target.checked ? [...w.productTypes, t] : w.productTypes.filter((x) => x !== t) })} />
              <span>{human(t)}</span>
            </label>
          ))}
        </fieldset>
        <h3>Stages</h3>
        <ol className="stage-list">
          {w.stages.map((s, i) => (
            <li key={i} className="stage-row">
              <input aria-label="Stage name" required value={s.name} onChange={(e) => setStage(i, { name: e.target.value })} />
              <input aria-label="Stage key" required pattern="[a-z][a-z0-9_]{1,39}" value={s.key} onChange={(e) => setStage(i, { key: e.target.value })} />
              <select aria-label="Milestone" value={s.milestone} disabled={i === 0} onChange={(e) => setStage(i, { milestone: e.target.value })}>
                {MILESTONES.map((m) => <option key={m} value={m}>{human(m)}</option>)}
              </select>
              <input aria-label="Required fields" placeholder="Required fields (comma separated)" value={(s.requiredFields || []).join(",")} onChange={(e) => setStage(i, { requiredFields: e.target.value.split(",").map((x) => x.trim()) })} />
              <input aria-label="Deadline hours" type="number" min={1} placeholder="Deadline (h)" value={s.deadlineHours || ""} onChange={(e) => setStage(i, { deadlineHours: e.target.value })} />
              <label className="check-row"><input type="checkbox" checked={Boolean(s.requiresProof)} onChange={(e) => setStage(i, { requiresProof: e.target.checked })} /><span>Proof</span></label>
              <label className="check-row"><input type="checkbox" checked={Boolean(s.requiresApproval)} onChange={(e) => setStage(i, { requiresApproval: e.target.checked })} /><span>Approval</span></label>
              <label className="check-row"><input type="checkbox" checked={Boolean(s.requiresAssignee)} onChange={(e) => setStage(i, { requiresAssignee: e.target.checked })} /><span>Assignee</span></label>
              <span className="row-actions">
                <button type="button" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp size={14} /></button>
                <button type="button" aria-label="Move down" disabled={i === w.stages.length - 1} onClick={() => move(i, 1)}><ArrowDown size={14} /></button>
                <button type="button" aria-label="Remove stage" disabled={w.stages.length <= 2 || i === 0} onClick={() => setW({ ...w, stages: w.stages.filter((_, j) => j !== i) })}><Trash2 size={14} /></button>
              </span>
            </li>
          ))}
        </ol>
        <button type="button" onClick={() => setW({ ...w, stages: [...w.stages, { key: `stage_${w.stages.length + 1}`, name: "New stage", milestone: "IN_PROGRESS" }] })}><Plus size={15} /> Add stage</button>
        <button className="primary" disabled={busy}>Save workflow</button>
      </form>
    </Modal>
  );
}

// Operations board: orders grouped by their current workflow stage.
export function WorkflowBoard() {
  const workflows = useApi("/org/workflows");
  const orders = useApi("/orders?limit=100");
  const [selected, setSelected] = useState("");
  if ((workflows.loading && !workflows.data) || (orders.loading && !orders.data)) return <Loading />;
  const list = workflows.data || [];
  const current = list.find((w) => w.key === selected) || list[0];
  const rows = (orders.data?.items || []).filter((o) => o.workflow?.key === current?.key);
  return (
    <>
      <PageHeader eyebrow="Operations" title="Workflows" description="Orders by stage. Open an order to move it forward.">
        {list.length > 1 && (
          <select aria-label="Workflow" value={current?.key} onChange={(e) => setSelected(e.target.value)}>
            {list.map((w) => <option key={w.key} value={w.key}>{w.name}</option>)}
          </select>
        )}
      </PageHeader>
      <ErrorBox error={workflows.error || orders.error} />
      {!current ? (
        <Empty title="No workflow configured" text="Install a workflow template in Settings → Workflows." />
      ) : (
        <div className="workflow-board">
          {[...current.stages, { key: "cancelled", name: "Cancelled" }].map((stage) => {
            const inStage = rows.filter((o) => o.workflow.stage === stage.key);
            return (
              <section key={stage.key} className="workflow-column" aria-label={stage.name}>
                <header>
                  <strong>{stage.name}</strong>
                  <Badge tone="info">{String(inStage.length)}</Badge>
                </header>
                {inStage.map((o) => (
                  <Link key={o._id} className="workflow-card" to={`/commercial/orders/${o._id}`}>
                    <strong>{o.orderNumber}</strong>
                    <span>{o.customer?.name}</span>
                    <small>{money(o.totalOrderValue)} · {date(o.workflow.stageEnteredAt, true)}</small>
                    {o.workflow.dueAt && new Date(o.workflow.dueAt) < new Date() && <Badge tone="danger">Overdue</Badge>}
                  </Link>
                ))}
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}

// Shown on an order that runs on a configurable workflow.
export function OrderWorkflowPanel({ orderId, onChanged }) {
  const state = useApi(`/org/workflows/orders/${orderId}`);
  const [target, setTarget] = useState(null);
  const [form, setForm] = useState({ note: "", proof: "", fields: {} });
  const { busy, error, run } = useAction();
  if (state.loading && !state.data) return null;
  if (!state.data) return null;
  const { definition, state: current, allowed, revision } = state.data;
  const stageOf = (key) => definition.stages.find((s) => s.key === key) || { key, name: human(key), milestone: "CANCELLED" };
  const to = target && stageOf(target);
  return (
    <Panel title="Workflow" subtitle={`${definition.name} · version ${current.version}`}>
      <ErrorBox error={error} />
      <ol className="workflow-progress">
        {definition.stages.map((s) => (
          <li key={s.key} className={s.key === current.stage ? "active" : current.history?.some((h) => h.to === s.key) ? "done" : ""}>{s.name}</li>
        ))}
      </ol>
      <p>
        Current stage: <strong>{stageOf(current.stage).name}</strong> since {date(current.stageEnteredAt, true)}
        {current.assignee?.name && <> · assigned to {current.assignee.name}</>}
        {current.dueAt && <> · due {date(current.dueAt, true)}</>}
      </p>
      <div className="row-actions">
        {allowed.filter((key) => key !== "cancelled").map((key) => (
          <button key={key} className={key === "cancelled" ? "" : "primary"} disabled={busy} onClick={() => { setTarget(key); setForm({ note: "", proof: "", fields: {} }); }}>
            {key === "cancelled" ? "Cancel order" : `Move to ${stageOf(key).name}`}
          </button>
        ))}
      </div>
      {to && (
        <form
          className="form-grid"
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => {
              await send(`/org/workflows/orders/${orderId}/transition`, "POST", {
                to: to.key,
                revision,
                ...(form.note ? { note: form.note } : {}),
                ...(form.proof ? { proof: form.proof } : {}),
                ...(Object.keys(form.fields).length ? { fields: form.fields } : {}),
              });
              setTarget(null);
              state.reload();
              onChanged?.();
            });
          }}
        >
          {(to.requiredFields || []).map((f) => (
            <Field key={f} label={human(f)}><input required value={form.fields[f] || ""} onChange={(e) => setForm({ ...form, fields: { ...form.fields, [f]: e.target.value } })} /></Field>
          ))}
          {to.requiresProof && <Field label="Proof or attachment link"><input required value={form.proof} onChange={(e) => setForm({ ...form, proof: e.target.value })} /></Field>}
          <Field label="Note"><input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
          <button className="primary" disabled={busy}>Confirm: {to.name}</button>
          <button type="button" onClick={() => setTarget(null)}>Back</button>
        </form>
      )}
      {current.history?.length > 0 && (
        <details>
          <summary>History</summary>
          <ul className="timeline">
            {[...current.history].reverse().map((h, i) => (
              <li key={i}>{date(h.at, true)} · {h.from ? `${stageOf(h.from).name} → ` : ""}{stageOf(h.to).name}{h.actor?.name ? ` · ${h.actor.name}` : ""}{h.note ? ` · ${h.note}` : ""}</li>
            ))}
          </ul>
        </details>
      )}
    </Panel>
  );
}

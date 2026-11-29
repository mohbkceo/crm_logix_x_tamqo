import { P, Can, can, useUser } from "../access";
import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Plus,
  Pencil,
  ArrowUp,
  ArrowDown,
  Check,
  ShieldCheck,
  RefreshCw,
} from "lucide-react";
import { api, useApi, useConfig, money, human } from "../api";
import {
  PageHeader,
  Panel,
  DataTable,
  ErrorBox,
  Field,
  Modal,
  Badge,
} from "../components";
import { useBusiness } from "../app/providers/BusinessContext";
const resources = [
  ["plans", "Tamqo plans"],
  ["products", "Logix products"],
  ["sources", "Order sources"],
  ["wilayas", "Wilayas & shipping"],
  ["expense-categories", "Expense categories"],
  ["delivery", "Delivery integration"],
];
export function Settings({ mode = "general" }) {
  const user = useUser();
  const { business, options } = useBusiness();
  const [search, setSearch] = useSearchParams();
  const resourcePermissions = {
    plans: P.tamqoPlans.manage,
    products: P.logixProducts.manage,
    sources: P.sources.manage,
    wilayas: P.wilayas.manage,
    "expense-categories": P.settings.manage,
    delivery: P.deliveryAgencies.view,
  };
  const readPermissions = {
    plans: P.tamqoPlans.view,
    products: P.logixProducts.view,
    sources: P.sources.view,
    wilayas: P.wilayas.view,
  };
  const tabs = resources.filter(([key]) => (mode === "general" ? ["sources", "wilayas", "expense-categories"].includes(key) : key === mode)
    && (can(user, resourcePermissions[key]) || can(user, readPermissions[key])));
  const config = useConfig(),
    delivery = useApi(mode === "delivery" ? "/delivery/status" : null),
    [selected, setTab] = useState(null),
    [editing, setEditing] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [message, setMessage] = useState("");
  const [tab, label] = tabs.find(([key]) => key === selected) || tabs[0] || [];
  const id = search.get("id");
  const rows = (config.data?.[tab] || []).filter((row) => (!id || row._id === id) &&
    (tab !== "expense-categories" || business === "ALL" || row.business === business));
  const canManage = can(user, resourcePermissions[tab]);
  const canReorder = canManage && !id && tab !== "wilayas" &&
    (tab !== "expense-categories" || (user.role === "SUPER_ADMIN" && business === "ALL"));
  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api(`/config/${tab}${editing._id ? "/" + editing._id : ""}`, {
        method: editing._id ? "PATCH" : "POST",
        body: editing,
      });
      setEditing(null);
      config.reload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function update(row, values) {
    setBusy(true);
    setError("");
    try {
      await api(`/config/${tab}/${row._id}`, { method: "PATCH", body: values });
      config.reload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function reorder(index, delta) {
    const other = rows[index + delta];
    if (!other) return;
    setBusy(true);
    setError("");
    try {
      const reordered = [...rows];
      [reordered[index], reordered[index + delta]] = [
        reordered[index + delta],
        reordered[index],
      ];
      await api(`/config/${tab}/reorder`, {
        method: "POST",
        body: { ids: reordered.map((r) => r._id) },
      });
      config.reload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  function create() {
    setError("");
    setEditing({
      name: "",
      active: true,
      sortOrder: rows.length,
      ...(tab === "plans"
        ? { price: 0, durationDays: 30 }
        : tab === "products"
          ? { price: 0 }
          : tab === "sources"
            ? { isDefault: false }
            : tab === "wilayas"
              ? { agencyId: "", homeShippingPrice: 0, deskShippingPrice: 0 }
              : { business: business === "ALL" ? options[1] : business }),
    });
  }
  async function test(path) {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const result = await api("/delivery/" + path, { method: "POST" });
      setMessage(
        result.message ||
          `Synchronized ${result.synced} shipments; ${result.errors} errors.`,
      );
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {mode !== "delivery" && <PageHeader title={mode === "general" ? "General settings" : mode === "plans" ? "Subscription Plans" : "Products"} />}
      {tabs.length > 1 && <div className="tabs erp-tabs">
        {tabs.map(([key, label]) => (
            <button
              key={key}
              className={key === tab ? "active" : ""}
              onClick={() => {
                setTab(key);
                setError("");
                setMessage("");
                setEditing(null);
              }}
            >
              {label}
            </button>
          ))}
      </div>}
      {id && <div className="list-toolbar"><button onClick={() => setSearch((current) => {
        const next = new URLSearchParams(current); next.delete("id"); return next;
      })}>Show all records</button></div>}
      <ErrorBox error={error} />
      {message && (
        <div className="success">
          <Check size={17} />
          {message}
        </div>
      )}
      {tab !== "delivery" ? (
        <Panel
          title={label}
          subtitle={
            tab === "sources"
              ? "Exactly one active source is the default for new orders."
              : "Changes apply to new orders. Existing order snapshots stay intact."
          }
          action={
            <Can permission={tab === "expense-categories" && options.length < 2 ? [] : resourcePermissions[tab]}>
              <button className="primary" onClick={create}>
                <Plus size={15} />
                Add{" "}
                {tab === "plans"
                  ? "plan"
                  : tab === "products"
                    ? "product"
                    : tab === "sources"
                      ? "source"
                      : tab === "wilayas"
                        ? "Wilaya"
                        : "category"}
              </button>
            </Can>
          }
        >
          <DataTable
            rows={rows}
            columns={[
              { key: "name", label: "Name", render: (r) => <b>{r.name}</b> },
              ...(["plans", "products"].includes(tab)
                ? [
                    {
                      key: "price",
                      label: "Price",
                      render: (r) => money(r.price),
                    },
                  ]
                : []),
              ...(tab === "plans"
                ? [
                    {
                      key: "durationDays",
                      label: "Duration",
                      render: (r) => `${r.durationDays} days`,
                    },
                  ]
                : []),
              ...(tab === "sources"
                ? [
                    {
                      key: "isDefault",
                      label: "Default source",
                      render: (r) =>
                        r.isDefault ? (
                          <Badge tone="delivered">Default</Badge>
                        ) : (
                          canManage ? <button
                            disabled={busy || !r.active}
                            onClick={() => update(r, { isDefault: true })}
                          >
                            Make default
                          </button> : "—"
                        ),
                    },
                  ]
                : []),
              ...(tab === "wilayas"
                ? [
                    { key: "agencyId", label: "Agency ID" },
                    {
                      key: "homeShippingPrice",
                      label: "Home shipping",
                      render: (r) => money(r.homeShippingPrice),
                    },
                    {
                      key: "deskShippingPrice",
                      label: "Stop desk shipping",
                      render: (r) => money(r.deskShippingPrice),
                    },
                  ]
                : []),
              ...(tab === "expense-categories"
                ? [
                    {
                      key: "business",
                      label: "Business",
                      render: (r) => <Badge>{r.business}</Badge>,
                    },
                  ]
                : []),
              {
                key: "active",
                label: "Status",
                render: (r) => (
                  <Badge tone={r.active ? "delivered" : "cancelled"}>
                    {r.active ? "Active" : "Disabled"}
                  </Badge>
                ),
              },
              ...(canManage ? [{
                key: "actions",
                label: "Manage",
                render: (r) => (
                  <div className="row-actions">
                    {canReorder && (
                      <>
                        <button
                          disabled={busy || rows.indexOf(r) === 0}
                          className="icon-button"
                          title="Move up"
                          onClick={() => reorder(rows.indexOf(r), -1)}
                        >
                          <ArrowUp size={14} />
                        </button>
                        <button
                          disabled={busy || rows.indexOf(r) === rows.length - 1}
                          className="icon-button"
                          title="Move down"
                          onClick={() => reorder(rows.indexOf(r), 1)}
                        >
                          <ArrowDown size={14} />
                        </button>
                      </>
                    )}
                    <button
                      className="icon-button"
                      title="Edit configuration"
                      onClick={() => {
                        setError("");
                        setEditing({ ...r });
                      }}
                    >
                      <Pencil size={15} />
                    </button>
                    <button
                      disabled={busy || r.isDefault}
                      onClick={() => update(r, { active: !r.active })}
                    >
                      {r.active ? "Disable" : "Enable"}
                    </button>
                  </div>
                ),
              }] : []),
            ]}
          />
        </Panel>
      ) : (
        <Panel
          title="ABEX delivery"
          subtitle="Delivery requests run securely through your server."
          action={<ShieldCheck size={20} />}
        >
          <div className="detail-body">
            <div className="integration-status">
              <span>{delivery.data?.provider === "PROCOLIS" ? "Procolis credentials" : "ABEX TMS credentials"}</span>
              <Badge
                tone={
                  delivery.data?.configured ? "delivered" : "failed_delivery"
                }
              >
                {delivery.data?.configured ? "Configured" : "Not configured"}
              </Badge>
            </div>
            <div className="integration-status">
              <span>Provider status mapping</span>
              <Badge>
                {delivery.data?.statusMappingConfigured
                  ? "Configured"
                  : "Unverified"}
              </Badge>
            </div>
            <p>
              Manage credentials in Delivery agencies. Use the connection test
              to verify courier access.
            </p>
            {delivery.data?.provider === "ABEX" && (
              <div className="integration-status">
                <span>ABEX parcel writes</span>
                <Badge>{delivery.data.writesEnabled ? "Enabled" : "Paused"}</Badge>
              </div>
            )}
            <ErrorBox error={delivery.error} />
            <div className="row-actions">
              {user.role === "SUPER_ADMIN" && <Can permission={P.deliveryAgencies.testConnection}><button
                disabled={busy || !delivery.data?.configured}
                onClick={() => test("test")}
              >
                <ShieldCheck size={15} />
                Test connection
              </button></Can>}
              <Can permission={P.deliverySync.run}>
                <button
                  disabled={busy}
                  onClick={() => test("sync")}
                >
                  <RefreshCw size={15} />
                  Sync active shipments
                </button>
              </Can>
            </div>
          </div>
        </Panel>
      )}
      {editing && (
        <Modal
          title={`${editing._id ? "Edit" : "Add"} ${label.toLowerCase()}`}
          onClose={() => setEditing(null)}
        >
          <form className="modal-body" onSubmit={save}>
            <ErrorBox error={error} />
            <Field label="Name">
              <input
                required
                maxLength={100}
                value={editing.name}
                onChange={(e) =>
                  setEditing({ ...editing, name: e.target.value })
                }
              />
            </Field>
            {["price", "durationDays", "homeShippingPrice", "deskShippingPrice"]
              .filter((key) => key in editing)
              .map((key) => (
                <Field
                  label={
                    human(key.replace(/([A-Z])/g, " $1")) +
                    (key === "durationDays" ? "" : " (DA)")
                  }
                  key={key}
                >
                  <input
                    type="number"
                    min={key === "durationDays" ? 1 : 0}
                    step={key === "durationDays" ? 1 : 0.01}
                    required
                    value={editing[key]}
                    onChange={(e) =>
                      setEditing({ ...editing, [key]: Number(e.target.value) })
                    }
                  />
                </Field>
              ))}
            {tab === "wilayas" && (
              <Field label="Delivery agency Wilaya ID">
                <input
                  required
                  pattern="[0-9]{1,3}"
                  value={editing.agencyId}
                  onChange={(e) =>
                    setEditing({ ...editing, agencyId: e.target.value })
                  }
                />
              </Field>
            )}
            {tab === "expense-categories" && (
              <Field label="Business">
                <select
                  value={editing.business}
                  onChange={(e) =>
                    setEditing({ ...editing, business: e.target.value })
                  }
                >
                  {options.filter((option) => option !== "ALL" && (business === "ALL" || option === business)).map((option) => <option key={option}>{option}</option>)}
                </select>
              </Field>
            )}
            <label className="checkbox-field">
              <input
                type="checkbox"
                checked={editing.active}
                onChange={(e) =>
                  setEditing({ ...editing, active: e.target.checked })
                }
              />
              Active
            </label>
            {tab === "sources" && (
              <label className="checkbox-field">
                <input
                  type="checkbox"
                  checked={editing.isDefault}
                  onChange={(e) =>
                    setEditing({ ...editing, isDefault: e.target.checked })
                  }
                />
                Default source
              </label>
            )}
            <div className="modal-actions">
              <button type="button" onClick={() => setEditing(null)}>
                Cancel
              </button>
              <button className="primary" disabled={busy}>
                {busy ? "Saving…" : "Save changes"}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

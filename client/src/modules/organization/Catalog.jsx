import { useState } from "react";
import { Plus } from "lucide-react";
import { useApi, money, human } from "../../api";
import { Badge, DataTable, ErrorBox, Field, Loading, Modal, PageHeader, Panel } from "../../components";
import { P, can, useUser } from "../../access";
import { useOrganization } from "../../app/providers/OrganizationContext";
import { PRODUCT_TYPES } from "../../../../shared/workflows.js";
import { useAction, send } from "./shared";

const blank = (brandCode) => ({ brandCode, name: "", description: "", productType: "PHYSICAL", sku: "", price: "", costPrice: "", subscription: { durationDays: 30, renewable: true }, inventory: { tracked: false, quantity: 0 }, active: true });

// Universal catalog: physical, customized, digital, service, subscription
// and bundle items. Fields adapt to the product type. Legacy Logix products
// and Tamqo plans are listed here and edited in their own pages.
export function CatalogItems() {
  const user = useUser();
  const { organization } = useOrganization();
  const manage = can(user, P.catalog.manage);
  const items = useApi(`/org/catalog${manage ? "?includeInactive=true" : ""}`);
  const [editing, setEditing] = useState(null);
  const [type, setType] = useState("");
  const { busy, error, run } = useAction();
  if (items.loading && !items.data) return <Loading />;
  const brands = organization.brands.filter((b) => b.active);
  const rows = (items.data || []).filter((i) => !type || i.productType === type);
  const save = (item) =>
    run(async () => {
      const t = item.productType;
      const body = {
        ...(item._id ? {} : { brandCode: item.brandCode, productType: t }),
        name: item.name,
        description: item.description || undefined,
        sku: item.sku || undefined,
        price: Number(item.price),
        ...(item.costPrice !== "" && item.costPrice != null ? { costPrice: Number(item.costPrice) } : {}),
        ...(t === "SUBSCRIPTION" ? {
          subscription: { durationDays: Number(item.subscription.durationDays), renewable: Boolean(item.subscription.renewable) },
          fulfillment: { requiresShipping: Boolean(item.fulfillment?.requiresShipping) },
        } : {}),
        ...(["PHYSICAL", "CUSTOMIZED"].includes(t) ? { inventory: { tracked: Boolean(item.inventory?.tracked), quantity: Number(item.inventory?.quantity || 0) } } : {}),
        active: item.active,
      };
      await send(item._id ? `/org/catalog/${item._id}` : "/org/catalog", item._id ? "PATCH" : "POST", body);
      setEditing(null);
      items.reload();
    });
  return (
    <>
      <PageHeader title="Products & services" description="Price changes apply to new orders only; existing orders keep their own snapshot.">
        <select aria-label="Product type" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">All types</option>
          {PRODUCT_TYPES.map((t) => <option key={t} value={t}>{human(t)}</option>)}
        </select>
        {manage && brands.length > 0 && <button className="primary" onClick={() => setEditing(blank(brands[0].code))}><Plus size={15} /> Add item</button>}
      </PageHeader>
      <ErrorBox error={error || items.error} />
      <Panel title="Catalog">
        <DataTable
          rows={rows}
          columns={[
            { key: "name", label: "Item", render: (i) => <><strong>{i.name}</strong>{i.legacy && <> <Badge tone="info">Legacy</Badge></>}<br /><small>{i.sku || ""}</small></> },
            { key: "brandCode", label: "Brand", render: (i) => organization.brands.find((b) => b.code === i.brandCode)?.name || i.brandCode },
            { key: "productType", label: "Type", render: (i) => human(i.productType) },
            { key: "price", label: "Price", render: (i) => money(i.price) },
            { key: "costPrice", label: "Cost", render: (i) => (i.costPrice != null ? money(i.costPrice) : "—") },
            { key: "fulfillment", label: "Fulfillment", render: (i) => [i.fulfillment?.requiresShipping ? "Ships" : "No shipping", i.fulfillment?.requiresProduction && "Production", i.subscription && `${i.subscription.durationDays} days`].filter(Boolean).join(" · ") },
            { key: "active", label: "Status", render: (i) => <Badge>{i.active ? "ACTIVE" : "INACTIVE"}</Badge> },
            { key: "edit", label: "", render: (i) => manage && !i.legacy && <button onClick={() => setEditing({ ...i, costPrice: i.costPrice ?? "", sku: i.sku || "", subscription: i.subscription || { durationDays: 30, renewable: true }, inventory: i.inventory || { tracked: false } })}>Edit</button> },
          ]}
        />
      </Panel>
      {editing && (
        <Modal title={editing._id ? `Edit ${editing.name}` : "New catalog item"} onClose={() => setEditing(null)}>
          <form className="modal-body" onSubmit={(e) => { e.preventDefault(); save(editing); }}>
            {!editing._id && (
              <div className="form-grid">
                <Field label="Brand">
                  <select value={editing.brandCode} onChange={(e) => setEditing({ ...editing, brandCode: e.target.value })}>
                    {brands.map((b) => <option key={b.code} value={b.code}>{b.name}</option>)}
                  </select>
                </Field>
                <Field label="Type" hint="Cannot change later.">
                  <select value={editing.productType} onChange={(e) => setEditing({ ...editing, productType: e.target.value })}>
                    {PRODUCT_TYPES.filter((t) => t !== "BUNDLE").map((t) => <option key={t} value={t}>{human(t)}</option>)}
                  </select>
                </Field>
              </div>
            )}
            <Field label="Name"><input required value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></Field>
            <Field label="Description"><textarea value={editing.description || ""} onChange={(e) => setEditing({ ...editing, description: e.target.value })} /></Field>
            <div className="form-grid">
              <Field label="SKU"><input value={editing.sku} onChange={(e) => setEditing({ ...editing, sku: e.target.value })} /></Field>
              <Field label={`Price (${organization.currency})`}><input required type="number" min={0} step="0.01" value={editing.price} onChange={(e) => setEditing({ ...editing, price: e.target.value })} /></Field>
              <Field label="Cost" hint="Used for margin reports."><input type="number" min={0} step="0.01" value={editing.costPrice} onChange={(e) => setEditing({ ...editing, costPrice: e.target.value })} /></Field>
            </div>
            {editing.productType === "SUBSCRIPTION" && (
              <div className="form-grid">
                <Field label="Duration (days)"><input required type="number" min={1} value={editing.subscription.durationDays} onChange={(e) => setEditing({ ...editing, subscription: { ...editing.subscription, durationDays: e.target.value } })} /></Field>
                <label className="check-row"><input type="checkbox" checked={editing.subscription.renewable} onChange={(e) => setEditing({ ...editing, subscription: { ...editing.subscription, renewable: e.target.checked } })} /><span>Renewable</span></label>
              </div>
            )}
            {["PHYSICAL", "CUSTOMIZED"].includes(editing.productType) && (
              <div className="form-grid">
                <label className="check-row"><input type="checkbox" checked={Boolean(editing.inventory?.tracked)} onChange={(e) => setEditing({ ...editing, inventory: { ...editing.inventory, tracked: e.target.checked } })} /><span>Track stock</span></label>
                {editing.inventory?.tracked && <Field label="Quantity in stock"><input type="number" value={editing.inventory.quantity || 0} onChange={(e) => setEditing({ ...editing, inventory: { ...editing.inventory, quantity: e.target.value } })} /></Field>}
              </div>
            )}
            {editing.productType === "SUBSCRIPTION" && (
              <label className="check-row">
                <input type="checkbox" checked={Boolean(editing.fulfillment?.requiresShipping)}
                  onChange={(e) => setEditing({ ...editing, fulfillment: { ...editing.fulfillment, requiresShipping: e.target.checked } })} />
                <span>Ship a physical item with this subscription <small className="muted">For example, an activation card. External pages can override this default.</small></span>
              </label>
            )}
            {["DIGITAL", "SERVICE"].includes(editing.productType) && <p className="note">No shipping address or courier is required for this item.</p>}
            <label className="check-row"><input type="checkbox" checked={editing.active} onChange={(e) => setEditing({ ...editing, active: e.target.checked })} /><span>Available for new orders</span></label>
            <button className="primary" disabled={busy}>Save item</button>
          </form>
        </Modal>
      )}
    </>
  );
}

export function Profitability() {
  const [period, setPeriod] = useState({ from: "", to: "" });
  const query = new URLSearchParams(Object.entries(period).filter(([, v]) => v)).toString();
  const { data, error, loading } = useApi(`/org/finance/summary${query ? `?${query}` : ""}`);
  const { organization } = useOrganization();
  return (
    <>
      <PageHeader title="Profitability" description="Booked revenue excludes cancelled and returned orders and unconfirmed leads. Cash counts money actually received.">
        <input type="date" aria-label="From" value={period.from} onChange={(e) => setPeriod({ ...period, from: e.target.value })} />
        <input type="date" aria-label="To" value={period.to} onChange={(e) => setPeriod({ ...period, to: e.target.value })} />
      </PageHeader>
      <ErrorBox error={error} />
      {loading && !data ? (
        <Loading />
      ) : (
        data && (
          <>
            <div className="metrics">
              <div className="metric"><div className="metric-label">Orders</div><div className="metric-value">{data.orders.active}</div><div className="metric-foot">{data.orders.delivered} delivered · {data.orders.total} total</div></div>
              <div className="metric"><div className="metric-label">Cash received</div><div className="metric-value">{money(data.cash.net)}</div><div className="metric-foot">Online {money(data.cash.paidOnline)} · courier {money(data.cash.courierCollected)} · refunds {money(data.cash.refunded)}</div></div>
              <div className="metric"><div className="metric-label">Outstanding</div><div className="metric-value">{money(data.cash.outstanding)}</div><div className="metric-foot">To collect on open orders</div></div>
              <div className="metric"><div className="metric-label">Delivery charged</div><div className="metric-value">{money(data.deliveryCharged)}</div><div className="metric-foot">Not part of brand revenue</div></div>
            </div>
            <Panel title="By brand" subtitle={`Amounts in ${data.currency}. Contribution = delivered revenue − cost of goods − expenses.`}>
              <DataTable
                rowKey="brandCode"
                rows={data.brands}
                columns={[
                  { key: "brandCode", label: "Brand", render: (b) => organization.brands.find((x) => x.code === b.brandCode)?.name || b.brandCode },
                  { key: "orders", label: "Orders" },
                  { key: "bookedRevenue", label: "Booked revenue", render: (b) => money(b.bookedRevenue) },
                  { key: "deliveredRevenue", label: "Delivered revenue", render: (b) => money(b.deliveredRevenue) },
                  { key: "costOfGoods", label: "Cost of goods", render: (b) => `${money(b.costOfGoods)}${b.costCoverage != null && b.costCoverage < 1 ? ` (${Math.round(b.costCoverage * 100)}% costed)` : ""}` },
                  { key: "expenses", label: "Expenses", render: (b) => money(b.expenses) },
                  { key: "contribution", label: "Contribution", render: (b) => <strong>{money(b.contribution)}</strong> },
                ]}
              />
            </Panel>
          </>
        )
      )}
    </>
  );
}

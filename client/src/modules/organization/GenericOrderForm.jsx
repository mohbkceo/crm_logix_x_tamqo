import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Plus, Trash2 } from "lucide-react";
import { useApi, useConfig, money, human, params } from "../../api";
import { ErrorBox, Field, Loading, PageHeader, Panel } from "../../components";
import { useOrganization } from "../../app/providers/OrganizationContext";
import { useAction, send } from "./shared";

const round = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

// Order entry from the universal catalog. Shipping details appear only when
// an item ships; digital products, services and subscriptions need none.
export function GenericOrderForm() {
  const navigate = useNavigate();
  const { organization } = useOrganization();
  const { data: configuration } = useConfig();
  const catalog = useApi("/org/catalog");
  const [form, setForm] = useState({
    customer: { name: "", phoneA: "", phoneB: "" },
    items: [{ catalogItemId: "", quantity: 1, unitPrice: "" }],
    location: { wilayaId: "", commune: "", address: "" },
    delivery: { type: "HOME", exchange: false },
    deliveryCharged: "",
    payment: { method: "COD", amountPaidOnline: "" },
    sourceId: "",
    note: "",
  });
  const { busy, error, run } = useAction();
  const items = useMemo(() => (catalog.data || []).filter((i) => i.active), [catalog.data]);
  const byId = (id) => items.find((i) => String(i._id) === String(id));
  const lines = form.items.map((line) => {
    const item = byId(line.catalogItemId);
    const price = line.unitPrice === "" ? item?.price ?? 0 : Number(line.unitPrice);
    return { ...line, item, subtotal: round(price * Number(line.quantity || 0)) };
  });
  const ships = lines.some((l) => l.item?.fulfillment?.requiresShipping);
  const { wilayaId } = form.location;
  // Suggestions only: a commune missing from the list can still be typed.
  const communes = useApi(
    ships && wilayaId
      ? `/config/wilayas/${wilayaId}/communes?${params({ business: lines.find((l) => l.item)?.item.brandCode, deliveryType: form.delivery.type })}`
      : null,
  );
  if (catalog.loading && !catalog.data) return <Loading />;
  const products = round(lines.reduce((s, l) => s + l.subtotal, 0));
  const delivery = ships && form.deliveryCharged !== "" ? Number(form.deliveryCharged) : 0;
  const total = round(products + delivery);
  const set = (path, value) =>
    setForm((f) => {
      const [head, key] = path.split(".");
      return key ? { ...f, [head]: { ...f[head], [key]: value } } : { ...f, [head]: value };
    });
  const setLine = (i, patch) => setForm((f) => ({ ...f, items: f.items.map((l, j) => (j === i ? { ...l, ...patch } : l)) }));

  function submit(e) {
    e.preventDefault();
    run(async () => {
      const method = form.payment.method;
      const body = {
        customer: { name: form.customer.name, phoneA: form.customer.phoneA, ...(form.customer.phoneB ? { phoneB: form.customer.phoneB } : {}) },
        items: lines.map((l) => ({
          business: l.item.brandCode,
          catalogItemId: String(l.item._id),
          quantity: Number(l.quantity),
          ...(l.unitPrice !== "" ? { unitPrice: Number(l.unitPrice) } : {}),
        })),
        ...(form.sourceId ? { sourceId: form.sourceId } : {}),
        note: form.note,
        payment: { method, amountPaidOnline: method === "ONLINE" ? total : method === "MIXED" ? Number(form.payment.amountPaidOnline || 0) : 0 },
        ...(ships
          ? {
              location: form.location,
              delivery: form.delivery,
              ...(form.deliveryCharged !== "" ? { deliveryCharged: Number(form.deliveryCharged) } : {}),
            }
          : {}),
      };
      const order = await send("/orders", "POST", body);
      navigate(`/commercial/orders/${order._id}`, { replace: true });
    });
  }

  return (
    <form onSubmit={submit} aria-busy={busy}>
      <PageHeader
        back={{ to: "/commercial/orders", label: "Orders" }}
        title="New order"
        description={`${organization.name} · amounts in ${organization.currency}`}
      />
      <ErrorBox error={error || catalog.error} />
      <div className="order-form-layout">
        <div>
          <Panel title="Items" subtitle="Unit prices default to the catalog price.">
            {form.items.map((line, i) => (
              <div className="form-grid order-line" key={i}>
                <Field label="Product or service">
                  <select required value={line.catalogItemId} onChange={(e) => setLine(i, { catalogItemId: e.target.value, unitPrice: "" })}>
                    <option value="">Choose an item</option>
                    {items.map((item) => (
                      <option key={item._id} value={item._id}>
                        {item.name} · {human(item.productType)} · {money(item.price)}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Quantity"><input type="number" min={1} required value={line.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} /></Field>
                <Field label="Unit price"><input type="number" min={0} step="0.01" value={line.unitPrice} placeholder={lines[i].item ? String(lines[i].item.price) : ""} onChange={(e) => setLine(i, { unitPrice: e.target.value })} /></Field>
                <span className="line-total" aria-label="Line total">{money(lines[i].subtotal)}</span>
                {form.items.length > 1 && <button type="button" className="icon-button" aria-label="Remove item" onClick={() => setForm((f) => ({ ...f, items: f.items.filter((_, j) => j !== i) }))}><Trash2 size={14} /></button>}
              </div>
            ))}
            <div className="panel-footer" style={{ justifyContent: "flex-start" }}>
              <button type="button" onClick={() => setForm((f) => ({ ...f, items: [...f.items, { catalogItemId: "", quantity: 1, unitPrice: "" }] }))}><Plus size={14} /> Add item</button>
            </div>
          </Panel>
          <Panel title="Customer">
            <div className="form-grid">
              <Field label="Name"><input required minLength={2} value={form.customer.name} onChange={(e) => set("customer.name", e.target.value)} /></Field>
              <Field label="Phone"><input required type="tel" value={form.customer.phoneA} onChange={(e) => set("customer.phoneA", e.target.value)} /></Field>
              <Field label="Second phone"><input type="tel" value={form.customer.phoneB} onChange={(e) => set("customer.phoneB", e.target.value)} /></Field>
            </div>
          </Panel>
          {ships && (
            <Panel title="Shipping">
              <div className="form-grid">
                <Field label="Region">
                  <select required value={form.location.wilayaId} onChange={(e) => setForm((f) => ({ ...f, location: { ...f.location, wilayaId: e.target.value, commune: "" } }))}>
                    <option value="">Choose</option>
                    {(configuration?.wilayas || []).filter((w) => w.active).map((w) => <option key={w._id} value={w._id}>{w.agencyId} · {w.name}</option>)}
                  </select>
                </Field>
                <Field label="City / commune"><input required list="order-communes" autoComplete="off" value={form.location.commune} onChange={(e) => set("location.commune", e.target.value)} /></Field>
                <datalist id="order-communes">
                  {(wilayaId && communes.data?.communes || []).map((c) => <option key={c.name} value={c.name}>{c.nameArabic}</option>)}
                </datalist>
                <Field label="Address"><input required minLength={3} value={form.location.address} onChange={(e) => set("location.address", e.target.value)} /></Field>
                <Field label="Delivery type">
                  <select value={form.delivery.type} onChange={(e) => set("delivery.type", e.target.value)}>
                    <option value="HOME">Home delivery</option>
                    <option value="STOP_DESK">Pickup point</option>
                  </select>
                </Field>
                <Field label="Delivery fee" hint="Leave empty to use the agency rate."><input type="number" min={0} step="0.01" value={form.deliveryCharged} onChange={(e) => set("deliveryCharged", e.target.value)} /></Field>
              </div>
            </Panel>
          )}
        </div>
        <div>
          <Panel title="Payment">
            <div className="modal-body">
            <Field label="Method">
              <select value={form.payment.method} onChange={(e) => set("payment.method", e.target.value)}>
                <option value="COD">Pay on delivery / later</option>
                <option value="ONLINE">Paid in full</option>
                <option value="MIXED">Partially paid</option>
              </select>
            </Field>
            {form.payment.method === "MIXED" && <Field label="Amount already paid"><input type="number" min={0.01} step="0.01" required value={form.payment.amountPaidOnline} onChange={(e) => set("payment.amountPaidOnline", e.target.value)} /></Field>}
            <Field label="Source">
              <select value={form.sourceId} onChange={(e) => set("sourceId", e.target.value)}>
                <option value="">Default source</option>
                {(configuration?.sources || []).filter((s) => s.active).map((s) => <option key={s._id} value={s._id}>{s.name}</option>)}
              </select>
            </Field>
            <Field label="Note"><textarea maxLength={2000} value={form.note} onChange={(e) => set("note", e.target.value)} /></Field>
            <dl className="totals">
              <dt>Items</dt><dd>{money(products)}</dd>
              {ships && <><dt>Delivery</dt><dd>{form.deliveryCharged === "" ? "Agency rate" : money(delivery)}</dd></>}
              <dt>Total</dt><dd><strong>{money(total)}</strong></dd>
            </dl>
            </div>
            <div className="panel-footer">
              <button className="primary" disabled={busy || !lines.every((l) => l.item)}>{busy ? "Saving…" : "Create order"}</button>
            </div>
          </Panel>
        </div>
      </div>
    </form>
  );
}

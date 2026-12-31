import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ImageOff, Plus, Trash2 } from "lucide-react";
import { Badge, Field, Panel, SearchField } from "../../../components";
import { CHECKOUT_OWNERS, CUSTOM_FIELD_TYPES, CUSTOMER_FIELDS, FIELD_MODES, FREE_SHIPPING_MODES, PRICING_OWNERS, UNKNOWN_FEE_MODES } from "../../../../../shared/externalLanding.js";
import { amount, fieldKey, newProduct, referencePrice, shipsAnything } from "./model";
import { Disclosure, RadioCards } from "./parts";

const MONEY = { type: "number", min: 0, step: "any", inputMode: "decimal" };

// Step 2: products, checkout, prices, shipping, form and routing.
export function CommerceForm({ value, onChange, options, currency, objective, disabled, routing = true }) {
  const set = (patch) => onChange({ ...value, ...patch });
  const setShipping = (patch) => set({ shipping: { ...value.shipping, ...patch } });
  const ships = shipsAnything(value, options.products);
  const leads = objective === "LEAD";
  const agency = options.agency;
  const s = value.shipping;
  return (
    <>
      <ProductPicker value={value} onChange={onChange} options={options} currency={currency} disabled={disabled} />
      <Panel title="Checkout and prices">
        <div className="xl-body">
          {leads ? (
            <p className="muted">This page collects contact requests. They reach your confirmation team, who agrees on the order by phone.</p>
          ) : (
            <RadioCards legend="Who runs the checkout?" name="checkoutOwner" value={value.checkoutOwner} options={CHECKOUT_OWNERS} disabled={disabled} onChange={(checkoutOwner) => set({ checkoutOwner })} />
          )}
          <RadioCards legend="Who decides the price?" name="pricingOwner" value={value.pricingOwner} options={PRICING_OWNERS} disabled={disabled} onChange={(pricingOwner) => set({ pricingOwner })} />
          <small className="muted">{PRICING_OWNERS[value.pricingOwner].authority} Prices sent by the customer's browser are never trusted.</small>
        </div>
      </Panel>
      {ships && (
        <Panel title="Shipping" subtitle={agency ? `Rates and availability come from ${agency.name}.` : "Assign an active delivery agency to this brand before accepting shipped orders."}>
          <div className="xl-body">
            <label className="switch-field"><input type="checkbox" disabled={disabled} checked={s.enabled} onChange={(e) => setShipping({ enabled: e.target.checked })} /> Ship the products of this page</label>
            {!s.enabled && <small className="muted">Shipping is off for this page. The form and integration prompt will omit wilaya, commune and delivery fees.</small>}
            {s.enabled && (
              <>
                <div className="form-grid">
                  <fieldset className="xl-choices">
                    <legend>Delivery methods</legend>
                    <label className="check-row"><input type="checkbox" disabled={disabled} checked={s.home} onChange={(e) => setShipping({ home: e.target.checked })} /> Home delivery</label>
                    <label className="check-row"><input type="checkbox" disabled={disabled} checked={s.desk} onChange={(e) => setShipping({ desk: e.target.checked })} /> <span>Stop desk <small className="muted">{agency?.pickupOffices ? "Customers can choose a pickup office." : "The office is agreed by phone."}</small></span></label>
                  </fieldset>
                  <Field label="Free shipping">
                    <select value={s.free.mode} disabled={disabled} onChange={(e) => setShipping({ free: { ...s.free, mode: e.target.value } })}>
                      {Object.entries(FREE_SHIPPING_MODES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                  </Field>
                  {s.free.mode === "MIN_SUBTOTAL" && (
                    <Field label={`Free from (${currency})`}><input {...MONEY} disabled={disabled} value={s.free.minimum} onChange={(e) => setShipping({ free: { ...s.free, minimum: e.target.value } })} /></Field>
                  )}
                </div>
                <ShippingRules shipping={s} onChange={setShipping} wilayas={options.wilayas} currency={currency} disabled={disabled} />
              </>
            )}
          </div>
        </Panel>
      )}
      <FormFields fields={value.fields} onChange={(fields) => set({ fields })} ships={ships && s.enabled} disabled={disabled} />
      {routing && <Disclosure title="Order routing" summary={customizedRouting(value.routing) ? "Customized" : "Usual settings"}><RoutingFields value={value} onChange={onChange} options={options} leads={leads} disabled={disabled} /></Disclosure>}
    </>
  );
}

const customizedRouting = (r) => r.sourceId || r.assigneeId || r.telegramDestinationIds.length || r.shopifyEnabled;
// The same settings as a card, in the Integrations tab of the page.
export function RoutingForm({ objective, ...props }) {
  return (
    <Panel title="Order routing" subtitle="Where the orders of this page go inside your organization.">
      <div className="xl-body"><RoutingFields {...props} leads={objective === "LEAD"} /></div>
    </Panel>
  );
}
function RoutingFields({ value, onChange: change, options, leads, disabled }) {
  const r = value.routing;
  const onChange = (patch) => change({ ...value, routing: { ...r, ...patch } });
  return (
      <div className="form-grid">
        <Field label="Order source">
          <select value={r.sourceId} disabled={disabled} onChange={(e) => onChange({ sourceId: e.target.value })}>
            <option value="">Default order source</option>
            {options.sources.map((x) => <option key={x._id} value={x._id}>{x.name}{x.isDefault ? " (default)" : ""}</option>)}
          </select>
        </Field>
        <Field label="Confirmation" hint="Who calls the customers of this page.">
          <select value={r.assigneeId} disabled={disabled} onChange={(e) => onChange({ assigneeId: e.target.value })}>
            <option value="">Anyone in the confirmation team</option>
            {options.members.map((m) => <option key={m._id} value={m._id}>{m.name}</option>)}
          </select>
        </Field>
        <fieldset className="span-2">
          <legend>Telegram notifications</legend>
          {options.telegram.destinations.map((d) => (
            <label key={d._id} className="check-row">
              <input type="checkbox" disabled={disabled} checked={r.telegramDestinationIds.includes(d._id)}
                onChange={(e) => onChange({ telegramDestinationIds: e.target.checked ? [...r.telegramDestinationIds, d._id] : r.telegramDestinationIds.filter((x) => x !== d._id) })} />
              {d.name}{d.enabled ? "" : " (paused)"}
            </label>
          ))}
          <small className="muted">{options.telegram.destinations.length ? "None selected: the organization's usual routing applies." : "No Telegram destination yet."}</small>
        </fieldset>
        {options.shopifyConfigured && !leads && (
          <label className="switch-field span-2"><input type="checkbox" disabled={disabled} checked={r.shopifyEnabled} onChange={(e) => onChange({ shopifyEnabled: e.target.checked })} /> Copy cash-on-delivery orders to Shopify</label>
        )}
      </div>
  );
}

function ProductPicker({ value, onChange, options, currency, disabled }) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(-1);
  const catalog = options.products;
  const found = useMemo(() => {
    const q = query.trim().toLowerCase();
    return catalog.filter((i) => !q || `${i.name} ${i.sku}`.toLowerCase().includes(q)).slice(0, 30);
  }, [catalog, query]);
  const update = (index, patch) => onChange({ ...value, products: value.products.map((p, i) => (i === index ? { ...p, ...patch } : p)) });
  function add(item) {
    onChange({ ...value, products: [...value.products, newProduct(item, value.products)] });
    setQuery("");
    setOpen(false);
  }
  function remove(index) {
    onChange({ ...value, products: value.products.filter((_, i) => i !== index) });
    setEditing(-1);
  }
  return (
    <Panel title="Products and services" subtitle="What this page sells. Names and prices come from the catalog; adjust them for this page only if needed.">
      <div className="xl-body">
        {!disabled && (
          <div className="xl-search" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)} onKeyDown={(e) => e.key === "Escape" && setOpen(false)}>
            <SearchField label="Search the catalog" placeholder="Search products and services to add" value={query} onChange={(q) => { setQuery(q); setOpen(true); }} onFocus={() => setOpen(true)} />
            {open && (
              <ul className="xl-results">
                {found.map((item) => (
                  <li key={item._id}>
                    <button type="button" onClick={() => add(item)}>
                      <span>{item.name}{value.products.some((p) => p.catalogItemId === String(item._id)) && <small className="muted"> · already added</small>}</span>
                      <span className="muted">{amount(item.price, item.currency)}</span>
                    </button>
                  </li>
                ))}
                {!found.length && <li className="muted" style={{ padding: 10 }}>{catalog.length ? "No product matches." : <>This brand has no active product. <Link to="/catalog/items">Open the catalog</Link></>}</li>}
              </ul>
            )}
          </div>
        )}
        {value.products.length > 0 ? (
          <ul className="xl-products">
            {value.products.map((p, index) => {
              const item = catalog.find((i) => String(i._id) === p.catalogItemId);
              const reference = referencePrice(item, p.variantId);
              const image = p.images[0] || item?.images[0];
              const name = p.label || item?.name || p.key;
              const expanded = editing === index;
              return (
                <li key={p.catalogItemId + index}>
                  <div className={`xl-product ${p.active ? "" : "off"}`}>
                    {image ? <img src={image} alt="" /> : <span className="xl-thumb"><ImageOff size={16} aria-hidden="true" /></span>}
                    <div className="cell-stack">
                      <strong>{name} {!p.active && <Badge tone="neutral">Off</Badge>}{!item && <Badge tone="critical">Not in the catalog</Badge>}</strong>
                      <code>{p.key}</code>
                    </div>
                    <div className="xl-price">
                      <input {...MONEY} aria-label={`Page price of ${name}`} placeholder={reference === null ? "Price" : String(reference)} disabled={disabled} value={p.unitPrice} onChange={(e) => update(index, { unitPrice: e.target.value })} />
                      <small>{p.unitPrice === "" ? "ERP price" : `ERP price: ${amount(reference, item?.currency || currency)}`}</small>
                    </div>
                    <div className="xl-product-end">
                      <button type="button" aria-expanded={expanded} aria-label={`Options of ${name}`} onClick={() => setEditing(expanded ? -1 : index)}>{expanded ? "Close" : "Options"}</button>
                      {!disabled && <button type="button" className="icon-button" aria-label={`Remove ${name}`} onClick={() => remove(index)}><Trash2 size={15} /></button>}
                    </div>
                  </div>
                  {item?.canOverrideShipping && (
                    <label className="xl-subscription-delivery">
                      Subscription delivery
                      <select aria-label={`Subscription delivery for ${name}`} disabled={disabled}
                        value={p.subscriptionShipping == null ? "catalog" : p.subscriptionShipping ? "ship" : "digital"}
                        onChange={(e) => update(index, { subscriptionShipping: e.target.value === "catalog" ? null : e.target.value === "ship" })}>
                        <option value="catalog">Catalog default ({item.requiresShipping ? "ship" : "digital"})</option>
                        <option value="ship">Ship an activation card</option>
                        <option value="digital">Digital only</option>
                      </select>
                    </label>
                  )}
                  {expanded && <ProductOptions product={p} item={item} shopify={value.routing.shopifyEnabled} disabled={disabled} onChange={(patch) => update(index, patch)} />}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="muted">No product selected yet.</p>
        )}
      </div>
    </Panel>
  );
}

function ProductOptions({ product: p, item, shopify, disabled, onChange }) {
  const [url, setUrl] = useState("");
  const gallery = [...new Set([...(item?.images || []), ...p.images])];
  return (
    <div className="xl-more">
      <div className="form-grid flush">
        <Field label="Name on this page"><input maxLength={120} placeholder={item?.name} disabled={disabled} value={p.label} onChange={(e) => onChange({ label: e.target.value })} /></Field>
        {item?.variants.length > 0 && (
          <Field label="Variant">
            <select disabled={disabled} value={p.variantId} onChange={(e) => onChange({ variantId: e.target.value })}>
              <option value="">No specific variant</option>
              {item.variants.map((v) => <option key={v._id} value={v._id}>{v.name}{v.price === null ? "" : ` · ${amount(v.price, item.currency)}`}</option>)}
            </select>
          </Field>
        )}
        <Field label="Minimum quantity"><input type="number" min={1} step={1} placeholder="1" disabled={disabled} value={p.minQuantity} onChange={(e) => onChange({ minQuantity: e.target.value })} /></Field>
        <Field label="Maximum quantity"><input type="number" min={1} step={1} placeholder="100" disabled={disabled} value={p.maxQuantity} onChange={(e) => onChange({ maxQuantity: e.target.value })} /></Field>
        <Field label="Integration key" hint="The name of this product in the website's code. Changing it breaks a website that already uses it."><input maxLength={80} disabled={disabled} value={p.key} onChange={(e) => onChange({ key: e.target.value.trim() })} /></Field>
        {shopify && <Field label="Shopify variant ID"><input inputMode="numeric" disabled={disabled} value={p.shopifyVariantId} onChange={(e) => onChange({ shopifyVariantId: e.target.value })} /></Field>}
        <div className="span-2">
          <Field label="Description on this page"><textarea rows={2} maxLength={500} placeholder={item?.description} disabled={disabled} value={p.description} onChange={(e) => onChange({ description: e.target.value })} /></Field>
        </div>
        <div className="span-2 lp-steps">
          <span>Images <small className="muted">None selected: every catalog image is used.</small></span>
          {gallery.length > 0 && (
            <div className="xl-images">
              {gallery.map((src, i) => (
                <label key={src}>
                  <input type="checkbox" aria-label={`Use image ${i + 1}`} disabled={disabled} checked={p.images.includes(src)} onChange={(e) => onChange({ images: e.target.checked ? [...p.images, src].slice(0, 8) : p.images.filter((x) => x !== src) })} />
                  <img src={src} alt="" />
                </label>
              ))}
            </div>
          )}
          {!disabled && p.images.length < 8 && (
            <div className="xl-toolbar">
              <input type="url" aria-label="Image address" placeholder="https://… image address" value={url} onChange={(e) => setUrl(e.target.value)} />
              <button type="button" disabled={!/^https:\/\/[^\s]+\.[^\s]+/.test(url)} onClick={() => { onChange({ images: [...new Set([...p.images, url.trim()])] }); setUrl(""); }}>Add image</button>
            </div>
          )}
        </div>
        <label className="check-row span-2"><input type="checkbox" disabled={disabled} checked={p.active} onChange={(e) => onChange({ active: e.target.checked })} /> Available on this page</label>
      </div>
      {!item?.canOverrideShipping && <p className="muted">{item ? (item.requiresShipping ? "Shipped to the customer." : "No address or delivery fee is requested.") : "This product is no longer active in the catalog. Remove it here or restore it there."}</p>}
    </div>
  );
}

function ShippingRules({ shipping: s, onChange, wilayas, currency, disabled }) {
  const limited = s.wilayas.length > 0;
  const setOverride = (index, patch) => onChange({ overrides: s.overrides.map((o, i) => (i === index ? { ...o, ...patch } : o)) });
  const available = wilayas.filter((w) => !s.overrides.some((o) => o.wilayaCode === w.code));
  const changed = [limited && `${s.wilayas.length} wilayas`, s.overrides.length && `${s.overrides.length} page fee${s.overrides.length > 1 ? "s" : ""}`].filter(Boolean).join(", ");
  return (
    <details className="lp-details">
      <summary>Wilayas and page fees <small className="muted">{changed || "Agency rates everywhere"}</small></summary>
      <div className="xl-body">
        <Field label="When the delivery fee is not known">
          <select value={s.unknownFee} disabled={disabled} onChange={(e) => onChange({ unknownFee: e.target.value })}>
            {Object.entries(UNKNOWN_FEE_MODES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </Field>
        <label className="switch-field"><input type="checkbox" disabled={disabled} checked={limited} onChange={(e) => onChange({ wilayas: e.target.checked ? wilayas.map((w) => w.code) : [] })} /> Deliver only to selected wilayas</label>
        {limited && (
          <div className="xl-wilayas">
            {wilayas.map((w) => (
              <label key={w.code} className="check-row">
                <input type="checkbox" disabled={disabled || (s.wilayas.length === 1 && s.wilayas[0] === w.code)} checked={s.wilayas.includes(w.code)}
                  onChange={(e) => onChange({ wilayas: e.target.checked ? [...s.wilayas, w.code].sort() : s.wilayas.filter((c) => c !== w.code) })} />
                {w.code} {w.name}
              </label>
            ))}
          </div>
        )}
        <div className="lp-steps">
          <strong>Fees for this page only</strong>
          <small className="muted">An empty fee keeps the agency rate. A method the agency does not offer stays unavailable.</small>
          {s.overrides.map((o, index) => {
            const w = wilayas.find((x) => x.code === o.wilayaCode);
            return (
              <div key={o.wilayaCode} className="xl-row">
                <span>{o.wilayaCode === "*" ? "Every other wilaya" : `${o.wilayaCode} ${w?.name || ""}`}</span>
                <input {...MONEY} aria-label="Home delivery fee" placeholder={w?.home ? `Home: ${w.home}` : `Home (${currency})`} disabled={disabled} value={o.home} onChange={(e) => setOverride(index, { home: e.target.value })} />
                <input {...MONEY} aria-label="Stop desk fee" placeholder={w?.desk ? `Desk: ${w.desk}` : `Desk (${currency})`} disabled={disabled} value={o.desk} onChange={(e) => setOverride(index, { desk: e.target.value })} />
                <button type="button" className="icon-button" aria-label="Remove this fee" disabled={disabled} onClick={() => onChange({ overrides: s.overrides.filter((_, i) => i !== index) })}><Trash2 size={15} /></button>
              </div>
            );
          })}
          {!disabled && (
            <select aria-label="Add a page fee" value="" onChange={(e) => e.target.value && onChange({ overrides: [...s.overrides, { wilayaCode: e.target.value, home: "", desk: "" }] })}>
              <option value="">Add a fee for…</option>
              {!s.overrides.some((o) => o.wilayaCode === "*") && <option value="*">Every other wilaya</option>}
              {available.map((w) => <option key={w.code} value={w.code}>{w.code} {w.name}</option>)}
            </select>
          )}
        </div>
      </div>
    </details>
  );
}

function FormFields({ fields, onChange, ships, disabled }) {
  const shown = Object.entries(CUSTOMER_FIELDS).filter(([k]) => k !== "address" || ships);
  const collected = ["Name", "Phone", ...(ships ? ["Wilaya", "Commune"] : []), ...shown.filter(([k]) => fields[k] !== "HIDDEN").map(([, f]) => f.label), ...fields.custom.map((c) => c.label).filter(Boolean)];
  const setCustom = (index, patch) => onChange({ ...fields, custom: fields.custom.map((c, i) => (i === index ? { ...c, ...patch } : c)) });
  return (
    <Disclosure title="Checkout form" summary={collected.join(", ")}>
      <div className="form-grid">
        {shown.map(([key, f]) => (
          <Field key={key} label={f.label}>
            <select value={fields[key]} disabled={disabled} onChange={(e) => onChange({ ...fields, [key]: e.target.value })}>
              {Object.entries(FIELD_MODES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
        ))}
      </div>
      <div className="lp-steps">
        <strong>Additional fields</strong>
        {fields.custom.map((c, index) => (
          <div key={c.key} className="xl-row field-row">
            <Field label="Name"><input maxLength={80} disabled={disabled} value={c.label} onChange={(e) => setCustom(index, { label: e.target.value })} /></Field>
            <Field label="Type">
              <select value={c.type} disabled={disabled} onChange={(e) => setCustom(index, { type: e.target.value })}>{Object.entries(CUSTOM_FIELD_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            </Field>
            {c.type === "SELECT" ? <Field label="Choices, separated by commas"><input disabled={disabled} value={c.options} onChange={(e) => setCustom(index, { options: e.target.value })} /></Field> : <span />}
            <label className="check-row"><input type="checkbox" disabled={disabled} checked={c.required} onChange={(e) => setCustom(index, { required: e.target.checked })} /> Required</label>
            <button type="button" className="icon-button" aria-label={`Remove ${c.label || "field"}`} disabled={disabled} onClick={() => onChange({ ...fields, custom: fields.custom.filter((_, i) => i !== index) })}><Trash2 size={15} /></button>
          </div>
        ))}
        {!disabled && fields.custom.length < 10 && (
          <NewField onAdd={(label) => onChange({ ...fields, custom: [...fields.custom, { key: fieldKey(label, fields.custom.map((c) => c.key)), label, type: "TEXT", required: false, options: "" }] })} />
        )}
        <small className="muted">Answers are written in the note of the order.</small>
      </div>
    </Disclosure>
  );
}

function NewField({ onAdd }) {
  const [label, setLabel] = useState("");
  const add = () => {
    if (!label.trim()) return;
    onAdd(label.trim());
    setLabel("");
  };
  return (
    <div className="xl-toolbar">
      <input aria-label="Name of the new field" placeholder="Example: Activity" maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
      <button type="button" disabled={!label.trim()} onClick={add}><Plus size={14} aria-hidden="true" /> Add field</button>
    </div>
  );
}

import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Copy, Megaphone, Plus, Sparkles } from "lucide-react";
import { api, date, money, number, params, useApi } from "../../api";
import {
  Badge,
  DataTable,
  ErrorBox,
  Field,
  Loading,
  Modal,
  PageHeader,
  Panel,
  Tabs,
  useToast,
} from "../../components";
import { useBusiness } from "../../app/providers/BusinessContext";
import "./landing.css";

// A status chip that shows its text exactly as given (names, versions).
export const Chip = ({ children, tone = "neutral" }) => <span className={`badge tone-${tone}`}>{children}</span>;
export const STATUS_TONE = { DRAFT: "attention", PUBLISHED: "success", UNPUBLISHED: "neutral", ARCHIVED: "neutral" };
export const percent = (v) => (v === null || v === undefined ? "—" : `${number(v)}%`);
export function copyText(text, toast) {
  navigator.clipboard?.writeText(text).then(
    () => toast?.("Link copied."),
    () => toast?.("Copy failed. Select the address and copy it."),
  );
}
const MATCH_LABELS = {
  CONFIGURED_AD_SET: "Configured ad set",
  OTHER_AD_SET: "Another ad set",
  UNASSOCIATED_AD: "Ad (page not associated)",
  AD_CLICK_UNKNOWN_AD_SET: "Ad click, ad set unknown",
  NO_AD_SIGNAL: "No ad signal",
  UNKNOWN: "Unknown (no consent)",
  BEFORE_TRACKING: "Before attribution tracking",
};
export const matchLabel = (key) => MATCH_LABELS[key] || key;

// Spend cell: measured, unattributed or unavailable; never invented.
export function SpendValue({ spend }) {
  if (!spend || spend.state === "NOT_ASSOCIATED") return <span className="muted">No ad set</span>;
  if (spend.state === "UNAVAILABLE") return <span className="muted" title="Meta spend could not be read (connection or permission).">Unavailable</span>;
  const foreign = spend.currency && spend.currency !== "DZD";
  return (
    <span className="cell-stack">
      <strong className="lp-num">{spend.state === "MEASURED" ? (foreign ? `${number(spend.amount)} ${spend.currency}` : money(spend.amount)) : "—"}</strong>
      {spend.unattributed > 0 && <small title="Spend of ads in a shared ad set whose destination could not be read. It is not assigned to any page.">+ {number(spend.unattributed)} {spend.currency || ""} unattributed</small>}
    </span>
  );
}

export function LandingPages() {
  const navigate = useNavigate();
  const toast = useToast();
  const { business } = useBusiness();
  const [status, setStatus] = useState("");
  const [creating, setCreating] = useState(false);
  const query = params({ brand: business === "ALL" ? "" : business, status });
  const list = useApi(`/landing-pages?${query}`);
  const items = list.data?.items || [];
  return (
    <>
      <PageHeader
        title="Landing pages"
        description="AI-designed sales pages for every brand: one public address, a real checkout and its own statistics each."
      >
        <Link className="button-link" to="/marketing/performance">Performance</Link>
        <Link className="button-link" to="/marketing/ad-accounts"><Megaphone size={15} aria-hidden="true" /> Ad accounts</Link>
        {list.data?.can?.manage && (
          <button className="primary" onClick={() => setCreating(true)}><Plus size={15} aria-hidden="true" /> Create landing page</button>
        )}
      </PageHeader>
      <ErrorBox error={list.error} />
      <Panel>
        <Tabs
          className="index-tabs"
          label="Page status"
          value={status}
          onChange={setStatus}
          options={[["", "Active"], ["PUBLISHED", "Published"], ["DRAFT", "Drafts"], ["UNPUBLISHED", "Unpublished"], ["ARCHIVED", "Archived"]]}
        />
        {list.loading && !list.data ? (
          <Loading />
        ) : (
          <DataTable
            rows={items}
            empty="No landing pages yet"
            emptyText="Create a page for one of your brands; the AI designs its sections from your products and inputs."
            onRowClick={(row) => navigate(`/marketing/landing-pages/${row._id}`)}
            columns={[
              {
                key: "name",
                label: "Page",
                render: (p) => (
                  <span className="cell-stack">
                    <Link to={`/marketing/landing-pages/${p._id}`}><strong>{p.name}</strong></Link>
                    <small>/lp/{p.slug}/{p.kind === "BUILTIN" ? " · built-in" : ""}</small>
                  </span>
                ),
              },
              { key: "brandCode", label: "Brand" },
              { key: "products", label: "Products", render: (p) => p.products || "—" },
              {
                key: "status",
                label: "Status",
                render: (p) => (
                  <span className="cell-stack">
                    <Badge tone={STATUS_TONE[p.status]}>{p.status}</Badge>
                    {p.version && <small>Version {p.version}</small>}
                    {p.generating > 0 && <small><Sparkles size={12} aria-hidden="true" /> Generating {p.generating}</small>}
                  </span>
                ),
              },
              {
                key: "association",
                label: "Ad set",
                render: (p) =>
                  p.association ? (
                    <span className="cell-stack"><span>{p.association.adSetName || p.association.adSetId}</span><small>{p.association.campaignName}</small></span>
                  ) : (
                    <span className="muted">Organic</span>
                  ),
              },
              { key: "visits", label: "Visits (30 d)", align: "end", render: (p) => number(p.performance?.visits) },
              {
                key: "orders",
                label: "Orders · confirmed",
                align: "end",
                render: (p) => `${number(p.performance?.submitted)} · ${number(p.performance?.confirmed)}`,
              },
              { key: "cr", label: "Conversion", align: "end", render: (p) => percent(p.performance?.conversionRate) },
              { key: "updatedAt", label: "Updated", render: (p) => date(p.updatedAt) },
              {
                key: "copy",
                label: "",
                render: (p) => (
                  <button type="button" className="icon-button" aria-label={`Copy the address of ${p.name}`} onClick={() => copyText(p.url, toast)}>
                    <Copy size={15} />
                  </button>
                ),
              },
            ]}
          />
        )}
      </Panel>
      {creating && <CreateLandingPage onClose={() => setCreating(false)} defaultBrand={business === "ALL" ? "" : business} onCreated={(id) => navigate(`/marketing/landing-pages/${id}`)} />}
    </>
  );
}

function CreateLandingPage({ onClose, onCreated, defaultBrand }) {
  const options = useApi("/landing-pages/options");
  const [form, setForm] = useState({ brandCode: defaultBrand, name: "", productIds: [], objective: "ORDER", language: "ar-DZ", slug: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const brands = options.data?.brands || [];
  const brand = brands.find((b) => b.code === (form.brandCode || brands[0]?.code));
  const products = useMemo(() => (options.data?.products || []).filter((p) => p.brandCode === brand?.code), [options.data, brand]);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const created = await api("/landing-pages", { method: "POST", body: { ...form, brandCode: brand.code, slug: form.slug || undefined } });
      onCreated(created._id);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="Create landing page" onClose={onClose}>
      {options.loading && !options.data ? (
        <Loading />
      ) : (
        <form className="modal-body" onSubmit={submit}>
          <ErrorBox error={error || options.error} />
          <div className="form-grid">
            <Field label="Brand" hint={brand ? (brand.ai.configured ? `AI ready · ${brand.ai.model}` : "No OpenAI key yet: you can prepare the page and generate later.") : ""}>
              <select value={brand?.code || ""} onChange={(e) => set({ brandCode: e.target.value, productIds: [] })}>
                {brands.map((b) => <option key={b.code} value={b.code}>{b.name}</option>)}
              </select>
            </Field>
            <Field label="Page name" hint="For your team. Example: NFC stands for cafés.">
              <input required minLength={2} maxLength={120} value={form.name} onChange={(e) => set({ name: e.target.value })} />
            </Field>
            <Field label="Goal">
              <select value={form.objective} onChange={(e) => set({ objective: e.target.value })}>
                {Object.entries(options.data?.objectives || {}).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </Field>
            <Field label="Page language">
              <select value={form.language} onChange={(e) => set({ language: e.target.value })}>
                {Object.entries(options.data?.languages || {}).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
              </select>
            </Field>
            <Field label="Address (optional)" hint="Lowercase letters, digits and dashes. Created from the name when empty. It cannot change after publishing.">
              <input value={form.slug} pattern="[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?" placeholder="nfc-stands-cafes" onChange={(e) => set({ slug: e.target.value.toLowerCase() })} />
            </Field>
          </div>
          <fieldset>
            <legend>Products promoted</legend>
            {products.length ? (
              <div className="lp-products">
                {products.map((p) => (
                  <label key={p._id} className="check-row">
                    <input
                      type="checkbox"
                      checked={form.productIds.includes(p._id)}
                      onChange={(e) => set({ productIds: e.target.checked ? [...form.productIds, p._id] : form.productIds.filter((x) => x !== p._id) })}
                    />
                    <span>{p.name} <span className="muted">· {money(p.price)}</span></span>
                  </label>
                ))}
              </div>
            ) : (
              <p className="muted">This brand has no active product in the catalog yet.</p>
            )}
            <small className="muted">Product descriptions and ERP prices become inputs automatically. Prices are always taken from the ERP at checkout.</small>
          </fieldset>
          <div className="modal-actions">
            <button type="button" onClick={onClose}>Cancel</button>
            <button className="primary" disabled={busy || !brand || form.name.trim().length < 2}>{busy ? "Creating…" : "Create page"}</button>
          </div>
        </form>
      )}
    </Modal>
  );
}

export function LandingPerformance() {
  const { business } = useBusiness();
  const [period, setPeriod] = useState("30d");
  const report = useApi(`/landing-pages/performance?${params({ brand: business === "ALL" ? "" : business, period })}`);
  const rows = report.data?.rows || [];
  return (
    <>
      <PageHeader title="Landing page performance" description="Compare pages and marketing angles of the same products. Values come from recorded orders, ERP page counters and Meta ad-level spend." back={{ to: "/marketing/landing-pages", label: "Landing pages" }}>
        <select aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value)}>
          {[["7d", "Last 7 days"], ["30d", "Last 30 days"], ["month", "This month"], ["lastMonth", "Last month"], ["year", "This year"]].map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </PageHeader>
      <ErrorBox error={report.error} />
      <Panel>
        {report.loading && !report.data ? (
          <Loading />
        ) : (
          <DataTable
            rows={rows}
            empty="No landing pages"
            columns={[
              { key: "name", label: "Page", render: (p) => <span className="cell-stack"><Link to={`/marketing/landing-pages/${p._id}`}><strong>{p.name}</strong></Link><small>{p.brandCode} · {p.products || "—"}</small></span> },
              { key: "visits", label: "Visits", align: "end", render: (p) => number(p.visits) },
              { key: "checkoutStarts", label: "Checkouts", align: "end", render: (p) => number(p.checkoutStarts) },
              { key: "submitted", label: "Orders", align: "end", render: (p) => number(p.submitted) },
              { key: "conversionRate", label: "Conv.", align: "end", render: (p) => percent(p.conversionRate) },
              { key: "confirmed", label: "Confirmed", align: "end", render: (p) => <span className="cell-stack"><span>{number(p.confirmed)}</span><small>{percent(p.confirmationRate)}</small></span> },
              { key: "delivered", label: "Delivered", align: "end", render: (p) => <span className="cell-stack"><span>{number(p.delivered)}</span><small>{percent(p.deliveryRate)}</small></span> },
              { key: "revenue", label: "Revenue", align: "end", render: (p) => money(p.revenue) },
              { key: "spend", label: "Ad spend", align: "end", render: (p) => <SpendValue spend={p.spend} /> },
              { key: "cpo", label: "Cost / order · confirmed", align: "end", render: (p) => (p.costPerSubmitted == null ? "—" : `${money(p.costPerSubmitted)} · ${p.costPerConfirmed == null ? "—" : money(p.costPerConfirmed)}`) },
              { key: "roas", label: "ROAS", align: "end", render: (p) => (p.roas == null ? "—" : `${number(p.roas)}×`) },
              { key: "contribution", label: "Contribution", align: "end", render: (p) => (p.contribution == null ? <span className="muted" title="Needs measured spend and a recorded cost for every delivered item.">—</span> : money(p.contribution)) },
            ]}
          />
        )}
        {report.data?.notes && (
          <div className="panel-section muted">
            <p>{report.data.notes.visits}</p>
            <p>{report.data.notes.spend}</p>
            <p>{report.data.notes.revenue} ROAS = delivered revenue ÷ measured spend. “—” means the value cannot be measured, never zero.</p>
          </div>
        )}
      </Panel>
    </>
  );
}

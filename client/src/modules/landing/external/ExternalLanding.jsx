import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Archive, Copy, CopyPlus, ExternalLink, FileText, KeyRound, RotateCcw } from "lucide-react";
import { api, date, money, number, useApi } from "../../../api";
import { ActionMenu, Badge, Banner, ConfirmDialog, DataTable, ErrorBox, Field, Loading, Metric, Modal, PageHeader, Panel, SaveBar, Tabs, useToast } from "../../../components";
import { CHECKOUT_OWNERS, CONNECTION_STATUSES, EXTERNAL_OBJECTIVES, normalizePageUrl, PRICING_OWNERS } from "../../../../../shared/externalLanding.js";
import { Chip, matchLabel, percent, SpendValue } from "../LandingPages";
import { CommerceForm, RoutingForm } from "./CommerceForm";
import { GeneralForm } from "./GeneralForm";
import { Checklist, HealthPanel, IntegrationCenter, PauseButton } from "./IntegrationCenter";
import { MetaForm } from "./MetaForm";
import { generalProblems } from "./model";
import { CopyButton, Problems } from "./parts";
import { useDrafts } from "./useDrafts";
import { ExternalWizard } from "./Wizard";

const TABS = [["overview", "Overview"], ["commerce", "Products and shipping"], ["integrations", "Integrations"], ["center", "Integration Center"], ["performance", "Performance"], ["settings", "Settings"]];
const PERIODS = [["7d", "Last 7 days"], ["30d", "Last 30 days"], ["month", "This month"], ["lastMonth", "Last month"], ["year", "This year"]];
// "—" means the value is not known. It is never shown as zero.
const count = (v) => (v === null || v === undefined ? "—" : number(v));

export function ExternalLanding({ editor }) {
  const { page } = editor.data;
  const [search] = useSearchParams();
  const setup = !page.external.setupCompletedAt && !page.external.adopted && page.status !== "ARCHIVED";
  if (setup || (search.get("step") && page.status !== "ARCHIVED")) return <ExternalWizard editor={editor} />;
  return <ExternalEditor editor={editor} />;
}

function ExternalEditor({ editor }) {
  const { page, brand, organization, connection, can } = editor.data;
  const navigate = useNavigate();
  const toast = useToast();
  const [search, setSearch] = useSearchParams();
  const [dialog, setDialog] = useState("");
  const edits = useDrafts(editor);
  const tab = TABS.some(([k]) => k === search.get("tab")) ? search.get("tab") : "overview";
  const editing = ["commerce", "integrations", "settings"].includes(tab);
  const options = useApi(editing ? `/landing-pages/external/options?brand=${page.brandCode}` : null);
  const base = `/landing-pages/${page._id}`;
  const archived = page.status === "ARCHIVED";
  const status = CONNECTION_STATUSES[connection.status];
  const locked = archived || !can.manage;
  const { drafts } = edits;
  const problems = Object.values(edits.problems).flat();
  const open = (key, extra = {}) => setSearch({ tab: key, ...extra });
  async function reloadOptions() {
    const fresh = await api(`/landing-pages/external/options?brand=${page.brandCode}`);
    options.reload();
    return fresh;
  }
  async function copyPrompt() {
    try {
      const prompt = await api(`${base}/external/prompt`);
      await navigator.clipboard.writeText(prompt.custom ?? prompt.generated);
      toast(prompt.outdated ? "Prompt copied. The configuration changed since you edited it." : "Prompt copied.");
    } catch (e) {
      toast(e.message);
    }
  }
  return (
    <>
      <PageHeader
        title={page.name}
        back={{ to: "/marketing/landing-pages", label: "Landing pages" }}
        badges={<> <Chip tone={status.tone}>{status.label}</Chip> <Chip>External</Chip></>}
        description={<span className="lp-url">{brand.name} · <a href={page.url} target="_blank" rel="noopener noreferrer">{page.url}</a><CopyButton iconOnly text={page.url} label="Copy page address" /></span>}
      >
        <button type="button" onClick={copyPrompt}><FileText size={15} aria-hidden="true" /> Copy AI prompt</button>
        <ActionMenu
          items={[
            { label: "Open website", icon: ExternalLink, onClick: () => window.open(page.url, "_blank", "noopener") },
            { label: "Duplicate", icon: CopyPlus, hidden: !can.manage, onClick: () => setDialog("duplicate") },
            { label: "Replace secret", icon: KeyRound, hidden: locked, onClick: () => open("center", { center: "connection" }) },
            { label: "Archive", icon: Archive, destructive: true, hidden: archived || !can.publish, onClick: () => setDialog("archive") },
            { label: "Restore from archive", icon: RotateCcw, hidden: !archived || !can.publish, onClick: () => editor.run(() => api(`${base}/unarchive`, { method: "POST" })) },
          ]}
        />
        <PauseButton editor={editor} primary />
      </PageHeader>
      <div className="lp-banner-row">
        <ErrorBox error={editor.error || options.error} />
        {page.external.adopted && !archived && <Banner tone="info" title="Connected from Meta settings">This page keeps working exactly as before. Saving a change here moves its management to Landing pages, with the same ID, secret and product keys.</Banner>}
        {archived && <Banner tone="info">This page is archived. Its orders and statistics are kept. Restore it to connect it again.</Banner>}
        {connection.status === "ERROR" && <Banner tone="critical" title="The website's last request failed" action={<button type="button" onClick={() => open("center", { center: "testing" })}>Open tests and logs</button>}>{connection.health.lastError}</Banner>}
      </div>
      <Tabs label="External page sections" value={tab} options={TABS} onChange={(key) => open(key)} />
      <div className="xl-stack" style={{ marginTop: 16 }}>
        {editing && edits.dirty.length > 0 && <Problems list={problems} />}
        {tab === "overview" && <Overview editor={editor} open={open} />}
        {tab === "commerce" && (options.data ? <CommerceForm value={drafts.commerce} onChange={(v) => edits.change("commerce", v)} options={options.data} currency={drafts.general.currency} objective={drafts.general.objective} disabled={locked} routing={false} /> : <Loading />)}
        {tab === "integrations" && (options.data ? (
          <>
            <MetaForm value={drafts.tracking} onChange={(v) => edits.change("tracking", v)} options={options.data} reloadOptions={reloadOptions} editor={editor} disabled={locked} />
            <RoutingForm value={drafts.commerce} onChange={(v) => edits.change("commerce", v)} options={options.data} objective={drafts.general.objective} disabled={locked} />
          </>
        ) : <Loading />)}
        {tab === "center" && <IntegrationCenter editor={editor} />}
        {tab === "performance" && <Performance page={page} />}
        {tab === "settings" && <GeneralForm value={drafts.general} onChange={(v) => edits.change("general", v)} problems={generalProblems(drafts.general)} disabled={locked} organization={organization.name} brandName={brand.name} />}
      </div>
      <SaveBar dirty={!locked && edits.dirty.length > 0} busy={editor.busy} onDiscard={() => edits.reset(editor.data)}
        onSave={async () => { if (!problems.length && (await edits.save())) toast("Page saved."); }} />
      {dialog === "archive" && (
        <ConfirmDialog title="Archive this connection?" confirmLabel="Archive" destructive busy={editor.busy} onClose={() => setDialog("")}
          onConfirm={async () => { await editor.run(() => api(`${base}/archive`, { method: "POST" })); setDialog(""); }}>
          The website can no longer read data or send orders. Orders, attribution and reports are kept, and you can restore the page later.
        </ConfirmDialog>
      )}
      {dialog === "duplicate" && <Duplicate page={page} onClose={() => setDialog("")} onCreated={(id) => navigate(`/marketing/landing-pages/${id}`)} />}
    </>
  );
}

function Duplicate({ page, onClose, onCreated }) {
  const [form, setForm] = useState({ name: `${page.name} (copy)`.slice(0, 120), url: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event) {
    event.preventDefault();
    const address = normalizePageUrl(form.url);
    if (address.error) return setError(address.error);
    setBusy(true);
    try {
      onCreated((await api(`/landing-pages/${page._id}/duplicate`, { method: "POST", body: form }))._id);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }
  return (
    <Modal title="Duplicate this connection" onClose={onClose}>
      <form className="modal-body xl-stack" onSubmit={submit}>
        <ErrorBox error={error} />
        <p className="muted">Products, shipping, form and tracking settings are copied. The secret, orders and statistics are not.</p>
        <Field label="Name"><input required minLength={2} maxLength={120} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
        <Field label="Website address of the new page"><input required type="url" placeholder="https://www.example.com/another-offer" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} /></Field>
        <div className="modal-actions"><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}><Copy size={14} aria-hidden="true" /> {busy ? "Duplicating…" : "Duplicate"}</button></div>
      </form>
    </Modal>
  );
}

function Overview({ editor, open }) {
  const { page, connection, products, checklist, health, association } = editor.data;
  const performance = useApi(`/landing-pages/${page._id}/performance?period=30d`);
  const p = performance.data;
  const ext = page.external;
  return (
    <>
      {p && (
        <div className="metrics-grid" style={{ marginBottom: 0 }}>
          <Metric label="Visits" value={count(p.visits)} format="text" caption={p.visits === null ? "Not reported by the website" : "Last 30 days"} />
          <Metric label="Orders and leads" value={count(p.submitted + p.leads)} format="text" caption="Last 30 days" />
          <Metric label="Confirmed or paid" value={count(p.confirmed + p.paid)} format="text" caption="Last 30 days" />
          <Metric label="Revenue" value={p.revenue} format="money" caption="Delivered or paid online" />
        </div>
      )}
      <div className="xl-two">
        <div className="xl-stack">
          {!connection.live && page.status !== "ARCHIVED" && <Checklist checklist={checklist} action={<button type="button" onClick={() => open("center")}>Open Integration Center</button>} />}
          <HealthPanel health={health} />
        </div>
        <Panel title="Configuration">
          <div className="xl-body">
            <dl className="lp-kv">
              <dt>Purpose</dt><dd>{EXTERNAL_OBJECTIVES[ext.objective]?.label}</dd>
              <dt>Products</dt><dd>{products.map((x) => x.name).join(", ") || "None"}</dd>
              <dt>Checkout</dt><dd>{CHECKOUT_OWNERS[ext.checkoutOwner]?.label}</dd>
              <dt>Prices</dt><dd>{PRICING_OWNERS[ext.pricingOwner]?.label}</dd>
              <dt>Ad set</dt><dd>{association ? association.adSetName || association.adSetId : "None (organic)"}</dd>
              <dt>Created</dt><dd>{date(page.createdAt)}</dd>
            </dl>
            {ext.description && <p className="muted">{ext.description}</p>}
          </div>
        </Panel>
      </div>
    </>
  );
}

function Performance({ page }) {
  const [period, setPeriod] = useState("30d");
  const result = useApi(`/landing-pages/${page._id}/performance?period=${period}`);
  const orders = useApi(`/landing-pages/${page._id}/orders`);
  const p = result.data;
  const stat = (label, value, caption) => <Metric label={label} value={count(value)} format="text" caption={caption} />;
  const traffic = p?.visits === null ? "Not reported by the website" : undefined;
  return (
    <>
      <div className="xl-toolbar"><select style={{ width: "auto" }} aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value)}>{PERIODS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
      <ErrorBox error={result.error} />
      {!p ? <Loading /> : (
        <>
          <div className="metrics-grid" style={{ marginBottom: 0 }}>
            {stat("Visits", p.visits, traffic)}
            {stat("Sessions", p.sessions, traffic)}
            {stat("Product views", p.productViews, traffic)}
            {stat("Checkouts started", p.checkoutStarts, traffic || `${percent(p.checkoutRate)} of visits`)}
            {stat("Leads", p.leads, "Contact requests")}
            {stat("Orders submitted", p.submitted, `${percent(p.conversionRate)} conversion`)}
            {stat("Confirmed by phone", p.confirmed, `${percent(p.confirmationRate)} of requests to confirm`)}
            {stat("Paid online", p.paid, money(p.paidValue))}
            {stat("Delivered", p.delivered, `${percent(p.deliveryRate)} of confirmed and paid`)}
            {stat("Returned", p.returned)}
            {stat("Cancelled", p.cancelled)}
            <Metric label="Revenue" value={p.revenue} format="money" caption="Delivered or paid online, after refunds" />
          </div>
          <Panel title="Advertising">
            <div className="xl-body">
              <dl className="lp-kv">
                <dt>Ad spend</dt><dd><SpendValue spend={p.spend} /></dd>
                <dt>Cost per confirmed or paid order</dt><dd>{p.costPerConfirmed == null ? "—" : money(p.costPerConfirmed)}</dd>
                <dt>ROAS</dt><dd>{p.roas == null ? "—" : `${number(p.roas)}×`}</dd>
              </dl>
              <div className="lp-chips">{Object.entries(p.attribution || {}).map(([k, v]) => <Chip key={k}>{`${matchLabel(k)}: ${v}`}</Chip>)}</div>
              <small className="muted">“—” means the value cannot be measured, never zero.</small>
            </div>
          </Panel>
        </>
      )}
      <Panel title="Latest orders from this page">
        {orders.error ? <p className="modal-body muted">{orders.error}</p> : (
          <DataTable
            rows={orders.data || []} empty="No orders yet" emptyText="Orders appear here once the page is active."
            columns={[
              { key: "orderNumber", label: "Order", render: (o) => <strong>{o.orderNumber}</strong> },
              { key: "createdAt", label: "Received", render: (o) => date(o.createdAt, true) },
              { key: "type", label: "Type", render: (o) => (o.acquisition?.channel === "EXTERNAL_CHECKOUT" ? "Paid online" : o.acquisition?.intent === "LEAD" ? "Lead" : "Cash on delivery") },
              { key: "confirmation", label: "Confirmation", render: (o) => (o.confirmation?.status ? <Badge>{o.confirmation.status}</Badge> : "Not needed") },
              { key: "status", label: "Status", render: (o) => <Badge>{o.status}</Badge> },
              { key: "total", label: "Total", align: "end", render: (o) => money(o.totalOrderValue) },
            ]}
          />
        )}
      </Panel>
    </>
  );
}

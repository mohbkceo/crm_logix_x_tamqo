import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Link2, ShieldCheck, Unlink } from "lucide-react";
import { date, useApi } from "../../api";
import { Badge, ConfirmDialog, DataTable, ErrorBox, Field, Loading, Panel } from "../../components";
import { send } from "./LandingEditor";

const EVENTS = [["PageView", "Page visit"], ["ViewContent", "Offer viewed"], ["InitiateCheckout", "Checkout started"], ["Lead", "Order request submitted (Lead)"], ["OrderSubmitted", "Order request submitted (OrderSubmitted)"]];
const VERIFY_TONE = { MATCH: "success", PARTIAL: "info", MISMATCH: "critical", ERROR: "critical", UNVERIFIED: "neutral" };
const VERIFY_TEXT = {
  MATCH: "Every ad points to this page",
  PARTIAL: "Some ads point to this page, others elsewhere",
  MISMATCH: "No ad of this ad set points to this page",
  ERROR: "Could not check",
  UNVERIFIED: "Not checked",
};
const owner = (a) => (a.ownerType === "BRAND" ? `Owned by ${a.ownerBrandCode}` : a.ownerType === "EXTERNAL" ? `External: ${a.ownerName}` : "Organization");

export function IntegrationsTab({ editor }) {
  const { page, can, association } = editor.data;
  const base = `/landing-pages/${page._id}`;
  const integ = useApi(`${base}/integrations`);
  const [form, setForm] = useState(null);
  const [saved, setSaved] = useState("");
  useEffect(() => {
    if (!integ.data) return;
    const r = integ.data.record;
    setForm({
      dataset: r.profileId ? `${r.profileWorkspaceId}|${r.profileId}` : "",
      enabled: r.enabled,
      events: r.events || [],
      sourceId: r.sourceId || "",
      telegramDestinationIds: r.telegramDestinationIds || [],
      shopifyEnabled: r.shopifyEnabled,
      rules: r.rules,
    });
  }, [integ.data]);
  if (integ.loading && !integ.data) return <Loading />;
  if (!integ.data || !form) return <ErrorBox error={integ.error} />;
  const { options, associations } = integ.data;
  const datasets = options.datasets;
  const chosen = datasets.find((d) => `${d.workspaceId}|${d.profileId}` === form.dataset);
  const set = (patch) => {
    setSaved("");
    setForm((f) => ({ ...f, ...patch }));
  };
  async function save() {
    const [workspaceId, profileId] = form.dataset ? form.dataset.split("|") : [null, null];
    const result = await editor.run(() =>
      send(`${base}/integrations`, "PUT", {
        revision: integ.data.revision,
        profileId,
        profileWorkspaceId: workspaceId,
        enabled: Boolean(profileId) && form.enabled,
        events: form.events,
        sourceId: form.sourceId || null,
        telegramDestinationIds: form.telegramDestinationIds,
        shopifyEnabled: form.shopifyEnabled,
        rules: form.rules,
      }),
    );
    if (result) {
      setSaved("Saved. New visits use these settings; earlier orders keep theirs.");
      integ.reload();
    }
  }
  const toggle = (list, value, on) => (on ? [...new Set([...list, value])] : list.filter((x) => x !== value));
  return (
    <div className="layout-main-aside">
      <div className="lp-steps">
        <Panel title="Meta tracking" subtitle="One active dataset per page. A switch applies to new visits; open checkouts and earlier orders keep the dataset they started with.">
          <div className="form-grid">
            <Field label="Dataset (Pixel)" hint={chosen && !chosen.own ? `Shared by ${chosen.ownerBrandCode}` : "Datasets of this brand, and datasets other brands explicitly share with it."}>
              <select value={form.dataset} disabled={!can.manage} onChange={(e) => set({ dataset: e.target.value })}>
                <option value="">None (organic traffic only)</option>
                {datasets.map((d) => (
                  <option key={`${d.workspaceId}|${d.profileId}`} value={`${d.workspaceId}|${d.profileId}`} disabled={d.disabled}>
                    {d.name} · {d.pixelId} · {d.own ? "this brand" : `shared by ${d.ownerBrandCode}`}{d.disabled ? " (disabled)" : ""}
                  </option>
                ))}
              </select>
            </Field>
            <label className="switch-field">
              <input type="checkbox" disabled={!can.manage || !form.dataset} checked={form.enabled && Boolean(form.dataset)} onChange={(e) => set({ enabled: e.target.checked })} />
              Browser Pixel on this page (after the visitor's consent)
            </label>
            <fieldset className="span-2">
              <legend>Browser events</legend>
              {EVENTS.map(([key, label]) => (
                <label key={key} className="check-row">
                  <input type="checkbox" disabled={!can.manage} checked={form.events.includes(key)} onChange={(e) => set({ events: toggle(form.events, key, e.target.checked) })} />
                  {label} <span className="muted">({key})</span>
                </label>
              ))}
            </fieldset>
            <fieldset className="span-2">
              <legend>Server events (Conversions API)</legend>
              {form.rules.map((rule, i) => (
                <label key={rule.milestone + rule.eventName} className="check-row">
                  <input type="checkbox" disabled={!can.manage} checked={rule.enabled}
                    onChange={(e) => set({ rules: form.rules.map((r, j) => (j === i ? { ...r, enabled: e.target.checked } : r)) })} />
                  {rule.eventName} when {options.milestones[rule.milestone]?.label?.toLowerCase() || rule.milestone}
                </label>
              ))}
              <small className="muted">Purchase is sent only after a genuine phone confirmation, never when the form is submitted. A change applies to orders received afterwards.</small>
            </fieldset>
          </div>
        </Panel>
        <Panel title="Order routing">
          <div className="form-grid">
            <Field label="Order source">
              <select value={form.sourceId} disabled={!can.manage} onChange={(e) => set({ sourceId: e.target.value })}>
                <option value="">Default order source</option>
                {options.sources.map((s) => <option key={s._id} value={s._id}>{s.name}{s.isDefault ? " (default)" : ""}</option>)}
              </select>
            </Field>
            <label className="switch-field">
              <input type="checkbox" disabled={!can.manage || !options.shopifyConfigured} checked={form.shopifyEnabled} onChange={(e) => set({ shopifyEnabled: e.target.checked })} />
              Create the order in Shopify {options.shopifyConfigured ? "" : <span className="muted">(Shopify is not configured on this deployment)</span>}
            </label>
            <fieldset className="span-2">
              <legend>Telegram notifications</legend>
              {options.telegramDestinations.length ? options.telegramDestinations.map((d) => (
                <label key={d._id} className="check-row">
                  <input type="checkbox" disabled={!can.manage} checked={form.telegramDestinationIds.includes(d._id)} onChange={(e) => set({ telegramDestinationIds: toggle(form.telegramDestinationIds, d._id, e.target.checked) })} />
                  {d.name}{d.enabled ? "" : " (paused)"}
                </label>
              )) : <p className="muted">No Telegram destination. Add one in Settings → Integrations → Telegram.</p>}
              <small className="muted">Empty: the organization's usual routing rules apply.</small>
            </fieldset>
          </div>
          {can.manage && (
            <div className="panel-footer">
              <span className={saved ? "success-text" : "muted"}>{saved || "Order intake opens when the page is published."}</span>
              <button className="primary" disabled={editor.busy} onClick={save}>Save integrations</button>
            </div>
          )}
        </Panel>
      </div>
      <div className="lp-steps">
        <AdSetPanel editor={editor} association={association} adAccounts={options.adAccounts} onChange={() => integ.reload()} />
        <Panel title="Association history" subtitle="Orders keep the association that was active when they arrived.">
          <DataTable
            rows={associations}
            empty="No association yet"
            emptyText="A page without an ad set is treated as organic."
            columns={[
              { key: "adSetName", label: "Ad set", render: (a) => <span className="cell-stack"><span>{a.adSetName || a.adSetId}</span><small>{a.campaignName} · act_{a.adAccountId}</small></span> },
              { key: "period", label: "Period", render: (a) => <span className="cell-stack"><span>{date(a.startedAt)} → {a.active ? "now" : date(a.endedAt)}</span><small>{a.startedBy?.name}</small></span> },
              { key: "active", label: "", render: (a) => a.active && <Badge tone="success">Active</Badge> },
            ]}
          />
        </Panel>
      </div>
    </div>
  );
}

export function AdSetPanel({ editor, association, adAccounts, onChange }) {
  const { page, can } = editor.data;
  const base = `/landing-pages/${page._id}`;
  const [picking, setPicking] = useState(false);
  const [grantId, setGrantId] = useState("");
  const [campaignId, setCampaignId] = useState("");
  const [adSetId, setAdSetId] = useState("");
  const [warnings, setWarnings] = useState([]);
  const [ending, setEnding] = useState(false);
  const campaigns = useApi(picking && grantId ? `/landing-pages/meta/campaigns?brand=${page.brandCode}&grantId=${grantId}` : null, { keepPreviousData: false });
  const adSets = useApi(picking && grantId && campaignId ? `/landing-pages/meta/adsets?brand=${page.brandCode}&grantId=${grantId}&campaignId=${campaignId}` : null, { keepPreviousData: false });
  async function associate() {
    const result = await editor.run(() => send(`${base}/ad-associations`, "POST", { grantId, campaignId, adSetId }), { reload: true });
    if (result) {
      setWarnings(result.warnings || []);
      setPicking(false);
      onChange();
    }
  }
  const v = association?.verification;
  return (
    <Panel
      title="Ad set"
      subtitle="Which ad set this page serves. It never changes anything in Meta: ads keep their own destination URLs."
      action={can.manage && adAccounts.length > 0 && !picking && <button type="button" onClick={() => setPicking(true)}><Link2 size={14} aria-hidden="true" /> {association ? "Change" : "Associate"}</button>}
    >
      <div className="modal-body lp-steps">
        {warnings.map((w) => <p key={w} className="warning-text">{w}</p>)}
        {association ? (
          <>
            <dl className="lp-kv">
              <dt>Ad account</dt><dd>{association.adAccountName || `act_${association.adAccountId}`}</dd>
              <dt>Campaign</dt><dd>{association.campaignName || association.campaignId}</dd>
              <dt>Ad set</dt><dd>{association.adSetName || association.adSetId}</dd>
              <dt>Since</dt><dd>{date(association.startedAt, true)}</dd>
              <dt>Destinations</dt><dd><Badge tone={VERIFY_TONE[v?.state || "UNVERIFIED"]}>{VERIFY_TEXT[v?.state || "UNVERIFIED"]}</Badge>{v?.checkedAt && <small className="muted"> · {date(v.checkedAt, true)}</small>}</dd>
            </dl>
            {v?.ads?.length > 0 && (
              <ul className="lp-input-list">
                {v.ads.map((ad) => (
                  <li key={ad.adId} className="lp-input"><div className="lp-input-body"><div className="lp-input-label">{ad.name} <Badge tone={ad.matchesPage ? "success" : "neutral"}>{ad.matchesPage ? "This page" : "Other destination"}</Badge></div><p className="lp-input-text">{ad.destination || "No destination returned"}</p></div></li>
                ))}
              </ul>
            )}
            {v?.error && <p className="muted">{v.error}</p>}
            {can.manage && (
              <div className="row-actions">
                <button type="button" disabled={editor.busy} onClick={() => editor.run(() => send(`${base}/ad-associations/verify`), { reload: true })}><ShieldCheck size={14} aria-hidden="true" /> Check ad destinations</button>
                <button type="button" disabled={editor.busy} onClick={() => setEnding(true)}><Unlink size={14} aria-hidden="true" /> End association</button>
              </div>
            )}
          </>
        ) : (
          <p className="muted">Not associated: orders are counted as organic unless the visitor's own ad click says otherwise.</p>
        )}
        {!adAccounts.length && (
          <p className="muted">No ad account is authorized for {page.brandCode}. <Link to="/marketing/ad-accounts">Authorize one</Link> (owned by the brand, the organization or an agency).</p>
        )}
        {picking && (
          <div className="lp-steps">
            <Field label="Ad account">
              <select value={grantId} onChange={(e) => { setGrantId(e.target.value); setCampaignId(""); setAdSetId(""); }}>
                <option value="">Choose</option>
                {adAccounts.map((a) => <option key={a._id} value={a._id}>{a.name || a.accountId} · act_{a.accountId} · {owner(a)}</option>)}
              </select>
            </Field>
            {grantId && (
              <Field label="Campaign">
                {campaigns.loading ? <Loading /> : (
                  <select value={campaignId} onChange={(e) => { setCampaignId(e.target.value); setAdSetId(""); }}>
                    <option value="">Choose</option>
                    {(campaigns.data || []).map((c) => <option key={c.id} value={c.id}>{c.name} · {c.status}</option>)}
                  </select>
                )}
              </Field>
            )}
            {campaigns.error && <ErrorBox error={campaigns.error} />}
            {campaignId && (
              <Field label="Ad set" hint="An ad set can serve several pages; this page has at most one active ad set.">
                {adSets.loading ? <Loading /> : (
                  <select value={adSetId} onChange={(e) => setAdSetId(e.target.value)}>
                    <option value="">Choose</option>
                    {(adSets.data || []).map((s) => <option key={s.id} value={s.id}>{s.name} · {s.status}{s.associatedPages ? ` · ${s.associatedPages} page(s)` : ""}</option>)}
                  </select>
                )}
              </Field>
            )}
            {adSets.error && <ErrorBox error={adSets.error} />}
            <div className="row-actions">
              <button type="button" onClick={() => setPicking(false)}>Cancel</button>
              <button type="button" className="primary" disabled={!adSetId || editor.busy} onClick={associate}>Associate</button>
            </div>
          </div>
        )}
      </div>
      {ending && (
        <ConfirmDialog title="End this association?" confirmLabel="End association" busy={editor.busy} onClose={() => setEnding(false)}
          onConfirm={async () => { await editor.run(() => send(`${base}/ad-associations/active`, "DELETE"), { reload: true }); setEnding(false); onChange(); }}>
          The page becomes organic in the ERP. Nothing changes in Meta, and earlier orders keep their attribution.
        </ConfirmDialog>
      )}
    </Panel>
  );
}


import { useState } from "react";
import { KeyRound, PlugZap } from "lucide-react";
import { api, date, number, useApi } from "../../api";
import { Badge, ConfirmDialog, DataTable, ErrorBox, Field, Loading, Modal, PageHeader, Panel, useToast } from "../../components";
import { allPages } from "../../app/navigation/sections";
import "./landing.css";

const usd = (v) => (v == null ? "—" : `$${Number(v).toFixed(2)}`);
const HEALTH = { OK: ["success", "Connected"], ERROR: ["critical", "Key rejected"], UNVERIFIED: ["neutral", "Not verified"] };

// Settings → AI Configuration: one OpenAI account per brand. Keys are
// write-only; the page shows only the last four characters.
export function AiConfiguration() {
  const config = useApi("/ai-config");
  if (config.loading && !config.data) return <Loading />;
  const data = config.data;
  return (
    <>
      <PageHeader title="AI Configuration" description={allPages["/settings/ai"]?.description} />
      <ErrorBox error={config.error} />
      {data && (
        <div className="lp-steps">
          {data.brands.map((brand) => <BrandAi key={brand.brandCode} brand={brand} data={data} onSaved={config.reload} />)}
          {!data.brands.length && <Panel><p className="modal-body muted">You have no brand access.</p></Panel>}
          <Panel title="How keys are used">
            <div className="modal-body muted">
              <p>Every image of a landing page is generated with the OpenAI key of the brand that owns the page, directly through the official OpenAI API. A brand without its own working key cannot generate: no other brand's key is ever used instead.</p>
              <p>Keys are encrypted on the server, never shown again, never sent to browsers, public pages, logs or prompts. Testing a key lists the account's models and costs nothing.</p>
              <p>Costs are estimates computed from the token usage OpenAI reports at list prices; your OpenAI billing dashboard is authoritative.</p>
            </div>
          </Panel>
        </div>
      )}
    </>
  );
}

function BrandAi({ brand, data, onSaved }) {
  const toast = useToast();
  const [form, setForm] = useState({ model: brand.model, quality: brand.quality, monthlyLimitUsd: brand.monthlyLimitUsd ?? "" });
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState(false);
  const [usage, setUsage] = useState(false);
  const manage = data.canManage;
  const models = [...new Set([...(brand.health.models || []), ...Object.keys(data.knownModels), brand.model])].filter(Boolean);
  const [tone, label] = brand.configured ? HEALTH[brand.health.status] || HEALTH.UNVERIFIED : ["attention", "No key"];
  async function save(extra = {}) {
    setBusy(true);
    setError("");
    try {
      await api(`/ai-config/${brand.brandCode}`, {
        method: "PUT",
        body: {
          revision: brand.revision,
          model: form.model,
          quality: form.quality,
          monthlyLimitUsd: form.monthlyLimitUsd === "" ? null : Number(form.monthlyLimitUsd),
          ...extra,
        },
      });
      setKey("");
      toast(extra.apiKey ? "Key verified and saved." : extra.apiKey === null ? "Key removed." : "AI settings saved.");
      onSaved();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function test() {
    setBusy(true);
    setError("");
    try {
      const health = await api(`/ai-config/${brand.brandCode}/test`, { method: "POST" });
      toast(health.status === "OK" ? "Connection works." : health.message);
      onSaved();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Panel
      title={brand.brandName}
      subtitle={brand.configured ? `OpenAI key ${brand.keyHint} · updated ${date(brand.keyUpdatedAt)}` : "No OpenAI key: AI generation is unavailable for this brand."}
      action={<span className="lp-chips"><Badge tone={tone}>{label}</Badge>{brand.configured && <button type="button" onClick={() => setUsage(true)}>Usage</button>}</span>}
    >
      <div className="form-grid">
        <ErrorBox error={error} />
        {brand.health.status === "ERROR" && <p className="field-error span-2">{brand.health.message}</p>}
        {brand.health.status === "OK" && brand.health.message && <p className="warning-text span-2">{brand.health.message}</p>}
        <Field label={brand.configured ? "Replace API key" : "OpenAI API key"} hint="Starts with sk-. It is verified with OpenAI before it is saved.">
          <input type="password" autoComplete="off" spellCheck={false} disabled={!manage} value={key} placeholder={brand.configured ? `Current key ${brand.keyHint}` : "sk-…"} onChange={(e) => setKey(e.target.value)} />
        </Field>
        <Field label="GPT Image model" hint={brand.health.models?.length ? "Models available to this account are listed first." : "Test the connection to list the account's models."}>
          <select disabled={!manage} value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })}>
            {models.map((m) => <option key={m} value={m}>{data.knownModels[m]?.label || m}{brand.health.models?.includes(m) ? "" : brand.health.models?.length ? " (not listed)" : ""}</option>)}
          </select>
        </Field>
        <Field label="Default quality" hint={`Estimated per portrait image: low ${usd(brand.estimates.low)}, medium ${usd(brand.estimates.medium)}, high ${usd(brand.estimates.high)}.`}>
          <select disabled={!manage} value={form.quality} onChange={(e) => setForm({ ...form, quality: e.target.value })}>
            {data.qualities.map((q) => <option key={q} value={q}>{q[0].toUpperCase() + q.slice(1)}</option>)}
          </select>
        </Field>
        <Field label="Monthly limit (USD, optional)" hint="Generation requests stop when the month's estimated + recorded cost would pass it.">
          <input type="number" min="0" step="1" disabled={!manage} value={form.monthlyLimitUsd} placeholder="No limit" onChange={(e) => setForm({ ...form, monthlyLimitUsd: e.target.value })} />
        </Field>
        <div className="span-2">
          <dl className="lp-kv">
            <dt>This month</dt>
            <dd>{usd(brand.usage.totalUsd)} ({usd(brand.usage.recordedUsd)} recorded{brand.usage.pendingUsd ? `, ${usd(brand.usage.pendingUsd)} pending or uncertain` : ""}) · {number(brand.usage.images)} images · {number(brand.usage.requests)} requests</dd>
          </dl>
        </div>
      </div>
      {manage && (
        <div className="panel-footer">
          <span className="row-actions">
            {brand.configured && <button type="button" disabled={busy} onClick={test}><PlugZap size={14} aria-hidden="true" /> Test connection</button>}
            {brand.configured && <button type="button" className="danger-text" disabled={busy} onClick={() => setRemoving(true)}>Remove key</button>}
          </span>
          <button type="button" className="primary" disabled={busy} onClick={() => save(key ? { apiKey: key } : {})}>
            <KeyRound size={14} aria-hidden="true" /> {busy ? "Saving…" : key ? "Verify and save" : "Save"}
          </button>
        </div>
      )}
      {removing && (
        <ConfirmDialog title={`Remove ${brand.brandName}'s OpenAI key?`} confirmLabel="Remove key" destructive busy={busy} onClose={() => setRemoving(false)}
          onConfirm={async () => { await save({ apiKey: null }); setRemoving(false); }}>
          AI generation stops for this brand's landing pages until a new key is saved. Published pages and existing images are not affected.
        </ConfirmDialog>
      )}
      {usage && <UsageModal brand={brand} onClose={() => setUsage(false)} />}
    </Panel>
  );
}

function UsageModal({ brand, onClose }) {
  const usage = useApi(`/ai-config/${brand.brandCode}/usage`);
  return (
    <Modal title={`AI usage · ${brand.brandName}`} wide onClose={onClose}>
      <div className="modal-body lp-steps">
        <ErrorBox error={usage.error} />
        {!usage.data ? <Loading /> : (
          <>
            <DataTable rows={usage.data.months} rowKey="_id" empty="No usage yet" columns={[
              { key: "_id", label: "Month" },
              { key: "requests", label: "Requests", align: "end", render: (m) => number(m.requests) },
              { key: "images", label: "Images", align: "end", render: (m) => number(m.images) },
              { key: "failed", label: "Failed", align: "end", render: (m) => number(m.failed) },
              { key: "recordedUsd", label: "Recorded", align: "end", render: (m) => usd(m.recordedUsd) },
              { key: "estimatedUsd", label: "Estimated", align: "end", render: (m) => usd(m.estimatedUsd) },
            ]} />
            <DataTable rows={usage.data.pages} rowKey="_id" empty="No page" columns={[
              { key: "name", label: "Landing page" },
              { key: "images", label: "Images", align: "end", render: (p) => number(p.images) },
              { key: "recordedUsd", label: "Recorded", align: "end", render: (p) => usd(p.recordedUsd) },
            ]} />
            <p className="muted">{usage.data.note}</p>
          </>
        )}
      </div>
    </Modal>
  );
}

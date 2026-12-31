import { useState } from "react";
import { Link } from "react-router-dom";
import { Send } from "lucide-react";
import { api } from "../../../api";
import { ErrorBox, Field, Panel } from "../../../components";
import { TRACKING_EVENTS, TRACKING_OWNERS } from "../../../../../shared/externalLanding.js";
import { AdSetPanel } from "../IntegrationsTab";
import { Chip } from "../LandingPages";
import { visibleEvents } from "./model";
import { RadioCards } from "./parts";

const ref = (d) => `${d.workspaceId}|${d.profileId}`;

// Step 3, optional: the Meta connection, who sends each event, and the ad set.
export function MetaForm({ value, onChange, options, reloadOptions, editor, disabled }) {
  const { page, can, products, association } = editor.data;
  const [creating, setCreating] = useState(false);
  const set = (patch) => onChange({ ...value, ...patch });
  const connected = value.choice === "CONNECTED";
  const usable = options.datasets.filter((d) => !d.disabled);
  const chosen = options.datasets.find((d) => ref(d) === value.dataset);
  const setEvent = (name, patch) => set({ events: value.events.map((e) => (e.name === name ? { ...e, ...patch } : e)) });
  function choose(key) {
    setCreating(key === "NEW");
    if (key === "SKIPPED") set({ choice: "SKIPPED" });
    if (key === "CONNECTED") set({ choice: "CONNECTED", dataset: value.dataset || (usable.length === 1 ? ref(usable[0]) : "") });
  }
  async function created(profileId) {
    const fresh = await reloadOptions();
    const dataset = fresh?.datasets.find((d) => d.profileId === profileId);
    setCreating(false);
    if (dataset) set({ choice: "CONNECTED", dataset: ref(dataset) });
  }
  return (
    <>
      <Panel title="Meta Pixel and Conversions API" subtitle="Optional. Orders are received with or without it, and you can add it later.">
        <div className="xl-body">
          <RadioCards legend="Meta connection" name="metaChoice" value={creating ? "NEW" : value.choice} disabled={disabled} onChange={choose}
            options={{
              CONNECTED: { label: "Use an existing connection", hint: usable.length ? `${usable.length} available for this brand.` : "None for this brand yet.", disabled: !usable.length && !connected },
              NEW: { label: "Configure a new connection", hint: can.meta ? "Pixel ID and access token." : "Needs the Meta settings permission.", disabled: !can.meta },
              SKIPPED: { label: "Skip for now", hint: "No Meta tracking from the ERP." },
            }} />
          {creating && <NewConnection brandCode={page.brandCode} adAccounts={options.adAccounts} onCreated={created} />}
          {connected && !creating && (
            <>
              <Field label="Pixel or dataset">
                <select value={value.dataset} disabled={disabled} onChange={(e) => set({ dataset: e.target.value })}>
                  <option value="">Choose</option>
                  {options.datasets.map((d) => <option key={ref(d)} value={ref(d)} disabled={d.disabled}>{d.name} · {d.pixelId}{d.own ? "" : ` · shared by ${d.ownerBrandCode}`}{d.disabled ? " (disabled)" : ""}</option>)}
                </select>
              </Field>
              {chosen && <ConnectionState key={ref(chosen)} dataset={chosen} brandCode={page.brandCode} canTest={can.meta && chosen.own} onTested={reloadOptions} />}
            </>
          )}
        </div>
      </Panel>
      {connected && !creating && (
        <>
          <Panel title="Events" subtitle="One system sends each event, so Meta never counts a sale twice.">
            <div className="xl-body">
              <RadioCards legend="Who sends the events?" name="trackingOwner" value={value.ownership} options={TRACKING_OWNERS} disabled={disabled} onChange={(ownership) => set({ ownership })} />
              <div className="table-wrap" role="region" aria-label="Tracked events" tabIndex={0}>
                <table>
                  <thead><tr><th scope="col">Event</th><th scope="col">When</th><th scope="col">Sent by</th></tr></thead>
                  <tbody>
                    {visibleEvents(products.some((p) => p.type === "SUBSCRIPTION")).map((name) => {
                      const event = value.events.find((x) => x.name === name);
                      return (
                        <tr key={name}>
                          <td><label className="check-row"><input type="checkbox" disabled={disabled} checked={event.enabled} onChange={(e) => setEvent(name, { enabled: e.target.checked })} /> {TRACKING_EVENTS[name].label}</label></td>
                          <td className="muted" style={{ whiteSpace: "normal" }}>{TRACKING_EVENTS[name].when}</td>
                          <td>
                            {value.ownership === "HYBRID" ? (
                              <select aria-label={`${TRACKING_EVENTS[name].label} is sent by`} disabled={disabled || !event.enabled} value={event.owner} onChange={(e) => setEvent(name, { owner: e.target.value })}>
                                <option value="ERP">ERP</option>
                                <option value="EXTERNAL">Website</option>
                              </select>
                            ) : value.ownership === "ERP" ? "ERP" : "Website"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <label className="switch-field"><input type="checkbox" disabled={disabled} checked={value.consentRequired} onChange={(e) => set({ consentRequired: e.target.checked })} /> Wait for the visitor's consent before tracking</label>
              <small className="muted">A submitted cash-on-delivery order is a Lead. It becomes a Purchase once, after your team confirms it by phone. An online order is a Purchase once its payment is verified.</small>
            </div>
          </Panel>
          <AdSetPanel editor={editor} association={association} adAccounts={options.adAccounts} onChange={() => {}} />
        </>
      )}
    </>
  );
}

function ConnectionState({ dataset: d, brandCode, canTest, onTested }) {
  const [busy, setBusy] = useState("");
  const [result, setResult] = useState(null);
  async function run(kind) {
    setBusy(kind);
    setResult(null);
    try {
      const r = await api(`/settings/meta/${brandCode}/profiles/${d.profileId}/${kind}`, { method: "POST", body: {} });
      const ok = kind === "test-event" ? r.accepted : r.status === "OK";
      setResult({ ok, text: ok ? (kind === "test-event" ? `Meta received the test event (${r.testEventCode}).` : "Meta accepts the events of this connection.") : r.error || "Meta did not accept the event." });
      await onTested();
    } catch (e) {
      setResult({ ok: false, text: e.message });
    } finally {
      setBusy("");
    }
  }
  return (
    <div className="lp-steps">
      <div className="lp-chips">
        <Chip tone={d.browserEnabled ? "success" : "neutral"}>{d.browserEnabled ? "Browser Pixel on" : "Browser Pixel off"}</Chip>
        <Chip tone={!d.serverEnabled ? "neutral" : d.hasCapiToken ? "success" : "critical"}>{!d.serverEnabled ? "Conversions API off" : d.hasCapiToken ? "Conversions API on" : "Conversions API: token missing"}</Chip>
        <Chip tone={d.mode === "TEST" ? "attention" : "neutral"}>{d.mode === "TEST" ? "Test mode" : "Production"}</Chip>
      </div>
      {canTest && (
        <div className="xl-toolbar">
          <button type="button" disabled={Boolean(busy)} onClick={() => run("test")}>{busy === "test" ? "Testing…" : "Test connection"}</button>
          <button type="button" disabled={Boolean(busy)} onClick={() => run("test-event")}><Send size={14} aria-hidden="true" /> {busy === "test-event" ? "Sending…" : "Send a test event"}</button>
          <Link to="/settings/integrations?tab=meta">Edit in Meta settings</Link>
        </div>
      )}
      {result && <p role="status" className={result.ok ? "success-text" : "warning-text"}>{result.text}</p>}
    </div>
  );
}

function NewConnection({ brandCode, adAccounts, onCreated }) {
  const [form, setForm] = useState({ name: "", pixelId: "", accountId: "", token: "", browserEnabled: true, serverEnabled: true, testEventCode: "", mode: "PRODUCTION" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  async function create() {
    setBusy(true);
    setError("");
    const base = `/settings/meta/${brandCode}`;
    const { token, ...profile } = form;
    try {
      const before = await api(base);
      const saved = await api(`${base}/profiles/new`, { method: "PUT", body: { revision: before.revision, ...profile } });
      const added = saved.profiles.find((p) => !(before.profiles || []).some((x) => x._id === p._id));
      if (token) await api(`${base}/profiles/${added._id}/token`, { method: "PUT", body: { revision: saved.revision, token } });
      await onCreated(String(added._id));
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }
  const shortToken = form.token && form.token.length < 20;
  return (
    <div className="xl-stack">
      <ErrorBox error={error} />
      <div className="form-grid">
        <Field label="Connection name"><input maxLength={120} value={form.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label="Pixel or dataset ID"><input inputMode="numeric" value={form.pixelId} onChange={(e) => set({ pixelId: e.target.value.trim() })} /></Field>
        <Field label="Ad account (optional)">
          <select value={form.accountId} onChange={(e) => set({ accountId: e.target.value })}>
            <option value="">None</option>
            {adAccounts.map((a) => <option key={a._id} value={a.accountId}>{a.name || a.accountId}</option>)}
          </select>
        </Field>
        <Field label="Conversions API access token" hint="Stored encrypted and never shown again." error={shortToken ? "This token looks incomplete." : ""}>
          <input type="password" autoComplete="off" value={form.token} onChange={(e) => set({ token: e.target.value.trim() })} />
        </Field>
        <Field label="Mode">
          <select value={form.mode} onChange={(e) => set({ mode: e.target.value })}><option value="PRODUCTION">Production</option><option value="TEST">Test events only</option></select>
        </Field>
        <Field label="Test event code" hint="From Events Manager → Test events."><input maxLength={40} value={form.testEventCode} onChange={(e) => set({ testEventCode: e.target.value.trim() })} /></Field>
        <label className="check-row"><input type="checkbox" checked={form.browserEnabled} onChange={(e) => set({ browserEnabled: e.target.checked })} /> Browser Pixel</label>
        <label className="check-row"><input type="checkbox" checked={form.serverEnabled} onChange={(e) => set({ serverEnabled: e.target.checked })} /> Server conversions</label>
      </div>
      <div><button type="button" disabled={busy || form.name.trim().length < 2 || !form.pixelId || Boolean(shortToken)} onClick={create}>{busy ? "Saving…" : "Save connection"}</button></div>
    </div>
  );
}

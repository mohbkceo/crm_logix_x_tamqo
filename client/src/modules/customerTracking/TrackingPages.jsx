import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api, params, useApi } from "../../api";
import { ErrorBox, Field, Loading, PageHeader, Panel, SaveBar, Tabs, useToast } from "../../components";
import { allPages } from "../../app/navigation/sections";
import { useBusiness } from "../../app/providers/BusinessContext";
import { CRAFTS, CUSTOMER_EXCEPTION_LABELS, CUSTOMER_STAGES, CUSTOMER_STAGE_LABELS, MAX_ADS_PER_PAGE, TRACKING_LANGUAGES } from "../../../../shared/customerTracking.js";
import "../advertisements/advertisements.css";

// Settings → Customer tracking page: how each brand's public order page
// looks and speaks. Stages and dates always come from the orders themselves.
export function TrackingPages() {
  const pages = useApi("/customer-tracking/pages");
  const { business } = useBusiness();
  const [selected, setSelected] = useState("");
  const brands = pages.data?.brands || [];
  const brand = brands.find((b) => b.brandCode === selected) || brands.find((b) => b.brandCode === business) || brands[0];
  return (
    <>
      <PageHeader title="Customer tracking page" description={allPages["/settings/tracking-pages"]?.description} />
      <ErrorBox error={pages.error} />
      {!pages.data && pages.loading && <Loading />}
      {brands.length > 1 && <Tabs label="Brand" value={brand.brandCode} onChange={setSelected} options={brands.map((b) => [b.brandCode, b.brandName])} />}
      {brand && <BrandPage key={brand.brandCode} brand={brand} defaults={pages.data.defaultMessages} reload={pages.reload} />}
    </>
  );
}

const FIELDS = ["enabled", "displayName", "primaryColor", "accentColor", "craft", "defaultLanguage", "website", "privacyUrl", "publicOrigin", "showProductImages"];
const toForm = (b) => ({
  ...Object.fromEntries(FIELDS.map((k) => [k, b[k]])),
  support: { phone: b.support.phone || "", whatsapp: b.support.whatsapp || "", email: b.support.email || "" },
  socials: { facebook: b.socials.facebook || "", instagram: b.socials.instagram || "", tiktok: b.socials.tiktok || "" },
  ads: { enabled: b.ads.enabled, max: b.ads.max, rotate: b.ads.rotate },
  messages: b.messages.map(({ stage, ar, fr, en }) => ({ stage, ar: ar || "", fr: fr || "", en: en || "" })),
});
const STAGE_NAMES = { ...CUSTOMER_STAGE_LABELS, ...CUSTOMER_EXCEPTION_LABELS };

function BrandPage({ brand, defaults, reload }) {
  const toast = useToast();
  const saved = useMemo(() => toForm(brand), [brand]);
  const [form, setForm] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [stage, setStage] = useState("PRODUCTION");
  const [version, setVersion] = useState(0);
  useEffect(() => setForm(saved), [saved]);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const path = `/customer-tracking/pages/${brand.brandCode}`;
  async function run(request, message) {
    setBusy(true);
    setError("");
    try {
      await request();
      toast(message);
      setVersion((v) => v + 1);
      reload();
    } catch (e) {
      if (!e.stale) setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const save = () => run(() => api(path, { method: "PUT", body: { ...form, ads: { ...form.ads, max: Number(form.ads.max) || 1 }, revision: brand.revision } }), "Tracking page saved.");
  const upload = (slot, file) => {
    const body = new FormData();
    body.append("image", file);
    return run(() => api(`${path}/images/${slot}`, { method: "POST", body }), "Image saved.");
  };
  const remove = (slot) => run(() => api(`${path}/images/${slot}`, { method: "DELETE" }), "Image removed.");
  const message = form.messages.find((m) => m.stage === stage) || { stage, ar: "", fr: "", en: "" };
  const setMessage = (lang, value) => set({ messages: [...form.messages.filter((m) => m.stage !== stage), { ...message, [lang]: value }] });

  return (
    <>
      <ErrorBox error={error} />
      <div className="tp-layout">
        <div>
          <Panel title="Page">
            <div className="form-grid">
              <label className="check-row span-2"><input type="checkbox" className="switch" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} /><span>Customers can open their tracking page<small>When off, every link of this brand answers as unavailable.</small></span></label>
              <Field label="Name on the page" hint={`Empty: ${brand.brandName}.`}><input value={form.displayName} maxLength={120} placeholder={brand.brandName} onChange={(e) => set({ displayName: e.target.value })} /></Field>
              <Field label="Default language"><select value={form.defaultLanguage} onChange={(e) => set({ defaultLanguage: e.target.value })}>{TRACKING_LANGUAGES.map((l) => <option key={l.key} value={l.key}>{l.label}</option>)}</select></Field>
              <div className="field span-2"><span>Logo</span><div className="tp-logo">{brand.logo?.url && <img src={brand.logo.url} alt={`${brand.name} logo`} />}<Upload label={brand.logo?.url ? "Replace logo" : "Upload logo"} busy={busy} onFile={(f) => upload("logo", f)} />{brand.logo?.url && <button type="button" disabled={busy} onClick={() => remove("logo")}>Remove</button>}</div></div>
            </div>
          </Panel>
          <Panel title="Look">
            <div className="form-grid">
              <Color label="Main color" value={form.primaryColor} fallback={brand.brandColor} hint="Road sign, buildings and vehicle." onChange={(primaryColor) => set({ primaryColor })} />
              <Color label="Second color" value={form.accentColor} fallback="#f5b041" hint="Details in the illustration." onChange={(accentColor) => set({ accentColor })} />
              <Field label="What this brand makes" hint="Changes the objects in the studio and workshop."><select value={form.craft} onChange={(e) => set({ craft: e.target.value })}>{CRAFTS.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</select></Field>
              <label className="check-row"><input type="checkbox" checked={form.showProductImages} onChange={(e) => set({ showProductImages: e.target.checked })} /><span>Show catalog photos of the ordered products</span></label>
            </div>
          </Panel>
          <Panel title="Support and links" subtitle="Public. Only what you enter here is shown, never an employee's number.">
            <div className="form-grid">
              <Field label="Support phone"><input type="tel" value={form.support.phone} onChange={(e) => set({ support: { ...form.support, phone: e.target.value } })} /></Field>
              <Field label="Support WhatsApp"><input type="tel" value={form.support.whatsapp} onChange={(e) => set({ support: { ...form.support, whatsapp: e.target.value } })} /></Field>
              <Field label="Support email"><input type="email" value={form.support.email} onChange={(e) => set({ support: { ...form.support, email: e.target.value } })} /></Field>
              <Field label="Website"><input inputMode="url" value={form.website} placeholder="https://" onChange={(e) => set({ website: e.target.value })} /></Field>
              {[["facebook", "Facebook"], ["instagram", "Instagram"], ["tiktok", "TikTok"]].map(([key, label]) => <Field key={key} label={label}><input inputMode="url" value={form.socials[key]} placeholder="https://" onChange={(e) => set({ socials: { ...form.socials, [key]: e.target.value } })} /></Field>)}
              <Field label="Privacy page"><input inputMode="url" value={form.privacyUrl} placeholder="https://" onChange={(e) => set({ privacyUrl: e.target.value })} /></Field>
            </div>
          </Panel>
          <Panel title="Messages" subtitle="Optional. Replace the sentence customers read at a stage; empty keeps the standard one.">
            <div className="tp-messages">
              <Field label="Stage"><select value={stage} onChange={(e) => setStage(e.target.value)}>{Object.entries(STAGE_NAMES).map(([key, label]) => <option key={key} value={key}>{label}{form.messages.some((m) => m.stage === key && (m.ar || m.fr || m.en)) ? " (changed)" : ""}</option>)}</select></Field>
              {TRACKING_LANGUAGES.map((l) => <Field key={l.key} label={l.label}><textarea rows={2} maxLength={400} dir={l.dir} lang={l.key} value={message[l.key]} placeholder={defaults[stage]?.[l.key]} onChange={(e) => setMessage(l.key, e.target.value)} /></Field>)}
            </div>
          </Panel>
          <Panel title="Advertisements" action={<Link to="/marketing/advertisements">Manage advertisements</Link>}>
            <div className="form-grid">
              <label className="check-row span-2"><input type="checkbox" className="switch" checked={form.ads.enabled} onChange={(e) => set({ ads: { ...form.ads, enabled: e.target.checked } })} /><span>Show advertisements under the order<small>Always hidden on cancelled, failed or returning orders and while a problem is open.</small></span></label>
              <Field label="Most advertisements on one page"><input type="number" min="1" max={MAX_ADS_PER_PAGE} value={form.ads.max} onChange={(e) => set({ ads: { ...form.ads, max: e.target.value } })} /></Field>
              <label className="check-row"><input type="checkbox" checked={form.ads.rotate} onChange={(e) => set({ ads: { ...form.ads, rotate: e.target.checked } })} /><span>Rotate between customers<small>Each customer keeps the same selection for the day.</small></span></label>
            </div>
          </Panel>
          <details className="panel ad-more">
            <summary><strong>Own illustrations and address</strong><small>Replace a stage's environment, or use the brand's domain</small></summary>
            <div className="form-grid"><Field label="Tracking address" hint="Only after the domain points to this application. Links then start with it."><input inputMode="url" value={form.publicOrigin} placeholder="https://track.example.com" onChange={(e) => set({ publicOrigin: e.target.value })} /></Field></div>
            <div className="tp-art">
              {CUSTOMER_STAGES.map((key) => {
                const art = brand.artwork.find((a) => a.stage === key);
                return <div key={key}><strong>{CUSTOMER_STAGE_LABELS[key]}</strong>{art ? <img src={art.url} alt="" /> : <small className="muted">Built-in illustration</small>}<span className="button-group"><Upload label={art ? "Replace" : "Upload"} busy={busy} onFile={(f) => upload(key, f)} />{art && <button type="button" disabled={busy} onClick={() => remove(key)}>Remove</button>}</span></div>;
              })}
            </div>
          </details>
        </div>
        <Preview path={path} version={version} dirty={dirty} />
      </div>
      <SaveBar dirty={dirty} busy={busy} onSave={save} onDiscard={() => setForm(saved)} />
    </>
  );
}

function Upload({ label, busy, onFile }) {
  const input = useRef(null);
  return (
    <>
      <button type="button" disabled={busy} onClick={() => input.current.click()}>{label}</button>
      <input ref={input} type="file" hidden accept="image/jpeg,image/png,image/webp" aria-label={label} onChange={(e) => { if (e.target.files[0]) onFile(e.target.files[0]); e.target.value = ""; }} />
    </>
  );
}
function Color({ label, value, fallback, hint, onChange }) {
  return (
    <div className="field">
      <span>{label}</span>
      <div className="tp-color"><input type="color" aria-label={label} value={value || fallback} onChange={(e) => onChange(e.target.value)} />{value ? <button type="button" onClick={() => onChange("")}>Use default</button> : <span className="muted">Default</span>}</div>
      <small>{hint}</small>
    </div>
  );
}

const KINDS = { CUSTOM: "Made to order", PHYSICAL: "Ready-made product", SUBSCRIPTION: "Subscription", SERVICE: "Service" };
const KIND_STAGES = {
  CUSTOM: ["RECEIVED", "CONFIRMED", "PREPARING", "PRODUCTION", "READY", "SHIPPED", "OUT_FOR_DELIVERY", "DELIVERED"],
  PHYSICAL: ["RECEIVED", "CONFIRMED", "PREPARING", "READY", "SHIPPED", "OUT_FOR_DELIVERY", "DELIVERED"],
  SUBSCRIPTION: ["RECEIVED", "CONFIRMED", "PREPARING", "ACTIVE"],
  SERVICE: ["RECEIVED", "CONFIRMED", "PREPARING", "COMPLETED"],
};
// The real page with an invented order, at any stage.
function Preview({ path, version, dirty }) {
  const preview = useApi(`${path}/preview`);
  const [kind, setKind] = useState("CUSTOM");
  const [stage, setStage] = useState("PRODUCTION");
  const ships = ["CUSTOM", "PHYSICAL"].includes(kind);
  const exception = Object.hasOwn(CUSTOMER_EXCEPTION_LABELS, stage);
  const url = preview.data && `${preview.data.url}?${params({ kind, stage: exception ? "" : stage, exception: exception ? stage : "", v: version })}`;
  return (
    <div className="tp-preview">
      <Panel title="Preview" subtitle={dirty ? "Save to see your changes here." : "Sample order, as a customer sees it."} action={url && <a href={url} target="_blank" rel="noopener noreferrer">Open</a>}>
        <div className="modal-body">
          <ErrorBox error={preview.error} />
          <Field label="Order type"><select value={kind} onChange={(e) => { setKind(e.target.value); setStage("PREPARING"); }}>{Object.entries(KINDS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></Field>
          <Field label="Stage"><select value={stage} onChange={(e) => setStage(e.target.value)}>{KIND_STAGES[kind].map((s) => <option key={s} value={s}>{CUSTOMER_STAGE_LABELS[s]}</option>)}{Object.entries(CUSTOMER_EXCEPTION_LABELS).filter(([key]) => ships || key === "CANCELLED").map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></Field>
          {url && <iframe className="phone-frame" title="Tracking page preview" src={url} />}
        </div>
      </Panel>
    </div>
  );
}

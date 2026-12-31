import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Archive, Copy, CopyPlus, ExternalLink, Eye, ImagePlus, Monitor, RotateCcw, Smartphone, Trash2 } from "lucide-react";
import { api, date, money, number, useApi } from "../../api";
import {
  ActionMenu,
  Badge,
  Banner,
  ConfirmDialog,
  DataTable,
  ErrorBox,
  Field,
  Loading,
  Metric,
  Modal,
  PageHeader,
  Panel,
  Tabs,
  useToast,
} from "../../components";
import { Chip, STATUS_TONE, SpendValue, copyText, matchLabel, percent } from "./LandingPages";
import { SectionsTab } from "./SectionsTab";
import { IntegrationsTab } from "./IntegrationsTab";
import { ExternalLanding } from "./external/ExternalLanding";
import { IMAGE_CATEGORIES, LANGUAGES, TEXT_CATEGORIES } from "../../../../shared/landingStudio.js";
import "./landing.css";

// Editor data with a single place to apply server answers.
export function useEditor(id) {
  const [state, setState] = useState({ data: null, error: "", loading: true });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try {
      const data = await api(`/landing-pages/${id}`);
      setState({ data, error: "", loading: false });
    } catch (e) {
      if (!e.stale) setState((s) => ({ ...s, error: e.message, loading: false }));
    }
  }, [id]);
  useEffect(() => {
    load();
  }, [load]);
  // While generations run, refresh so finished images appear by themselves.
  const running = state.data?.generations?.running || 0;
  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(load, 4000);
    return () => clearInterval(timer);
  }, [running, load]);
  const run = useCallback(
    async (fn, { reload = false } = {}) => {
      setBusy(true);
      setError("");
      try {
        const result = await fn();
        if (result?.page) setState({ data: result, error: "", loading: false });
        else if (reload) await load();
        return result ?? true;
      } catch (e) {
        if (!e.stale) setError(e.info?.message || e.message);
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [load],
  );
  return { ...state, busy, error, setError, run, reload: load };
}
export const send = (path, method = "POST", body) => api(path, { method, body });
export const upload = (path, fields, file) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  form.append("image", file);
  return api(path, { method: "POST", body: form });
};

const TABS_STUDIO = [["sections", "Sections"], ["inputs", "Inputs"], ["checkout", "Checkout"], ["integrations", "Integrations"], ["settings", "Settings"], ["performance", "Performance"]];
const TABS_BUILTIN = [["sections", "Sections"], ["checkout", "Checkout"], ["integrations", "Integrations"], ["settings", "Settings"], ["performance", "Performance"]];

export function LandingEditor() {
  const { id } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const [search, setSearch] = useSearchParams();
  const editor = useEditor(id);
  const [preview, setPreview] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [publishReport, setPublishReport] = useState(null);
  if (editor.loading && !editor.data) return <Loading />;
  if (!editor.data) return <ErrorBox error={editor.error || "Landing page not found."} />;
  if (editor.data.page.kind === "EXTERNAL") return <ExternalLanding editor={editor} />;
  const { page, validation, can, ai } = editor.data;
  const builtin = page.kind === "BUILTIN";
  const tabs = builtin ? TABS_BUILTIN : TABS_STUDIO;
  const tab = tabs.some(([k]) => k === search.get("tab")) ? search.get("tab") : "sections";
  const base = `/landing-pages/${page._id}`;
  const archived = page.status === "ARCHIVED";

  async function openPreview() {
    if (builtin) return window.open(page.url, "_blank", "noopener");
    const result = await editor.run(() => send(`${base}/preview-token`));
    if (result?.url) setPreview({ url: result.url, device: "mobile" });
  }
  async function publish() {
    const result = await editor.run(async () => {
      try {
        return await send(`${base}/publish`);
      } catch (e) {
        if (e.status === 422) {
          setPublishReport(await api(`${base}/validation`));
          return undefined;
        }
        throw e;
      }
    });
    if (result?.page) toast(`Version ${result.page.publishedVersionNumber} is live.`);
  }

  return (
    <>
      <PageHeader
        title={page.name}
        back={{ to: "/marketing/landing-pages", label: "Landing pages" }}
        badges={
          <>
            {" "}<Badge tone={STATUS_TONE[page.status]}>{page.status}</Badge>
            {page.publishedVersionNumber && <> <Chip tone="info">{`Live: v${page.publishedVersionNumber}`}</Chip></>}
            {builtin && <> <Badge tone="neutral">Built-in</Badge></>}
          </>
        }
        description={
          <span className="lp-url">
            {page.brandName} ·{" "}
            {page.status === "PUBLISHED" ? <a href={page.url} target="_blank" rel="noopener noreferrer">{page.url}</a> : page.url}
            <button type="button" className="icon-button" aria-label="Copy page address" onClick={() => copyText(page.url, toast)}><Copy size={14} /></button>
          </span>
        }
      >
        <button type="button" onClick={openPreview} disabled={editor.busy}><Eye size={15} aria-hidden="true" /> Preview</button>
        <ActionMenu
          items={[
            { label: "Open live page", icon: ExternalLink, onClick: () => window.open(page.url, "_blank", "noopener"), hidden: page.status !== "PUBLISHED" },
            { label: "Duplicate", icon: CopyPlus, hidden: builtin || !can.manage, onClick: () => setConfirm("duplicate") },
            { label: "Unpublish", icon: RotateCcw, hidden: builtin || page.status !== "PUBLISHED" || !can.publish, onClick: () => setConfirm("unpublish") },
            { label: "Archive", icon: Archive, destructive: true, hidden: builtin || archived || !can.publish, onClick: () => setConfirm("archive") },
            { label: "Restore from archive", icon: RotateCcw, hidden: !archived || !can.publish, onClick: () => editor.run(() => send(`${base}/unarchive`)) },
          ]}
        />
        {!builtin && can.publish && !archived && (
          <button type="button" className="primary" disabled={editor.busy} onClick={publish}>
            {page.status === "PUBLISHED" ? "Publish changes" : "Publish"}
          </button>
        )}
      </PageHeader>
      <div className="lp-banner-row">
        <ErrorBox error={editor.error} />
        {!builtin && !ai.configured && (
          <Banner tone="warning" title={`AI generation is unavailable for ${page.brandName}`}>
            This brand has no OpenAI API key. Add one in <Link to="/settings/ai">Settings → AI Configuration</Link>; other brands' keys are never used.
          </Banner>
        )}
        {!builtin && ai.configured && ai.status === "ERROR" && <Banner tone="critical" title="The brand's OpenAI key was rejected">{ai.message} <Link to="/settings/ai">Update it</Link>.</Banner>}
        {validation.warnings.filter((w) => w.code === "OUTDATED_PRICE").map((w) => (
          <Banner key={`${w.section}${w.device}`} tone="warning" title="Price changed since generation">{w.message}</Banner>
        ))}
        {builtin && <Banner tone="info">This page's design lives in the repository (landing-pages/{page.builtinKey}). Its address, visuals and history stay unchanged; manage its checkout mapping, tracking and integrations here.</Banner>}
        {archived && <Banner tone="info">This page is archived. Restore it to edit or publish it again.</Banner>}
      </div>
      <Tabs label="Editor sections" value={tab} options={tabs} onChange={(key) => setSearch((s) => { const next = new URLSearchParams(s); next.set("tab", key); return next; })} />
      <div style={{ marginTop: 16 }}>
        {tab === "sections" && <SectionsTab editor={editor} />}
        {tab === "inputs" && <InputsTab editor={editor} />}
        {tab === "checkout" && <CheckoutTab editor={editor} />}
        {tab === "integrations" && <IntegrationsTab editor={editor} />}
        {tab === "settings" && <SettingsTab editor={editor} />}
        {tab === "performance" && <PerformanceTab page={page} />}
      </div>

      {preview && (
        <Modal title="Preview" wide className="lp-wide" onClose={() => setPreview(null)}>
          <div className="lp-preview">
            <Tabs label="Device" value={preview.device} onChange={(device) => setPreview({ ...preview, device })}
              options={[["mobile", <><Smartphone size={14} aria-hidden="true" /> Mobile</>], ["desktop", <><Monitor size={14} aria-hidden="true" /> Desktop</>]]} />
            <iframe title="Landing page preview" className={preview.device} src={preview.url} />
            <small className="muted">Draft preview: approved compositions, or the latest image (marked “Not approved”). Orders are disabled. The link expires in one hour.</small>
          </div>
        </Modal>
      )}
      {publishReport && (
        <Modal title="Before publishing" onClose={() => setPublishReport(null)}>
          <div className="modal-body">
            <p>Fix these points, then publish again. The live page is not changed.</p>
            <ul>{publishReport.errors.map((e, i) => <li key={i}>{e.message}</li>)}</ul>
            {publishReport.warnings.length > 0 && (
              <>
                <h3>Also check</h3>
                <ul>{publishReport.warnings.map((w, i) => <li key={i} className="muted">{w.message}</li>)}</ul>
              </>
            )}
            <div className="modal-actions"><button className="primary" onClick={() => setPublishReport(null)}>OK</button></div>
          </div>
        </Modal>
      )}
      {confirm === "unpublish" && (
        <ConfirmDialog title="Unpublish this page?" confirmLabel="Unpublish" destructive busy={editor.busy} onClose={() => setConfirm(null)}
          onConfirm={async () => { await editor.run(() => send(`${base}/unpublish`)); setConfirm(null); }}>
          The address will show “not available” and stop accepting orders. Ads pointing to it keep running in Meta: pause them there if needed. You can publish again at any time.
        </ConfirmDialog>
      )}
      {confirm === "archive" && (
        <ConfirmDialog title="Archive this page?" confirmLabel="Archive" destructive busy={editor.busy} onClose={() => setConfirm(null)}
          onConfirm={async () => { await editor.run(() => send(`${base}/archive`)); setConfirm(null); }}>
          The page is unpublished, its ad set association ends and it leaves the list. Orders, versions and statistics are kept.
        </ConfirmDialog>
      )}
      {confirm === "duplicate" && (
        <ConfirmDialog title="Duplicate this page?" confirmLabel="Duplicate" busy={editor.busy} onClose={() => setConfirm(null)}
          onConfirm={async () => {
            const copy = await editor.run(() => send(`${base}/duplicate`, "POST", {}));
            setConfirm(null);
            if (copy?._id) navigate(`/marketing/landing-pages/${copy._id}`);
          }}>
          A new draft with the same inputs, sections and approved images, its own address, no ad association and empty statistics.
        </ConfirmDialog>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Inputs

export function InputRow({ input, actions, excluded, children }) {
  return (
    <li className={`lp-input${excluded ? " excluded" : ""}`}>
      {input.kind === "IMAGE" ? (
        input.asset ? <img className="lp-input-thumb" src={input.asset.url} alt="" /> : <span className="lp-input-thumb" />
      ) : null}
      <div className="lp-input-body">
        <div className="lp-input-label">{input.label}</div>
        {input.kind === "TEXT" && input.text && <p className="lp-input-text">{input.text}</p>}
        <div className="lp-input-meta">
          <Badge tone="neutral">{(input.kind === "IMAGE" ? IMAGE_CATEGORIES : TEXT_CATEGORIES)[input.category] || input.category}</Badge>
          {input.source !== "MANUAL" && <Badge tone="info">{input.source === "BRAND" ? "From brand" : "From catalog"}</Badge>}
          {children}
        </div>
      </div>
      {actions}
    </li>
  );
}

export function AddInputForm({ kind, onAdd, busy, compact = false }) {
  const [form, setForm] = useState({ label: "", category: kind === "IMAGE" ? "PRODUCT_PHOTO" : "MARKETING_ANGLE", text: "", file: null });
  const fileRef = useRef(null);
  const categories = kind === "IMAGE" ? IMAGE_CATEGORIES : TEXT_CATEGORIES;
  async function submit(event) {
    event.preventDefault();
    const done = await onAdd(form);
    if (done) {
      setForm((f) => ({ ...f, label: "", text: "", file: null }));
      if (fileRef.current) fileRef.current.value = "";
    }
  }
  return (
    <form onSubmit={submit} className={compact ? "lp-steps" : "form-grid"}>
      <Field label="Type">
        <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
          {Object.entries(categories).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </Field>
      <Field label="Name">
        <input required maxLength={120} value={form.label} placeholder={kind === "IMAGE" ? "Stand on a café counter" : "Angle: more followers"} onChange={(e) => setForm({ ...form, label: e.target.value })} />
      </Field>
      {kind === "TEXT" ? (
        <div className="span-2">
          <Field label="Text" hint="Facts only: the AI never adds claims, prices or reviews that are not here.">
            <textarea required rows={3} maxLength={4000} value={form.text} onChange={(e) => setForm({ ...form, text: e.target.value })} />
          </Field>
        </div>
      ) : (
        <Field label="Image" hint="JPEG, PNG or WebP, up to 12 MB.">
          <input ref={fileRef} required type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => setForm({ ...form, file: e.target.files?.[0] || null })} />
        </Field>
      )}
      <div className={compact ? "" : "span-2"}>
        <button disabled={busy}>{kind === "IMAGE" ? <><ImagePlus size={15} aria-hidden="true" /> Add image</> : "Add text"}</button>
      </div>
    </form>
  );
}

function InputsTab({ editor }) {
  const { page, can } = editor.data;
  const base = `/landing-pages/${page._id}`;
  const [editing, setEditing] = useState(null);
  const [library, setLibrary] = useState(false);
  const texts = page.inputs.filter((i) => i.kind === "TEXT");
  const images = page.inputs.filter((i) => i.kind === "IMAGE");
  const excludedIn = (input) => page.sections.filter((s) => s.excludedInputIds.includes(input._id)).length;
  const add = (kind) => (form) =>
    editor.run(() =>
      kind === "IMAGE"
        ? upload(`${base}/inputs/image`, { label: form.label, category: form.category }, form.file)
        : send(`${base}/inputs`, "POST", { label: form.label, category: form.category, text: form.text }),
    );
  const remove = (input) => editor.run(() => send(`${base}/inputs/${input._id}`, "DELETE"));
  const usage = (input) => {
    const n = excludedIn(input);
    return n ? <Chip tone="attention">{`Excluded from ${n} section${n > 1 ? "s" : ""}`}</Chip> : <Chip tone="success">All sections</Chip>;
  };
  return (
    <div className="layout-main-aside">
      <div className="lp-steps">
        <Panel title="Text inputs" subtitle="Everything the AI may say comes from these texts. Inherited inputs update from the brand library and the catalog.">
          <div className="modal-body">
            <ul className="lp-input-list">
              {texts.map((input) => (
                <InputRow key={input._id} input={input}
                  actions={can.manage && (
                    <span className="row-actions">
                      <button type="button" onClick={() => setEditing(input)}>Edit</button>
                      <button type="button" aria-label={`Remove ${input.label}`} onClick={() => remove(input)}><Trash2 size={14} /></button>
                    </span>
                  )}>
                  {usage(input)}
                </InputRow>
              ))}
            </ul>
          </div>
          {can.manage && <div className="panel-section"><AddInputForm kind="TEXT" busy={editor.busy} onAdd={add("TEXT")} /></div>}
        </Panel>
        <Panel title="Image inputs" subtitle="Logos, product photos, lifestyle and design references. Uploaded images stay private to the ERP and OpenAI.">
          {images.length ? (
            <div className="lp-image-grid">
              {images.map((input) => (
                <div key={input._id} className="lp-image-card">
                  {input.asset ? <img src={input.asset.url} alt={input.label} /> : null}
                  <div>
                    <strong>{input.label}</strong>
                    <span className="lp-chips"><Badge tone="neutral">{IMAGE_CATEGORIES[input.category] || input.category}</Badge>{usage(input)}</span>
                    {can.manage && <span className="row-actions"><button type="button" onClick={() => setEditing(input)}>Rename</button><button type="button" aria-label={`Remove ${input.label}`} onClick={() => remove(input)}><Trash2 size={14} /></button></span>}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="modal-body muted">No image yet. Add the product photos and the logo so the AI shows the real product.</p>
          )}
          {can.manage && <div className="panel-section"><AddInputForm kind="IMAGE" busy={editor.busy} onAdd={add("IMAGE")} /></div>}
        </Panel>
      </div>
      <div className="lp-steps">
        <Panel title="How inputs are used">
          <div className="modal-body muted">
            <p>Every section receives all shared inputs, except those you exclude in that section (Sections → Inputs & instructions).</p>
            <p>Excluding an input never deletes it, and it can never come back indirectly: the request contains only the included texts and images, word for word, and the Hero is used as a style reference only if it was made without the excluded inputs.</p>
            <p>By default, ERP prices go only to the Product offer and Final CTA sections.</p>
          </div>
        </Panel>
        <Panel title="Brand library" subtitle="Logos and brand texts every new page of this brand inherits." action={<button type="button" onClick={() => setLibrary(true)}>Manage</button>} />
      </div>
      {editing && <EditInput input={editing} busy={editor.busy} onClose={() => setEditing(null)}
        onSave={async (body) => { if (await editor.run(() => send(`${base}/inputs/${editing._id}`, "PATCH", body))) setEditing(null); }} />}
      {library && <BrandLibrary brandCode={page.brandCode} canManage={can.manage} onClose={() => setLibrary(false)} />}
    </div>
  );
}

function EditInput({ input, onClose, onSave, busy }) {
  const [form, setForm] = useState({ label: input.label, text: input.text, category: input.category });
  const manual = input.source === "MANUAL";
  return (
    <Modal title={`Edit ${input.label}`} onClose={onClose}>
      <form className="modal-body" onSubmit={(e) => { e.preventDefault(); onSave(manual ? (input.kind === "TEXT" ? form : { label: form.label, category: form.category }) : { label: form.label }); }}>
        <Field label="Name"><input required maxLength={120} value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} /></Field>
        {manual && (
          <Field label="Type">
            <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
              {Object.entries(input.kind === "IMAGE" ? IMAGE_CATEGORIES : TEXT_CATEGORIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
        )}
        {input.kind === "TEXT" && (manual ? (
          <Field label="Text"><textarea rows={6} maxLength={4000} value={form.text} onChange={(e) => setForm({ ...form, text: e.target.value })} /></Field>
        ) : (
          <p className="muted">This text is inherited and read live from {input.source === "BRAND" ? "the brand library" : "the catalog"}. Edit it there.</p>
        ))}
        <div className="modal-actions"><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>Save</button></div>
      </form>
    </Modal>
  );
}

function BrandLibrary({ brandCode, canManage, onClose }) {
  const list = useApi(`/landing-pages/brand-resources?brand=${brandCode}`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const act = async (fn) => {
    setBusy(true);
    setError("");
    try {
      await fn();
      list.reload();
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`Brand library · ${brandCode}`} wide onClose={onClose}>
      <div className="modal-body lp-steps">
        <ErrorBox error={error || list.error} />
        <p className="muted">New landing pages of this brand start with these resources. Brand texts are read live by existing pages that inherited them.</p>
        <ul className="lp-input-list">
          {(list.data || []).map((r) => (
            <InputRow key={r._id} input={{ ...r, source: "MANUAL" }}
              actions={canManage && <button type="button" aria-label={`Remove ${r.label}`} onClick={() => act(() => send(`/landing-pages/brand-resources/${r._id}`, "DELETE"))}><Trash2 size={14} /></button>} />
          ))}
          {!list.data?.length && <li className="muted">The library is empty.</li>}
        </ul>
        {canManage && (
          <div className="two-columns">
            <Panel title="Add brand text"><div className="modal-body"><AddInputForm compact kind="TEXT" busy={busy} onAdd={(f) => act(() => send("/landing-pages/brand-resources", "POST", { brandCode, label: f.label, category: f.category, text: f.text }))} /></div></Panel>
            <Panel title="Add brand image"><div className="modal-body"><AddInputForm compact kind="IMAGE" busy={busy} onAdd={(f) => act(() => upload("/landing-pages/brand-resources/image", { brandCode, label: f.label, category: f.category }, f.file))} /></div></Panel>
          </div>
        )}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Checkout

function CheckoutTab({ editor }) {
  const { page, can, integration, builtin } = editor.data;
  const products = useApi("/landing-pages/options");
  const brandProducts = (products.data?.products || []).filter((p) => p.brandCode === page.brandCode);
  const isBuiltin = page.kind === "BUILTIN";
  const [form, setForm] = useState(() =>
    isBuiltin
      ? { products: (integration?.products || []).map((p) => ({ ...p, unitPrice: p.unitPrice ?? "" })), intakeEnabled: integration?.intakeEnabled }
      : { ...page.checkout, offers: page.checkout.offers.map((o) => ({ ...o, unitPrice: o.unitPrice ?? "" })) },
  );
  const list = isBuiltin ? form.products : form.offers;
  const setList = (next) => setForm({ ...form, [isBuiltin ? "products" : "offers"]: next });
  const row = (i, patch) => setList(list.map((o, j) => (j === i ? { ...o, ...patch } : o)));
  const priceOf = (o) => brandProducts.find((p) => p._id === o.catalogItemId)?.price;
  async function save() {
    const clean = (o) => ({ ...o, unitPrice: o.unitPrice === "" || o.unitPrice === null ? null : Number(o.unitPrice) });
    const body = isBuiltin
      ? { products: form.products.map(({ key, label, catalogItemId, unitPrice, shopifyVariantId }) => clean({ key, label: label || key, catalogItemId, unitPrice, shopifyVariantId: shopifyVariantId || "" })), intakeEnabled: form.intakeEnabled }
      : { objective: form.objective, title: form.title, subtitle: form.subtitle, ctaLabel: form.ctaLabel, accentColor: form.accentColor, backgroundColor: form.backgroundColor,
          offers: form.offers.map(({ key, label, description, catalogItemId, unitPrice, shopifyVariantId }) => clean({ key, label, description: description || "", catalogItemId, unitPrice, shopifyVariantId: shopifyVariantId || "" })) };
    await editor.run(() => send(`/landing-pages/${page._id}/checkout`, "PUT", body));
  }
  const keys = isBuiltin ? builtin.productKeys : null;
  return (
    <div className="layout-main-aside">
      <Panel title={isBuiltin ? "Product mapping" : "Offers"} subtitle={isBuiltin ? "Each option of the page's form maps to an ERP catalog item. Changes apply to new orders immediately." : "What the order form sells. The ERP price is used unless you set a page price. Changes go live when you publish."}>
        <div className="table-wrap">
          <table>
            <thead><tr><th>{isBuiltin ? "Page option" : "Offer name"}</th><th>Catalog item</th><th className="num">Page price</th><th>Shopify variant</th><th /></tr></thead>
            <tbody>
              {(isBuiltin ? keys.map((key) => list.find((p) => p.key === key) || { key, catalogItemId: "", unitPrice: "", shopifyVariantId: "", missing: true }) : list).map((o, i) => (
                <tr key={o.key || i}>
                  <td>
                    {isBuiltin ? <code>{o.key}</code> : (
                      <span className="cell-stack">
                        <input aria-label="Offer name" value={o.label} maxLength={120} onChange={(e) => row(i, { label: e.target.value })} />
                        <input aria-label="Offer detail" placeholder="Detail (size, duration…)" value={o.description || ""} maxLength={200} onChange={(e) => row(i, { description: e.target.value })} />
                      </span>
                    )}
                  </td>
                  <td>
                    <select aria-label="Catalog item" value={o.catalogItemId || ""} onChange={(e) => {
                      if (isBuiltin) {
                        const next = keys.map((key) => list.find((p) => p.key === key) || { key, label: key, catalogItemId: "", unitPrice: "", shopifyVariantId: "" });
                        setList(next.map((p) => (p.key === o.key ? { ...p, catalogItemId: e.target.value } : p)).filter((p) => p.catalogItemId));
                      } else row(i, { catalogItemId: e.target.value });
                    }}>
                      <option value="">{isBuiltin ? "Not mapped" : "Choose"}</option>
                      {brandProducts.map((p) => <option key={p._id} value={p._id}>{p.name} · {money(p.price)}</option>)}
                    </select>
                  </td>
                  <td className="num">
                    <input aria-label="Page price" type="number" min="0" step="0.01" placeholder={priceOf(o) != null ? String(priceOf(o)) : "ERP price"} value={o.unitPrice ?? ""} disabled={o.missing}
                      onChange={(e) => (isBuiltin ? setList(list.map((p) => (p.key === o.key ? { ...p, unitPrice: e.target.value } : p))) : row(i, { unitPrice: e.target.value }))} />
                  </td>
                  <td>
                    <input aria-label="Shopify variant ID" inputMode="numeric" value={o.shopifyVariantId || ""} disabled={o.missing}
                      onChange={(e) => (isBuiltin ? setList(list.map((p) => (p.key === o.key ? { ...p, shopifyVariantId: e.target.value } : p))) : row(i, { shopifyVariantId: e.target.value }))} />
                  </td>
                  <td>{!isBuiltin && <button type="button" aria-label="Remove offer" onClick={() => setList(list.filter((_, j) => j !== i))}><Trash2 size={14} /></button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!isBuiltin && can.manage && (
          <div className="panel-section">
            <button type="button" onClick={() => setList([...list, { key: `offer-${Date.now().toString(36)}`, label: "", description: "", catalogItemId: brandProducts[0]?._id || "", unitPrice: "", shopifyVariantId: "" }])}>Add offer</button>
          </div>
        )}
        {can.manage && <div className="panel-footer"><span className="muted">The ERP recomputes every price at order time; images never set prices.</span><button className="primary" disabled={editor.busy} onClick={save}>Save checkout</button></div>}
      </Panel>
      <div className="lp-steps">
        {isBuiltin ? (
          <Panel title="Order intake">
            <div className="modal-body">
              <label className="switch-field"><input type="checkbox" checked={Boolean(form.intakeEnabled)} onChange={(e) => setForm({ ...form, intakeEnabled: e.target.checked })} /> Accept orders from this page</label>
            </div>
          </Panel>
        ) : (
          <Panel title="Form">
            <div className="modal-body lp-steps">
              <Field label="Goal">
                <select value={form.objective} onChange={(e) => setForm({ ...form, objective: e.target.value })}>
                  <option value="ORDER">Product order (quantity, delivery)</option>
                  <option value="LEAD">Lead request (call back)</option>
                </select>
              </Field>
              <Field label="Form title" hint="Empty: the default for the page language."><input maxLength={120} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field>
              <Field label="Form introduction"><textarea rows={2} maxLength={300} value={form.subtitle} onChange={(e) => setForm({ ...form, subtitle: e.target.value })} /></Field>
              <Field label="Button label"><input maxLength={60} value={form.ctaLabel} onChange={(e) => setForm({ ...form, ctaLabel: e.target.value })} /></Field>
              <div className="two-columns">
                <Field label="Accent color"><input type="color" value={form.accentColor} onChange={(e) => setForm({ ...form, accentColor: e.target.value })} /></Field>
                <Field label="Background"><input type="color" value={form.backgroundColor} onChange={(e) => setForm({ ...form, backgroundColor: e.target.value })} /></Field>
              </div>
              <p className="muted">Delivery fields appear when an offered item ships; wilayas and fees come from the ERP's delivery rates.</p>
            </div>
          </Panel>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Settings

function SettingsTab({ editor }) {
  const { page, versions, can } = editor.data;
  const [form, setForm] = useState({ name: page.name, slug: page.slug, language: page.language, seo: { ...page.seo } });
  const [restore, setRestore] = useState(null);
  const locked = Boolean(page.publishedVersionId) || page.kind === "BUILTIN";
  const base = `/landing-pages/${page._id}`;
  return (
    <div className="layout-main-aside">
      <Panel title="Page settings">
        <form className="form-grid" onSubmit={(e) => { e.preventDefault(); editor.run(() => send(`${base}/settings`, "PATCH", { name: form.name, language: form.language, seo: form.seo, ...(locked ? {} : { slug: form.slug }) })); }}>
          <Field label="Name"><input required minLength={2} maxLength={120} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Address" hint={locked ? "Published addresses never change, so ads and links keep working. Duplicate the page for a new address." : "/lp/<address>/"}>
            <input disabled={locked} value={form.slug} pattern="[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?" onChange={(e) => setForm({ ...form, slug: e.target.value.toLowerCase() })} />
          </Field>
          <Field label="Language" hint="Used for generated text and the order form.">
            <select value={form.language} disabled={page.kind === "BUILTIN"} onChange={(e) => setForm({ ...form, language: e.target.value })}>
              {Object.entries(LANGUAGES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>
          </Field>
          <Field label="SEO title"><input maxLength={120} value={form.seo.title} onChange={(e) => setForm({ ...form, seo: { ...form.seo, title: e.target.value } })} /></Field>
          <div className="span-2"><Field label="SEO description"><textarea rows={2} maxLength={300} value={form.seo.description} onChange={(e) => setForm({ ...form, seo: { ...form.seo, description: e.target.value } })} /></Field></div>
          {can.manage && <div className="span-2"><button className="primary" disabled={editor.busy}>Save settings</button></div>}
        </form>
      </Panel>
      <Panel title="Published versions" subtitle="Each publication is an immutable version. Restoring re-publishes an earlier version as a new one; the draft is not changed.">
        <DataTable
          rows={versions}
          empty="Not published yet"
          emptyText="Publishing creates version 1."
          columns={[
            { key: "number", label: "Version", render: (v) => <strong>v{v.number}{v.number === page.publishedVersionNumber ? " · live" : ""}</strong> },
            { key: "publishedAt", label: "Published", render: (v) => <span className="cell-stack"><span>{date(v.publishedAt, true)}</span><small>{v.publishedBy?.name}{v.restoredFromVersionId ? " · restored" : ""}</small></span> },
            { key: "restore", label: "", render: (v) => can.publish && v.number !== page.publishedVersionNumber && page.status !== "ARCHIVED" && <button type="button" onClick={() => setRestore(v)}><RotateCcw size={14} aria-hidden="true" /> Restore</button> },
          ]}
        />
      </Panel>
      {restore && (
        <ConfirmDialog title={`Restore version ${restore.number}?`} confirmLabel="Restore and publish" busy={editor.busy} onClose={() => setRestore(null)}
          onConfirm={async () => { await editor.run(() => send(`${base}/versions/${restore._id}/restore`)); setRestore(null); }}>
          The live page shows version {restore.number} again, as a new version. Its offers must still be sold. Earlier orders keep the version they came from.
        </ConfirmDialog>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Performance

function PerformanceTab({ page }) {
  const [period, setPeriod] = useState("30d");
  const result = useApi(`/landing-pages/${page._id}/performance?period=${period}`);
  const orders = useApi(`/landing-pages/${page._id}/orders`);
  const p = result.data;
  return (
    <div className="lp-steps">
      <div className="list-toolbar" style={{ border: 0, padding: 0 }}>
        <select aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value)}>
          {[["7d", "Last 7 days"], ["30d", "Last 30 days"], ["month", "This month"], ["lastMonth", "Last month"], ["year", "This year"]].map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>
      <ErrorBox error={result.error} />
      {!p ? <Loading /> : (
        <>
          <div className="metrics-grid">
            <Metric label="Visits" value={p.visits} caption="Counted by the ERP, crawlers excluded" />
            <Metric label="Checkouts started" value={p.checkoutStarts} caption={`${percent(p.checkoutRate)} of visits`} />
            <Metric label="Orders submitted" value={p.submitted} caption={`${percent(p.conversionRate)} conversion`} />
            <Metric label="Confirmed by phone" value={p.confirmed} caption={`${percent(p.confirmationRate)} of orders`} />
            <Metric label="Delivered" value={p.delivered} caption={`${percent(p.deliveryRate)} of confirmed`} />
            <Metric label="Delivered revenue" value={p.revenue} format="money" caption={`Confirmed value ${money(p.confirmedValue)}`} />
          </div>
          <Panel title="Advertising">
            <div className="modal-body">
              <dl className="lp-kv">
                <dt>Ad spend</dt><dd><SpendValue spend={p.spend} /></dd>
                <dt>Cost per order</dt><dd>{p.costPerSubmitted == null ? "—" : money(p.costPerSubmitted)}</dd>
                <dt>Cost per confirmed order</dt><dd>{p.costPerConfirmed == null ? "—" : money(p.costPerConfirmed)}</dd>
                <dt>ROAS (delivered)</dt><dd>{p.roas == null ? "—" : `${number(p.roas)}×`}</dd>
                <dt>ROAS (confirmed value)</dt><dd>{p.confirmedRoas == null ? "—" : `${number(p.confirmedRoas)}×`}</dd>
                <dt>Contribution</dt><dd>{p.contribution == null ? "— (needs measured spend and recorded product costs)" : money(p.contribution)}</dd>
              </dl>
              <h3>Where orders came from</h3>
              <div className="lp-chips">
                {Object.entries(p.attribution || {}).map(([k, v]) => <Chip key={k} tone={k === "CONFIGURED_AD_SET" ? "success" : k === "OTHER_AD_SET" ? "attention" : "neutral"}>{`${matchLabel(k)}: ${v}`}</Chip>)}
                {!Object.keys(p.attribution || {}).length && <span className="muted">No orders in this period.</span>}
              </div>
              <p className="muted">“Configured ad set” means the visitor's ad click (with consent) came from the ad set associated with the page. Organic orders are never attributed to an ad set.</p>
            </div>
          </Panel>
        </>
      )}
      <Panel title="Latest orders from this page">
        {orders.error ? <p className="modal-body muted">{orders.error}</p> : (
          <DataTable
            rows={orders.data || []}
            empty="No orders yet"
            columns={[
              { key: "orderNumber", label: "Order", render: (o) => <strong>{o.orderNumber}</strong> },
              { key: "createdAt", label: "Received", render: (o) => date(o.createdAt, true) },
              { key: "confirmation", label: "Confirmation", render: (o) => <Badge>{o.confirmation?.status || "—"}</Badge> },
              { key: "status", label: "Status", render: (o) => <Badge>{o.status}</Badge> },
              { key: "version", label: "Version", render: (o) => o.acquisition?.landingVersion || "—" },
              { key: "attribution", label: "Source", render: (o) => <span className="cell-stack"><span>{matchLabel(o.acquisition?.attributionMatch || "BEFORE_TRACKING")}</span><small>{o.acquisition?.adAssociation?.adSetName || ""}</small></span> },
              { key: "total", label: "Total", align: "end", render: (o) => money(o.totalOrderValue) },
            ]}
          />
        )}
      </Panel>
    </div>
  );
}


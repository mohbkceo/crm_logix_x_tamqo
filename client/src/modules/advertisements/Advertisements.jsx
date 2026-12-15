import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { Archive, ArchiveRestore, Eye, ImagePlus, Pause, Play, Plus, Trash2 } from "lucide-react";
import { api, date, number, params, useApi } from "../../api";
import { ActionMenu, Badge, ConfirmDialog, DataTable, ErrorBox, Field, Loading, Modal, PageHeader, Panel, SaveBar, Tabs, useToast } from "../../components";
import { useBusiness } from "../../app/providers/BusinessContext";
import { brandLabel } from "../../app/providers/OrganizationContext";
import { P, can, useUser } from "../../access";
import { AD_PRIORITIES, CUSTOMER_STAGES, CUSTOMER_STAGE_LABELS } from "../../../../shared/customerTracking.js";
import { PRODUCT_TYPES } from "../../../../shared/workflows.js";
import "./advertisements.css";

const STATE = {
  DRAFT: ["attention", "Draft"],
  ACTIVE: ["success", "Published"],
  SCHEDULED: ["info", "Scheduled"],
  EXPIRED: ["neutral", "Ended"],
  PAUSED: ["neutral", "Paused"],
  ARCHIVED: ["neutral", "Archived"],
};
const PRODUCT_LABELS = { PHYSICAL: "Physical products", CUSTOMIZED: "Customized products", DIGITAL: "Digital products", SERVICE: "Services", SUBSCRIPTION: "Subscriptions", BUNDLE: "Bundles" };
export const StateBadge = ({ state }) => <Badge tone={STATE[state][0]}>{STATE[state][1]}</Badge>;
const contactClicks = (t = {}) => (t.phoneClicks || 0) + (t.whatsappClicks || 0) + (t.websiteClicks || 0);
const brandsText = (ad) => (ad.allBrands ? "All brands" : ad.brandCodes.map(brandLabel).join(", ") || "None yet");
const schedule = (ad) =>
  ad.startsAt || ad.endsAt ? `${ad.startsAt ? date(ad.startsAt) : "Now"} – ${ad.endsAt ? date(ad.endsAt) : "no end"}` : "Always";
const thumb = (image) => image?.variants?.[0]?.url || image?.url;

// Marketing → Advertisements: images shown on customers' tracking pages.
export function Advertisements() {
  const { business } = useBusiness();
  const navigate = useNavigate();
  const [status, setStatus] = useState("");
  const list = useApi(`/advertisements?${params({ status, brand: business === "ALL" ? "" : business })}`);
  const user = useUser();
  return (
    <>
      <PageHeader title="Advertisements" description="Promotional images customers see under their order on its tracking page. Each one has its own contact details.">
        {can(user, P.trackingPages.manage) && <Link className="button-link" to="/settings/tracking-pages">Tracking pages</Link>}
        {list.data?.can.manage && (
          <button type="button" className="primary" onClick={() => navigate("/marketing/advertisements/new")}>
            <Plus size={15} aria-hidden="true" /> Create advertisement
          </button>
        )}
      </PageHeader>
      <ErrorBox error={list.error} />
      <Panel>
        <Tabs className="index-tabs" label="Advertisement status" value={status} onChange={setStatus} options={[["", "All"], ["ACTIVE", "Published"], ["DRAFT", "Drafts"], ["PAUSED", "Paused"], ["ARCHIVED", "Archived"]]} />
        {list.loading && !list.data ? (
          <Loading />
        ) : (
          <DataTable
            rows={list.data?.items}
            empty="No advertisements here"
            emptyText="Upload an image, add a phone number and choose the brand pages that show it."
            onRowClick={(ad) => navigate(`/marketing/advertisements/${ad._id}`)}
            columns={[
              {
                key: "name",
                label: "Advertisement",
                render: (ad) => (
                  <span className="ad-cell">
                    <span className="ad-thumb">{ad.image ? <img src={thumb(ad.image)} alt="" loading="lazy" /> : <ImagePlus size={16} aria-hidden="true" />}</span>
                    <span className="cell-stack">
                      <Link to={`/marketing/advertisements/${ad._id}`}><strong>{ad.name}</strong></Link>
                      <small>{ad.advertiser?.type === "EXTERNAL" ? ad.advertiser.name || "External advertiser" : ad.advertiser?.brandCode ? brandLabel(ad.advertiser.brandCode) : "Internal"}</small>
                    </span>
                  </span>
                ),
              },
              { key: "state", label: "Status", render: (ad) => <StateBadge state={ad.state} /> },
              { key: "brands", label: "Shown on", render: brandsText },
              { key: "schedule", label: "Schedule", render: schedule },
              { key: "impressions", label: "Views (30 d)", align: "end", render: (ad) => number(ad.totals?.impressions) },
              { key: "clicks", label: "Contact clicks (30 d)", align: "end", render: (ad) => number(contactClicks(ad.totals)) },
            ]}
          />
        )}
      </Panel>
    </>
  );
}

// datetime-local ↔ ISO, in the organization's time (UTC+01:00, no DST).
const toInput = (value) => (value ? new Date(+new Date(value) + 3600000).toISOString().slice(0, 16) : "");
const fromInput = (value) => (value ? new Date(`${value}:00+01:00`).toISOString() : null);

const toForm = (ad) => ({
  name: ad?.name || "",
  advertiserType: ad?.advertiser?.type || "BRAND",
  advertiserBrand: ad?.advertiser?.brandCode || "",
  advertiserName: ad?.advertiser?.name || "",
  altText: ad?.altText || "",
  contactName: ad?.contact?.name || "",
  phones: ad?.contact?.phones?.length ? ad.contact.phones : [""],
  whatsapp: ad?.contact?.whatsapp || "",
  website: ad?.contact?.website || "",
  publicApproved: Boolean(ad?.contact?.publicApproval?.at),
  allBrands: Boolean(ad?.allBrands),
  brandCodes: ad?.brandCodes || [],
  productTypes: ad?.productTypes || [],
  stages: ad?.stages || [],
  priority: ad?.priority || 2,
  sortOrder: ad?.sortOrder || 0,
  startsAt: toInput(ad?.startsAt),
  endsAt: toInput(ad?.endsAt),
});
const toBody = (f) => ({
  name: f.name.trim(),
  advertiser: { type: f.advertiserType, brandCode: f.advertiserType === "BRAND" ? f.advertiserBrand || null : null, name: f.advertiserType === "EXTERNAL" ? f.advertiserName : null },
  altText: f.altText,
  contact: { name: f.contactName, phones: f.phones.filter((p) => p.trim()), whatsapp: f.whatsapp.trim(), website: f.website.trim(), publicApproved: f.publicApproved },
  allBrands: f.allBrands,
  brandCodes: f.allBrands ? [] : f.brandCodes,
  productTypes: f.productTypes,
  stages: f.stages,
  priority: Number(f.priority),
  sortOrder: Number(f.sortOrder) || 0,
  startsAt: fromInput(f.startsAt),
  endsAt: fromInput(f.endsAt),
});

export function AdvertisementEditor() {
  const { id } = useParams();
  const creating = id === "new";
  const ad = useApi(creating ? null : `/advertisements/${id}`);
  const options = useApi("/advertisements/options");
  if ((!creating && !ad.data && ad.loading) || !options.data) return <><ErrorBox error={options.error} /><Loading /></>;
  if (!creating && !ad.data) return <ErrorBox error={ad.error} />;
  return <Editor key={id} ad={ad.data} options={options.data} reload={ad.reload} />;
}

function Editor({ ad, options, reload }) {
  const user = useUser();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const { business } = useBusiness();
  const saved = useMemo(() => {
    const form = toForm(ad);
    // A new advertisement starts on the brand being worked on.
    if (!ad) form.brandCodes = business !== "ALL" && options.brands.some((b) => b.code === business) ? [business] : options.brands.length === 1 ? [options.brands[0].code] : [];
    return form;
  }, [ad, business, options]);
  const [form, setForm] = useState(saved);
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  // A draft saved by a failed first publication reopens with the reason.
  const [error, setError] = useState(location.state?.error || "");
  const [dialog, setDialog] = useState("");
  const [dragging, setDragging] = useState(false);
  const input = useRef(null);
  useEffect(() => setForm(saved), [saved]);
  const local = useMemo(() => (file ? URL.createObjectURL(file) : null), [file]);
  useEffect(() => () => local && URL.revokeObjectURL(local), [local]);

  const live = ad?.status === "ACTIVE";
  const mayPublish = can(user, P.advertisements.publish);
  const editable = can(user, P.advertisements.manage) && (!live || mayPublish) && ad?.status !== "ARCHIVED";
  const dirty = Boolean(file) || JSON.stringify(form) !== JSON.stringify(saved);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const toggle = (key, value) => set({ [key]: form[key].includes(value) ? form[key].filter((v) => v !== value) : [...form[key], value] });
  const image = local || ad?.image?.url;

  function choose(next) {
    if (!next) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(next.type) || next.size > 12 * 1024 * 1024) return setError("Upload a JPEG, PNG or WebP image of 12 MB or less.");
    setError("");
    setFile(next);
  }
  // Saves the details and the chosen image, then publishes when asked.
  async function save(publish = false) {
    setBusy(true);
    setError("");
    let current = ad;
    let failure = "";
    try {
      if (!form.name.trim()) throw new Error("Give the advertisement a name.");
      const body = toBody(form);
      if (!current) current = await api("/advertisements", { method: "POST", body });
      else if (JSON.stringify(form) !== JSON.stringify(saved)) current = await api(`/advertisements/${current._id}`, { method: "PATCH", body: { ...body, revision: current.__v } });
      if (file) {
        const data = new FormData();
        data.append("image", file);
        current = await api(`/advertisements/${current._id}/image`, { method: "POST", body: data });
        setFile(null);
      }
      if (publish) await api(`/advertisements/${current._id}/publish`, { method: "POST" });
      toast(publish ? "Advertisement published." : live ? "Saved. Tracking pages show the change now." : "Advertisement saved.");
    } catch (e) {
      failure = e.message;
      setError(failure);
    } finally {
      setBusy(false);
    }
    if (!ad && current) navigate(`/marketing/advertisements/${current._id}`, { replace: true, state: { error: failure } });
    else reload();
  }
  async function act(action, message) {
    setBusy(true);
    setError("");
    try {
      await api(`/advertisements/${ad._id}${action === "delete" ? "" : `/${action}`}`, { method: action === "delete" ? "DELETE" : "POST" });
      toast(message);
      setDialog("");
      if (action === "delete") return navigate("/marketing/advertisements", { replace: true });
      reload();
    } catch (e) {
      setDialog("");
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader back={{ to: "/marketing/advertisements", label: "Advertisements" }} title={ad?.name || "New advertisement"} badges={ad && <StateBadge state={ad.state} />}>
        {ad && mayPublish && (
          <ActionMenu
            items={[
              ad.status !== "ARCHIVED" && ad.status !== "DRAFT" && { label: "Archive", icon: Archive, onClick: () => setDialog("archive") },
              ad.status === "DRAFT" && !ad.publishedAt && { label: "Delete draft", icon: Trash2, destructive: true, onClick: () => setDialog("delete") },
            ]}
          />
        )}
        {ad && <button type="button" disabled={busy || dirty || !ad.image} title={dirty ? "Save your changes first" : undefined} onClick={() => setDialog("preview")}><Eye size={15} aria-hidden="true" /> Preview</button>}
        {live && mayPublish && <button type="button" disabled={busy} onClick={() => act("pause", "Advertisement paused.")}><Pause size={15} aria-hidden="true" /> Pause</button>}
        {ad?.status === "ARCHIVED" && mayPublish && <button type="button" disabled={busy} onClick={() => act("restore", "Advertisement restored as paused.")}><ArchiveRestore size={15} aria-hidden="true" /> Restore</button>}
        {!live && ad?.status !== "ARCHIVED" && mayPublish && <button type="button" className="primary" disabled={busy} onClick={() => save(true)}><Play size={15} aria-hidden="true" /> {busy ? "Working…" : "Publish"}</button>}
      </PageHeader>
      <ErrorBox error={error} />
      {live && !mayPublish && <p className="note">This advertisement is public. Someone who can publish must change or pause it.</p>}
      <fieldset className="ad-editor" disabled={!editable || busy}>
        <div className="ad-main">
          <Panel title="Image" subtitle="Shown whole, exactly as uploaded. Put every word, logo and price inside the image.">
            <div
              className={`ad-drop${dragging ? " is-dragging" : ""}${image ? " has-image" : ""}`}
              onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => { e.preventDefault(); setDragging(false); if (editable) choose(e.dataTransfer.files[0]); }}
            >
              {image ? <img src={image} alt={form.altText || "Advertisement"} /> : <ImagePlus size={26} aria-hidden="true" />}
              <div>
                <button type="button" onClick={() => input.current.click()}>{image ? "Replace image" : "Choose image"}</button>
                <small>{file ? `${file.name}, not saved yet` : image ? `${ad.image.width} × ${ad.image.height}` : "Portrait, square or landscape. JPEG, PNG or WebP, up to 12 MB."}</small>
              </div>
              <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" hidden aria-label="Advertisement image" onChange={(e) => { choose(e.target.files[0]); e.target.value = ""; }} />
            </div>
          </Panel>
          <Panel title="Contact" subtitle="Customers reach these contacts, never the people handling their order.">
            <div className="form-grid">
              {form.phones.map((phone, i) => (
                <Field key={i} label={i ? `Phone ${i + 1}` : "Phone number"}>
                  <input type="tel" value={phone} placeholder="0550 12 34 56" onChange={(e) => set({ phones: form.phones.map((p, k) => (k === i ? e.target.value : p)), publicApproved: false })} />
                </Field>
              ))}
              <Field label="WhatsApp (optional)"><input type="tel" value={form.whatsapp} placeholder="0550 12 34 56" onChange={(e) => set({ whatsapp: e.target.value, publicApproved: false })} /></Field>
              {form.phones.length < 5 && form.phones.at(-1).trim() && <button type="button" className="ad-add" onClick={() => set({ phones: [...form.phones, ""] })}><Plus size={14} aria-hidden="true" /> Add another phone</button>}
              <label className="check-row span-2">
                <input type="checkbox" checked={form.publicApproved} onChange={(e) => set({ publicApproved: e.target.checked })} />
                <span>These numbers may be shown to the public<small>Their owner agreed. Required to publish; asked again whenever a number changes.</small></span>
              </label>
            </div>
          </Panel>
          <details className="panel ad-more">
            <summary><strong>More options</strong><small>Website, schedule, priority, stages and product types</small></summary>
            <div className="form-grid">
              <Field label="Website" hint="Opens when the image is tapped. Nothing about the order is sent."><input type="text" inputMode="url" value={form.website} placeholder="https://" onChange={(e) => set({ website: e.target.value })} /></Field>
              <Field label="Responsible person" hint="Internal. Never shown to customers."><input value={form.contactName} maxLength={120} onChange={(e) => set({ contactName: e.target.value })} /></Field>
              <Field label="Image description" hint="Read aloud to customers who cannot see the image."><input value={form.altText} maxLength={300} onChange={(e) => set({ altText: e.target.value })} /></Field>
              <Field label="Priority" hint="Higher priorities are always chosen first."><select value={form.priority} onChange={(e) => set({ priority: Number(e.target.value) })}>{AD_PRIORITIES.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}</select></Field>
              <Field label="Starts" hint="Empty: as soon as it is published."><input type="datetime-local" value={form.startsAt} onChange={(e) => set({ startsAt: e.target.value })} /></Field>
              <Field label="Ends" hint="Empty: until it is paused."><input type="datetime-local" value={form.endsAt} onChange={(e) => set({ endsAt: e.target.value })} /></Field>
              <Field label="Display order" hint="Lower numbers appear first."><input type="number" min="0" max="10000" value={form.sortOrder} onChange={(e) => set({ sortOrder: e.target.value })} /></Field>
              <fieldset className="span-2 ad-choices"><legend>Only during these order stages</legend><p className="muted">None selected: every stage.</p>{CUSTOMER_STAGES.map((s) => <Choice key={s} checked={form.stages.includes(s)} onChange={() => toggle("stages", s)}>{CUSTOMER_STAGE_LABELS[s]}</Choice>)}</fieldset>
              <fieldset className="span-2 ad-choices"><legend>Only on orders containing</legend><p className="muted">None selected: every order.</p>{PRODUCT_TYPES.map((t) => <Choice key={t} checked={form.productTypes.includes(t)} onChange={() => toggle("productTypes", t)}>{PRODUCT_LABELS[t]}</Choice>)}</fieldset>
            </div>
          </details>
        </div>
        <div className="ad-side">
          <Panel title="Details">
            <div className="modal-body">
              <Field label="Name" hint="Internal. Customers do not see it."><input required value={form.name} maxLength={120} onChange={(e) => set({ name: e.target.value })} /></Field>
              <Field label="Advertiser"><select value={form.advertiserType} onChange={(e) => set({ advertiserType: e.target.value })}><option value="BRAND">One of our brands</option><option value="EXTERNAL">External advertiser</option></select></Field>
              {form.advertiserType === "BRAND" ? (
                <Field label="Promoted brand"><select value={form.advertiserBrand} onChange={(e) => set({ advertiserBrand: e.target.value })}><option value="">Not specified</option>{options.brands.map((b) => <option key={b.code} value={b.code}>{b.name}</option>)}</select></Field>
              ) : (
                <Field label="Business name"><input value={form.advertiserName} maxLength={120} onChange={(e) => set({ advertiserName: e.target.value })} /></Field>
              )}
            </div>
          </Panel>
          <Panel title="Show on" subtitle="Tracking pages of these brands.">
            <div className="modal-body ad-choices stacked">
              {options.allBrands && <Choice checked={form.allBrands} onChange={() => set({ allBrands: !form.allBrands })}>All brands, including new ones</Choice>}
              {!form.allBrands && options.brands.map((b) => <Choice key={b.code} checked={form.brandCodes.includes(b.code)} onChange={() => toggle("brandCodes", b.code)}><i style={{ background: b.color }} />{b.name}</Choice>)}
            </div>
          </Panel>
          {ad && <Results ad={ad} />}
        </div>
      </fieldset>
      <SaveBar dirty={dirty && editable} busy={busy} onSave={() => save(false)} onDiscard={() => { setForm(saved); setFile(null); setError(""); }} saveLabel={ad ? "Save" : "Save draft"} />
      {dialog === "preview" && <Preview ad={ad} brands={options.brands} onClose={() => setDialog("")} />}
      {dialog === "archive" && <ConfirmDialog title="Archive this advertisement?" confirmLabel="Archive" busy={busy} onClose={() => setDialog("")} onConfirm={() => act("archive", "Advertisement archived.")}>It leaves every tracking page now. Its results are kept and it can be restored.</ConfirmDialog>}
      {dialog === "delete" && <ConfirmDialog title="Delete this draft?" confirmLabel="Delete" destructive busy={busy} onClose={() => setDialog("")} onConfirm={() => act("delete", "Draft deleted.")}>The image and details are removed permanently.</ConfirmDialog>}
    </>
  );
}

const Choice = ({ checked, onChange, children }) => (
  <label className="ad-choice"><input type="checkbox" checked={checked} onChange={onChange} /><span>{children}</span></label>
);

const METRICS = [["impressions", "Views"], ["imageClicks", "Image taps"], ["phoneClicks", "Call taps"], ["whatsappClicks", "WhatsApp taps"], ["websiteClicks", "Website taps"]];
function Results({ ad }) {
  return (
    <Panel title="Results" subtitle="Anonymous taps, not sales.">
      <table className="ad-results">
        <thead><tr><th scope="col"><span className="sr-only">Interaction</span></th><th scope="col" className="num">30 days</th><th scope="col" className="num">Total</th></tr></thead>
        <tbody>{METRICS.map(([key, label]) => <tr key={key}><th scope="row">{label}</th><td className="num">{number(ad.recent?.[key])}</td><td className="num">{number(ad.totals?.[key])}</td></tr>)}</tbody>
      </table>
      {ad.byBrand?.length > 1 && <p className="modal-body muted">{ad.byBrand.map((b) => `${brandLabel(b.key)}: ${number(b.impressions)} views, ${number(contactClicks(b))} contact taps`).join(" · ")}</p>}
    </Panel>
  );
}

function Preview({ ad, brands, onClose }) {
  const shown = brands.filter((b) => ad.allBrands || ad.brandCodes.includes(b.code));
  const [brand, setBrand] = useState((shown[0] || brands[0])?.code);
  const preview = useApi(`/advertisements/${ad._id}/preview?${params({ brand })}`);
  return (
    <Modal title="Preview on a tracking page" wide onClose={onClose}>
      <div className="modal-body">
        <ErrorBox error={preview.error} />
        {(shown.length > 1 ? shown : []).length > 0 && <Tabs label="Brand page" value={brand} onChange={setBrand} options={shown.map((b) => [b.code, b.name])} />}
        {preview.data && <iframe className="phone-frame" title="Tracking page preview" src={preview.data.url} />}
        <p className="muted">Sample order. Views and taps in a preview are not counted.</p>
      </div>
    </Modal>
  );
}

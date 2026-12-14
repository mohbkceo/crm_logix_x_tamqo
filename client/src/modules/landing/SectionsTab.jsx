import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Check, History, ImagePlus, LoaderCircle, RefreshCw, ScanSearch, Sparkles, Trash2, Upload, WandSparkles } from "lucide-react";
import { api, date, human, number } from "../../api";
import { Badge, ErrorBox, Field, Loading, Modal, Panel } from "../../components";
import { AddInputForm, InputRow, send, upload } from "./LandingEditor";
import { Chip } from "./LandingPages";
import { SECTIONS } from "../../../../shared/landingStudio.js";

const DEVICES = [["DESKTOP", "Desktop", "desktop"], ["MOBILE", "Mobile", "mobile"]];
const usd = (v) => (v == null ? "—" : `$${Number(v).toFixed(v < 0.1 ? 3 : 2)}`);
const def = Object.fromEntries(SECTIONS.map((s) => [s.key, s]));

function stateOf(slot) {
  if (slot?.running) return ["GENERATING", "info", slot.running.status === "PENDING" ? "Queued" : "Generating"];
  if (slot?.latest?.status === "FAILED" && slot.latest._id !== slot.approved?._id) return ["FAILED", "critical", "Failed"];
  if (slot?.approved) return slot.latest && slot.latest._id !== slot.approved._id && slot.latest.status === "COMPLETED"
    ? ["REVIEW", "attention", "New result to review"]
    : ["APPROVED", "success", "Approved"];
  if (slot?.latest?.status === "COMPLETED") return ["REVIEW", "attention", "Not approved"];
  return ["EMPTY", "neutral", "Not generated"];
}

export function SectionsTab({ editor }) {
  const { page, generations, ai, can } = editor.data;
  const [selected, setSelected] = useState([]);
  const [devices, setDevices] = useState(["DESKTOP", "MOBILE"]);
  const [estimate, setEstimate] = useState(null);
  const [zoom, setZoom] = useState(null);
  if (page.kind === "BUILTIN") return <BuiltinSections sections={editor.data.builtinSections} onZoom={setZoom} zoom={zoom} />;
  const base = `/landing-pages/${page._id}`;
  const sections = page.sections;
  const enabled = sections.filter((s) => s.enabled);
  const canGenerate = can.manage && ai.configured && page.status !== "ARCHIVED";

  async function ask(keys) {
    const body = { sections: keys, devices };
    const result = await editor.run(() => send(`${base}/generate/estimate`, "POST", body));
    if (result && result !== true) setEstimate({ ...result, body });
  }
  async function confirmGenerate() {
    const done = await editor.run(() => send(`${base}/generate`, "POST", { ...estimate.body, confirmEstimateUsd: estimate.estimateUsd }), { reload: true });
    if (done) {
      setEstimate(null);
      setSelected([]);
    }
  }
  async function move(key, delta) {
    const order = [...sections].sort((a, b) => a.order - b.order).map((s) => s.key);
    const i = order.indexOf(key);
    const j = i + delta;
    if (j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j], order[i]];
    await editor.run(() => send(`${base}/sections/order`, "POST", { keys: order }));
  }

  return (
    <div className="lp-steps">
      <Panel
        title="Generate with AI"
        subtitle={ai.configured
          ? `${page.brandName} · ${ai.model} · ${ai.quality} quality · about ${usd(ai.estimatePerImageUsd)} per image (estimate). Seven sections × desktop and mobile = 14 images.`
          : "Add an OpenAI key for this brand in Settings → AI Configuration to generate."}
        action={
          <div className="button-group">
            <select aria-label="Devices" value={devices.join(",")} onChange={(e) => setDevices(e.target.value.split(","))}>
              <option value="DESKTOP,MOBILE">Desktop + mobile</option>
              <option value="DESKTOP">Desktop only</option>
              <option value="MOBILE">Mobile only</option>
            </select>
            {selected.length > 0 && <button type="button" disabled={!canGenerate || editor.busy} onClick={() => ask(selected)}>Generate selected ({selected.length})</button>}
            <button type="button" className="primary" disabled={!canGenerate || editor.busy || !enabled.length} onClick={() => ask([])}>
              <Sparkles size={15} aria-hidden="true" /> Generate all sections
            </button>
          </div>
        }
      >
        {generations.running > 0 && (
          <p className="modal-body muted"><LoaderCircle size={14} className="spin" aria-hidden="true" /> {generations.running} image{generations.running > 1 ? "s" : ""} in progress. You can leave this page: generation continues on the server.</p>
        )}
      </Panel>
      <div className="lp-sections">
        {[...sections].sort((a, b) => a.order - b.order).map((section, index) => (
          <SectionCard
            key={section.key}
            editor={editor}
            section={section}
            index={index}
            total={sections.length}
            slots={generations.sections[section.key]}
            selected={selected.includes(section.key)}
            onSelect={(on) => setSelected((list) => (on ? [...list, section.key] : list.filter((k) => k !== section.key)))}
            onMove={(delta) => move(section.key, delta)}
            canGenerate={canGenerate}
            onGenerate={(device) => editor.run(() => send(`${base}/generate`, "POST", { sections: [section.key], devices: [device] }), { reload: true })}
            onZoom={setZoom}
          />
        ))}
      </div>
      {estimate && (
        <Modal title="Generate images" onClose={() => setEstimate(null)}>
          <div className="modal-body lp-steps">
            <p>
              <strong>{estimate.images} image{estimate.images > 1 ? "s" : ""}</strong> with {estimate.model} ({estimate.quality}) on {page.brandName}'s OpenAI account.
              Estimated cost: <strong>{usd(estimate.estimateUsd)}</strong> (list prices; OpenAI bills the actual usage).
            </p>
            <ul className="lp-input-list">
              {estimate.jobs.map((j) => (
                <li key={j.sectionKey + j.device} className="lp-input">
                  <div className="lp-input-body">
                    <div className="lp-input-label">{def[j.sectionKey].label} · {human(j.device)}</div>
                    <p className="lp-input-text">{j.texts} text input{j.texts === 1 ? "" : "s"}, {j.images} image{j.images === 1 ? "" : "s"}{j.heroReference ? ", Hero as style reference" : ""}</p>
                  </div>
                  <span className="muted lp-num">{usd(j.estimatedUsd)}</span>
                </li>
              ))}
            </ul>
            {estimate.limitUsd != null && <p className="muted">Monthly limit for this brand: {usd(estimate.limitUsd)}.</p>}
            <p className="muted">Approved images are not replaced: new results wait for your review.</p>
            <ErrorBox error={editor.error} />
            <div className="modal-actions">
              <button type="button" onClick={() => setEstimate(null)}>Cancel</button>
              <button type="button" className="primary" disabled={editor.busy} onClick={confirmGenerate}>Generate {estimate.images} image{estimate.images > 1 ? "s" : ""}</button>
            </div>
          </div>
        </Modal>
      )}
      {zoom && <Modal title={zoom.title} wide onClose={() => setZoom(null)}><div className="modal-body"><img src={zoom.url} alt={zoom.title} style={{ width: "100%", borderRadius: 8 }} /></div></Modal>}
    </div>
  );
}

function SectionCard({ editor, section, index, total, slots, selected, onSelect, onMove, canGenerate, onGenerate, onZoom }) {
  const { page, can } = editor.data;
  const info = def[section.key];
  const base = `/landing-pages/${page._id}`;
  const [history, setHistory] = useState(null);
  return (
    <article className={`lp-section${section.enabled ? "" : " disabled"}`} aria-labelledby={`section-${section.key}`}>
      <div className="lp-section-head">
        {can.manage && (
          <span className="lp-order">
            <button type="button" aria-label={`Move ${info.label} up`} disabled={index === 0 || editor.busy} onClick={() => onMove(-1)}><ArrowUp size={13} /></button>
            <button type="button" aria-label={`Move ${info.label} down`} disabled={index === total - 1 || editor.busy} onClick={() => onMove(1)}><ArrowDown size={13} /></button>
          </span>
        )}
        <label className="check-row" title="Select for generation">
          <input type="checkbox" disabled={!section.enabled} checked={selected} onChange={(e) => onSelect(e.target.checked)} aria-label={`Select ${info.label}`} />
        </label>
        <div className="lp-section-title">
          <h3 id={`section-${section.key}`}>{index + 1}. {info.label}</h3>
          <p>{info.objective}</p>
        </div>
        <span className="lp-chips">
          {DEVICES.map(([device, label]) => {
            const [, tone, text] = stateOf(slots?.[device]);
            return <Chip key={device} tone={tone}>{`${label}: ${text}`}</Chip>;
          })}
        </span>
        {can.manage && (
          <label className="switch-field">
            <input type="checkbox" checked={section.enabled} disabled={editor.busy}
              onChange={(e) => editor.run(() => send(`${base}/sections/${section.key}`, "PATCH", { enabled: e.target.checked }))} />
            Shown
          </label>
        )}
      </div>
      {section.enabled && (
        <div className="lp-devices">
          {DEVICES.map(([device, label, css]) => (
            <DeviceSlot key={device} editor={editor} section={section} device={device} label={label} css={css} slot={slots?.[device]}
              canGenerate={canGenerate} onGenerate={() => onGenerate(device)} onHistory={() => setHistory(device)} onZoom={onZoom} />
          ))}
        </div>
      )}
      {section.enabled && <SectionInputs editor={editor} section={section} />}
      {history && <HistoryModal editor={editor} section={section} device={history} onClose={() => setHistory(null)} />}
    </article>
  );
}

function DeviceSlot({ editor, section, label, css, slot, canGenerate, onGenerate, onHistory, onZoom }) {
  const { page, can } = editor.data;
  const base = `/landing-pages/${page._id}`;
  const shown = slot?.approved || (slot?.latest?.status === "COMPLETED" ? slot.latest : null);
  const review = slot?.latest?.status === "COMPLETED" && slot.latest._id !== slot?.approved?._id ? slot.latest : null;
  const failed = slot?.latest?.status === "FAILED" && slot.latest._id !== slot?.approved?._id ? slot.latest : null;
  const image = review || shown;
  return (
    <div className="lp-device">
      <div className="lp-device-head">
        <span>{label}</span>
        <span className="row-actions">
          {slot?.count > 0 && <button type="button" onClick={onHistory}><History size={14} aria-hidden="true" /> History ({slot.count})</button>}
        </span>
      </div>
      <div className={`lp-frame ${css}`}>
        {slot?.running ? (
          <div className="lp-busy"><LoaderCircle className="spin" size={20} aria-hidden="true" />{slot.running.status === "PENDING" ? "Queued" : "Generating…"}</div>
        ) : image?.asset ? (
          <button type="button" className="lp-zoom" aria-label={`Enlarge ${label.toLowerCase()} image`} onClick={() => onZoom({ url: image.asset.url, title: `${def[section.key].label} · ${label}` })}>
            <img src={image.asset.variants?.[0]?.url || image.asset.url} alt="" loading="lazy" />
          </button>
        ) : (
          <span>{failed ? "" : "No image yet"}</span>
        )}
        {review && !slot?.running && <span className="lp-flag"><Badge tone="attention">{slot?.approved ? "New · not approved" : "Not approved"}</Badge></span>}
      </div>
      {failed && !slot?.running && (
        <p className="field-error" role="alert">{failed.error?.message}{failed.error?.ambiguous ? " It may have been billed, so it was not retried automatically." : ""}</p>
      )}
      {can.manage && page.status !== "ARCHIVED" && (
        <div className="row-actions">
          {review && <button type="button" className="primary" disabled={editor.busy} onClick={() => editor.run(() => send(`${base}/generations/${review._id}/approve`))}><Check size={14} aria-hidden="true" /> Approve</button>}
          {failed && <button type="button" disabled={editor.busy || !canGenerate} onClick={() => editor.run(() => send(`${base}/generations/${failed._id}/retry`), { reload: true })}><RefreshCw size={14} aria-hidden="true" /> Retry</button>}
          <button type="button" disabled={!canGenerate || editor.busy || Boolean(slot?.running)} onClick={onGenerate}>
            <Sparkles size={14} aria-hidden="true" /> {slot?.count ? "Regenerate" : "Generate"}
          </button>
        </div>
      )}
    </div>
  );
}

function SectionInputs({ editor, section }) {
  const { page, can } = editor.data;
  const base = `/landing-pages/${page._id}`;
  const [form, setForm] = useState({ instructions: section.instructions, headline: section.headline, altText: section.altText });
  const [request, setRequest] = useState(null);
  const [adding, setAdding] = useState(null);
  useEffect(() => setForm({ instructions: section.instructions, headline: section.headline, altText: section.altText }), [section.instructions, section.headline, section.altText]);
  const excluded = new Set(section.excludedInputIds);
  const included = page.inputs.filter((i) => !excluded.has(i._id)).length + section.localInputs.length;
  const dirty = form.instructions !== section.instructions || form.headline !== section.headline || form.altText !== section.altText;
  const toggle = (input, exclude) => editor.run(() => send(`${base}/sections/${section.key}/exclusions`, "POST", { inputId: input._id, excluded: exclude }));
  async function showRequest(device) {
    try {
      setRequest({ device, ...(await api(`${base}/sections/${section.key}/request?device=${device}`)) });
    } catch (e) {
      editor.setError(e.message);
    }
  }
  return (
    <details className="lp-details">
      <summary>Inputs & instructions <Chip>{`${included} input${included === 1 ? "" : "s"} used`}</Chip>{section.instructions && <Badge tone="info">Instructions</Badge>}</summary>
      <div className="lp-details-body">
        <div className="lp-steps">
          <strong>Shared inputs</strong>
          <ul className="lp-input-list">
            {page.inputs.map((input) => {
              const off = excluded.has(input._id);
              return (
                <InputRow key={input._id} input={input} excluded={off}
                  actions={can.manage && (
                    <label className="switch-field" title={off ? "Restore this input for this section" : "Exclude this input from this section"}>
                      <input type="checkbox" checked={!off} disabled={editor.busy} onChange={(e) => toggle(input, !e.target.checked)} aria-label={`Use ${input.label} in ${def[section.key].label}`} />
                      {off ? "Excluded" : "Used"}
                    </label>
                  )} />
              );
            })}
          </ul>
          <strong>Only for this section</strong>
          <ul className="lp-input-list">
            {section.localInputs.map((input) => (
              <InputRow key={input._id} input={input}
                actions={can.manage && <button type="button" aria-label={`Remove ${input.label}`} onClick={() => editor.run(() => send(`${base}/sections/${section.key}/inputs/${input._id}`, "DELETE"))}><Trash2 size={14} /></button>} />
            ))}
            {!section.localInputs.length && <li className="muted">None.</li>}
          </ul>
          {can.manage && (
            <div className="row-actions">
              <button type="button" onClick={() => setAdding(adding === "TEXT" ? null : "TEXT")}>Add text</button>
              <button type="button" onClick={() => setAdding(adding === "IMAGE" ? null : "IMAGE")}><ImagePlus size={14} aria-hidden="true" /> Add image</button>
            </div>
          )}
          {adding && (
            <AddInputForm compact kind={adding} busy={editor.busy}
              onAdd={(f) => editor.run(() => adding === "IMAGE"
                ? upload(`${base}/sections/${section.key}/inputs/image`, { label: f.label, category: f.category }, f.file)
                : send(`${base}/sections/${section.key}/inputs`, "POST", { label: f.label, category: f.category, text: f.text }))
                .then((r) => { if (r) setAdding(null); return r; })} />
          )}
        </div>
        <div className="lp-steps">
          <Field label="Instructions for this section" hint="Composition, mood, what to emphasize. Facts belong in inputs.">
            <textarea rows={4} maxLength={2000} disabled={!can.manage} value={form.instructions} onChange={(e) => setForm({ ...form, instructions: e.target.value })} />
          </Field>
          {section.key !== "hero" && (
            <label className="switch-field">
              <input type="checkbox" disabled={!can.manage} checked={section.useHeroReference}
                onChange={(e) => editor.run(() => send(`${base}/sections/${section.key}`, "PATCH", { useHeroReference: e.target.checked }))} />
              Use the approved Hero as style reference (skipped automatically if the Hero used an input excluded here)
            </label>
          )}
          <Field label="Headline (for screen readers and search engines)" hint="The text the image shows, written out.">
            <input maxLength={200} disabled={!can.manage} value={form.headline} onChange={(e) => setForm({ ...form, headline: e.target.value })} />
          </Field>
          <Field label="Image description (alt text)">
            <input maxLength={300} disabled={!can.manage} value={form.altText} onChange={(e) => setForm({ ...form, altText: e.target.value })} />
          </Field>
          <div className="row-actions">
            {can.manage && <button type="button" className={dirty ? "primary" : ""} disabled={!dirty || editor.busy} onClick={() => editor.run(() => send(`${base}/sections/${section.key}`, "PATCH", form))}>Save</button>}
            <button type="button" onClick={() => showRequest("MOBILE")}><ScanSearch size={14} aria-hidden="true" /> Exact request (mobile)</button>
            <button type="button" onClick={() => showRequest("DESKTOP")}>Exact request (desktop)</button>
          </div>
          {can.manage && <ReplaceImage editor={editor} section={section} />}
        </div>
      </div>
      {request && <RequestModal request={request} section={section} onClose={() => setRequest(null)} />}
    </details>
  );
}

function ReplaceImage({ editor, section }) {
  const base = `/landing-pages/${editor.data.page._id}`;
  const [device, setDevice] = useState("MOBILE");
  const [file, setFile] = useState(null);
  return (
    <form className="row-actions" onSubmit={async (e) => {
      e.preventDefault();
      if (file && (await editor.run(() => upload(`${base}/sections/${section.key}/upload`, { device }, file)))) setFile(null);
    }}>
      <select aria-label="Device" value={device} onChange={(e) => setDevice(e.target.value)}>
        <option value="MOBILE">Mobile</option>
        <option value="DESKTOP">Desktop</option>
      </select>
      <input type="file" aria-label="Replacement image" accept="image/jpeg,image/png,image/webp" onChange={(e) => setFile(e.target.files?.[0] || null)} />
      <button disabled={!file || editor.busy}><Upload size={14} aria-hidden="true" /> Replace manually</button>
    </form>
  );
}

function RequestModal({ request, section, onClose }) {
  const m = request.manifest;
  return (
    <Modal title={`${def[section.key].label} · ${human(request.device)}: exact request`} wide onClose={onClose}>
      <div className="modal-body lp-manifest">
        <p className="muted">This is what the next generation sends to OpenAI: nothing else. Excluded inputs are absent from the text and the images.</p>
        <div>
          <strong>Text inputs ({m.textInputs.length})</strong>
          <div className="lp-chips">{m.textInputs.map((t) => <Chip key={t.id} tone={t.local ? "info" : "neutral"}>{t.label}</Chip>)}</div>
        </div>
        <div>
          <strong>Images ({m.imageInputs.length + (m.heroReference ? 1 : 0)})</strong>
          <div className="lp-chips">
            {m.heroReference && <Badge tone="success">Hero style reference</Badge>}
            {m.imageInputs.map((i) => <Chip key={i.id} tone={i.local ? "info" : "neutral"}>{i.label}</Chip>)}
          </div>
          {m.heroReferenceNote && <p className="muted">{m.heroReferenceNote}</p>}
        </div>
        {m.priceSnapshot?.length > 0 && <p>Prices (ERP): {m.priceSnapshot.map((p) => `${p.label} ${number(p.price)}`).join(", ")}</p>}
        <div><strong>Prompt</strong><pre>{request.prompt}</pre></div>
      </div>
    </Modal>
  );
}

function HistoryModal({ editor, section, device, onClose }) {
  const base = `/landing-pages/${editor.data.page._id}`;
  const [items, setItems] = useState(null);
  const [error, setError] = useState("");
  const [compare, setCompare] = useState([]);
  const [editing, setEditing] = useState(null);
  const [details, setDetails] = useState(null);
  const load = () => api(`${base}/generations?section=${section.key}&device=${device}`).then(setItems, (e) => setError(e.message));
  useEffect(() => {
    load();
  }, []);
  const act = async (fn) => {
    const result = await editor.run(fn, { reload: true });
    if (result) load();
    return result;
  };
  const pair = (items || []).filter((g) => compare.includes(g._id));
  return (
    <Modal title={`${def[section.key].label} · ${human(device)} history`} wide className="lp-wide" onClose={onClose}>
      <div className="modal-body lp-steps">
        <ErrorBox error={error || editor.error} />
        <p className="muted">Approve any completed image to use it (restoring an earlier one is approving it again). Select two images to compare them. Other sections are never affected.</p>
        {pair.length === 2 && (
          <div className="lp-compare">{pair.map((g) => <figure key={g._id} style={{ margin: 0 }}><img src={g.asset?.url} alt="" /><figcaption className="muted">{date(g.createdAt, true)} · {human(g.mode)}</figcaption></figure>)}</div>
        )}
        {!items ? <Loading /> : (
          <div className="lp-history">
            {items.map((g) => (
              <div key={g._id} className={`lp-history-item${g.approved ? " approved" : ""}${compare.includes(g._id) ? " selected" : ""}`}>
                <div className={`lp-frame ${device === "MOBILE" ? "mobile" : "desktop"}`}>
                  {g.asset ? <img src={g.asset.variants?.[0]?.url || g.asset.url} alt="" loading="lazy" /> : <span>{human(g.status)}</span>}
                </div>
                <div>
                  <span className="lp-chips">
                    <Badge tone={g.approved ? "success" : g.status === "FAILED" ? "critical" : g.status === "COMPLETED" ? "neutral" : "info"}>{g.approved ? "Approved" : g.status}</Badge>
                    <Badge tone="neutral">{g.mode === "UPLOAD" ? "Uploaded" : g.mode === "EDIT" ? "Edit" : "Generated"}</Badge>
                  </span>
                  <span className="muted">{date(g.createdAt, true)}{g.requestedBy ? ` · ${g.requestedBy}` : ""}</span>
                  {g.mode !== "UPLOAD" && <span className="muted">Cost: {usd(g.cost?.recordedUsd ?? g.cost?.estimatedUsd)}{g.cost?.recordedUsd == null ? " (estimate)" : ""}</span>}
                  {g.editInstructions && <span className="muted">“{g.editInstructions}”</span>}
                  {g.error?.message && <span className="field-error">{g.error.message}</span>}
                  <span className="row-actions">
                    {g.status === "COMPLETED" && !g.approved && <button type="button" disabled={editor.busy} onClick={() => act(() => send(`${base}/generations/${g._id}/approve`))}><Check size={13} aria-hidden="true" /> Approve</button>}
                    {g.status === "COMPLETED" && <button type="button" disabled={editor.busy} onClick={() => setEditing(g)}><WandSparkles size={13} aria-hidden="true" /> Edit</button>}
                    {g.status === "FAILED" && <button type="button" disabled={editor.busy} onClick={() => act(() => send(`${base}/generations/${g._id}/retry`))}>Retry</button>}
                    {g.status === "PENDING" && <button type="button" disabled={editor.busy} onClick={() => act(() => send(`${base}/generations/${g._id}/cancel`))}>Cancel</button>}
                    {g.asset && <label className="check-row"><input type="checkbox" checked={compare.includes(g._id)} onChange={(e) => setCompare((c) => (e.target.checked ? [...c.slice(-1), g._id] : c.filter((x) => x !== g._id)))} /> Compare</label>}
                    {g.mode !== "UPLOAD" && <button type="button" className="button-plain" onClick={() => setDetails(g)}>Inputs used</button>}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      {editing && (
        <EditImage busy={editor.busy} onClose={() => setEditing(null)}
          onSubmit={async (instructions) => { if (await act(() => send(`${base}/generations/${editing._id}/edit`, "POST", { instructions }))) setEditing(null); }} />
      )}
      {details && <RequestModal request={{ device, manifest: details.manifest || { textInputs: [], imageInputs: [] }, prompt: details.prompt || "" }} section={section} onClose={() => setDetails(null)} />}
    </Modal>
  );
}

function EditImage({ onSubmit, onClose, busy }) {
  const [text, setText] = useState("");
  return (
    <Modal title="Edit this image" onClose={onClose}>
      <form className="modal-body" onSubmit={(e) => { e.preventDefault(); onSubmit(text); }}>
        <Field label="What should change?" hint="Only this change is applied; the rest of the image is kept. The result is a new version to review.">
          <textarea required minLength={3} rows={4} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} placeholder="Make the headline larger and move the product to the left." />
        </Field>
        <div className="modal-actions"><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>Edit image</button></div>
      </form>
    </Modal>
  );
}

function BuiltinSections({ sections, onZoom, zoom }) {
  return (
    <div className="lp-sections">
      {sections.map((s, i) => (
        <article key={s.key} className="lp-section">
          <div className="lp-section-head"><div className="lp-section-title"><h3>{i + 1}. {s.headline || s.label}</h3><p>{s.altText}</p></div><Badge tone="success">Live</Badge></div>
          <div className="lp-devices">
            {[["desktop", "Desktop", s.desktop], ["mobile", "Mobile", s.mobile]].map(([css, label, img]) => (
              <div key={css} className="lp-device">
                <div className="lp-device-head">{label}</div>
                <div className={`lp-frame ${css}`} style={img?.width ? { aspectRatio: `${img.width} / ${img.height}` } : undefined}>
                  <button type="button" className="lp-zoom" aria-label={`Enlarge ${label}`} onClick={() => onZoom({ url: img.url, title: `${s.headline} · ${label}` })}><img src={img.url} alt="" loading="lazy" /></button>
                </div>
              </div>
            ))}
          </div>
        </article>
      ))}
      {!sections.length && <p className="muted">The built-in page's sections could not be read from the repository.</p>}
      {zoom && <Modal title={zoom.title} wide onClose={() => onZoom(null)}><div className="modal-body"><img src={zoom.url} alt={zoom.title} style={{ width: "100%" }} /></div></Modal>}
    </div>
  );
}

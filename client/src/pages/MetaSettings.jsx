import { useState } from "react";
import { ExternalLink, KeyRound, Pencil, Plus, RefreshCw, Send, ShieldCheck } from "lucide-react";
import { api, date, human, params, useApi } from "../api";
import {
  Badge,
  DataTable,
  ErrorBox,
  Field,
  Loading,
  Modal,
  Pagination,
  Panel,
} from "../components";
import { useBusiness } from "../app/providers/BusinessContext";

const eventLabels = {
  PageView: "Page visit",
  ViewContent: "Offer viewed",
  InitiateCheckout: "Checkout started",
  Lead: "Order request submitted (Lead)",
  OrderSubmitted: "Order request submitted (OrderSubmitted)",
};
const emptyProfile = {
  name: "",
  accountId: "",
  pixelId: "",
  graphVersion: "v27.0",
  browserEnabled: true,
  serverEnabled: false,
  mode: "TEST",
  testEventCode: "",
  domains: [],
  disabled: false,
};
const emptyPage = {
  name: "",
  url: "",
  profileId: null,
  events: ["PageView"],
  enabled: false,
  intakeEnabled: false,
  landingVersion: "",
  sourceId: null,
  products: [],
  telegramDestinationIds: [],
  shopifyEnabled: false,
};
// Only the editable fields are sent back; server-managed state is not.
const PROFILE_FIELDS = Object.keys(emptyProfile);
const PAGE_FIELDS = Object.keys(emptyPage);
const pick = (value, keys) => Object.fromEntries(keys.map((k) => [k, value[k] ?? emptyPage[k] ?? emptyProfile[k]]));

function AssetPicker({ path, label, selected, onSelect }) {
  const [cursor, setCursor] = useState("");
  const result = useApi(
    path + (cursor ? "?after=" + encodeURIComponent(cursor) : ""),
    { keepPreviousData: false },
  );
  return (
    <div>
      <Field label={label}>
        <select
          disabled={result.loading}
          value={
            result.data?.items.some((item) => item.id === selected)
              ? selected
              : ""
          }
          onChange={(e) =>
            onSelect(
              result.data.items.find((item) => item.id === e.target.value),
            )
          }
        >
          <option value="" disabled>
            {result.loading ? "Loading assets…" : "Select from Meta"}
          </option>
          {result.data?.items.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name} · {item.id}
            </option>
          ))}
        </select>
      </Field>
      <ErrorBox error={result.error} />
      {result.data && !result.data.items.length && (
        <small>No accessible assets found.</small>
      )}
      <div className="row-actions">
        {result.data?.after && (
          <button type="button" onClick={() => setCursor(result.data.after)}>
            More results
          </button>
        )}
        {cursor && (
          <button type="button" onClick={() => setCursor("")}>
            First results
          </button>
        )}
        <button type="button" onClick={result.reload}>
          Refresh list
        </button>
      </div>
    </div>
  );
}

function Editor({ type, initial, data, base, onClose, onSaved }) {
  const [draft, setDraft] = useState(() =>
    type === "pages" ? { ...emptyPage, ...initial } : { ...emptyProfile, ...initial },
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [browse, setBrowse] = useState(
    type === "profiles" && data.hasCredential && !initial._id,
  );
  const [create, setCreate] = useState(false);
  const [pixelName, setPixelName] = useState("");
  const [createdPixel, setCreatedPixel] = useState("");
  const [removing, setRemoving] = useState(false);
  const [pickedAccount, setPickedAccount] = useState(initial.accountId || "");
  const [refreshKey, refreshPixels] = useState(0);
  const set = (key, value) => setDraft((old) => ({ ...old, [key]: value }));
  const isPage = type === "pages";
  const linked = data.pages
    .filter((p) => p.profileId === draft._id)
    .map((p) => p.name);
  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const body = pick(draft, type === "pages" ? PAGE_FIELDS : PROFILE_FIELDS);
      if (type === "pages")
        body.products = draft.products.map((m) => ({
          ...m,
          unitPrice: m.unitPrice === "" || m.unitPrice == null ? null : Number(m.unitPrice),
        }));
      await api(base + "/" + type + "/" + (draft._id || "new"), {
        method: "PUT",
        body: { ...body, revision: data.revision },
      });
      onSaved();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function createPixel() {
    setBusy(true);
    setError("");
    setCreatedPixel("");
    try {
      const pixel = await api(base + "/accounts/" + pickedAccount + "/pixels", {
        method: "POST",
        body: { name: pixelName },
      });
      setDraft((old) => ({
        ...old,
        name: old.name || pixel.name,
        pixelId: pixel.id,
        accountId: pickedAccount,
      }));
      setCreatedPixel(
        "Created pixel " +
          pixel.id +
          " in Meta. Save the profile to use it here.",
      );
      setCreate(false);
      refreshPixels((n) => n + 1);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    setBusy(true);
    setError("");
    try {
      await api(base + "/" + type + "/" + draft._id, {
        method: "DELETE",
        body: { revision: data.revision },
      });
      onSaved();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const title =
    (draft._id ? "Edit " : "Add ") +
    (isPage ? "landing page" : "tracking profile");
  return (
    <Modal
      title={title}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form className="modal-body" onSubmit={save}>
        <fieldset disabled={busy || removing} className="meta-fields">
          <Field label={isPage ? "Landing page name" : "Profile name"}>
            <input
              required
              maxLength={100}
              value={draft.name}
              onChange={(e) => set("name", e.target.value)}
            />
          </Field>
          {isPage ? (
            <>
              {draft.builtinKey ? (
                <Field label="Published address" hint="Built into the project and served by the ERP. It follows the deployment address.">
                  <input readOnly value={draft.url} />
                </Field>
              ) : (
                <Field
                  label="Landing page URL"
                  hint="Enter the published page address without campaign parameters."
                >
                  <input
                    type="url"
                    required
                    value={draft.url}
                    placeholder="https://shop.example.com/offer"
                    onChange={(e) => set("url", e.target.value)}
                  />
                </Field>
              )}
              <Field label="Tracking profile">
                <select
                  required={draft.enabled}
                  value={draft.profileId || ""}
                  onChange={(e) => set("profileId", e.target.value || null)}
                >
                  <option value="">Unassigned</option>
                  {data.profiles.map((p) => (
                    <option key={p._id} value={p._id}>
                      {p.name} · {p.pixelId}
                    </option>
                  ))}
                </select>
              </Field>
              <fieldset>
                <legend>Browser events</legend>
                {Object.entries(eventLabels).map(([key, label]) => (
                  <label className="checkbox-field" key={key}>
                    <input
                      type="checkbox"
                      checked={draft.events.includes(key)}
                      onChange={(e) =>
                        set(
                          "events",
                          e.target.checked
                            ? [...draft.events, key]
                            : draft.events.filter((v) => v !== key),
                        )
                      }
                    />
                    {label} <small>{key}</small>
                  </label>
                ))}
              </fieldset>
              <label className="checkbox-field">
                <input
                  type="checkbox"
                  checked={draft.enabled}
                  onChange={(e) => set("enabled", e.target.checked)}
                />
                Enable tracking after visitor consent
              </label>
              <PageIntakeFields draft={draft} set={set} data={data} />
            </>
          ) : (
            <>
              {data.hasCredential && (
                <label className="checkbox-field">
                  <input
                    type="checkbox"
                    checked={browse}
                    onChange={(e) => {
                      setBrowse(e.target.checked);
                      setCreate(false);
                    }}
                  />
                  Choose assets from Meta
                </label>
              )}
              {browse ? (
                <>
                  <AssetPicker
                    path={base + "/accounts"}
                    label="Ad account"
                    selected={pickedAccount && "act_" + pickedAccount}
                    onSelect={(item) => {
                      const accountId = item.id.replace(/^act_/, "");
                      setPickedAccount(accountId);
                      setCreate(false);
                      setCreatedPixel("");
                      setDraft((old) => ({ ...old, accountId, pixelId: "" }));
                    }}
                  />
                  {pickedAccount && (
                    <>
                      <AssetPicker
                        key={pickedAccount + ":" + refreshKey}
                        path={base + "/accounts/" + pickedAccount + "/pixels"}
                        label="Web pixel or dataset"
                        selected={draft.pixelId}
                        onSelect={(item) =>
                          setDraft((old) => ({
                            ...old,
                            name: old.name || item.name,
                            accountId: pickedAccount,
                            pixelId: item.id,
                          }))
                        }
                      />
                      {create ? (
                        <div className="meta-fields">
                          <Field
                            label="New pixel name"
                            hint={
                              "Creates a pixel in Meta ad account " +
                              pickedAccount +
                              "."
                            }
                          >
                            <input
                              value={pixelName}
                              maxLength={100}
                              onChange={(e) => setPixelName(e.target.value)}
                            />
                          </Field>
                          <div className="row-actions">
                            <button
                              type="button"
                              disabled={!pixelName.trim()}
                              onClick={createPixel}
                            >
                              Create in Meta
                            </button>
                            <button
                              type="button"
                              onClick={() => setCreate(false)}
                            >
                              Cancel creation
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button type="button" onClick={() => setCreate(true)}>
                          <Plus size={14} />
                          New Meta pixel
                        </button>
                      )}
                    </>
                  )}
                  {draft.pixelId && (
                    <small>Selected pixel or dataset · {draft.pixelId}</small>
                  )}
                  {createdPixel && <p role="status">{createdPixel}</p>}
                </>
              ) : (
                <>
                  <Field label="Ad account ID" hint="Optional. Needed only for ROAS (ad spend) reporting.">
                    <input
                      value={draft.accountId}
                      pattern="(act_)?[0-9]{1,32}"
                      onChange={(e) => {
                        set("accountId", e.target.value);
                        setPickedAccount("");
                      }}
                    />
                  </Field>
                  <Field
                    label="Web pixel or dataset ID"
                    hint="Use a web-enabled data source from Events Manager."
                  >
                    <input
                      required
                      inputMode="numeric"
                      pattern="[0-9]{1,32}"
                      value={draft.pixelId}
                      onChange={(e) => set("pixelId", e.target.value)}
                    />
                  </Field>
                </>
              )}
              <ProfileServerFields draft={draft} set={set} />
              {linked.length > 0 && (
                <p>Changes apply to {linked.join(", ")}.</p>
              )}
            </>
          )}
        </fieldset>
        <ErrorBox error={error} />
        {removing && <p>Remove {initial.name} from this ERP workspace?</p>}
        <div className="row-actions">
          <button
            type="button"
            disabled={busy}
            onClick={removing ? () => setRemoving(false) : onClose}
          >
            Cancel
          </button>
          {draft._id && !draft.builtinKey && (
            <button
              type="button"
              disabled={busy}
              onClick={removing ? remove : () => setRemoving(true)}
            >
              {removing ? "Confirm removal" : "Remove from ERP"}
            </button>
          )}
          {!removing && (
            <button
              className="primary"
              disabled={
                busy ||
                create ||
                (!isPage && !draft.pixelId)
              }
            >
              Save {isPage ? "page" : "profile"}
            </button>
          )}
        </div>
      </form>
    </Modal>
  );
}

function ProfileServerFields({ draft, set }) {
  return (
    <fieldset className="meta-fields">
      <legend>Conversions API and browser tracking</legend>
      <label className="checkbox-field">
        <input type="checkbox" checked={draft.browserEnabled} onChange={(e) => set("browserEnabled", e.target.checked)} />
        Browser Pixel on assigned landing pages (after consent)
      </label>
      <label className="checkbox-field">
        <input type="checkbox" checked={draft.serverEnabled} onChange={(e) => set("serverEnabled", e.target.checked)} />
        Server events through the Conversions API
      </label>
      <Field label="Mode" hint="Testing adds the Test Event Code so events show in Events Manager → Test events. Meta still keeps test events in the dataset, so use a dedicated test dataset for isolation.">
        <select value={draft.mode} onChange={(e) => set("mode", e.target.value)}>
          <option value="TEST">Testing</option>
          <option value="PRODUCTION">Production</option>
        </select>
      </Field>
      <Field label="Meta Test Event Code">
        <input value={draft.testEventCode} maxLength={40} placeholder="TEST12345" onChange={(e) => set("testEventCode", e.target.value.trim())} />
      </Field>
      <Field label="Graph API version">
        <input value={draft.graphVersion} pattern="v[0-9]{2}\.0" onChange={(e) => set("graphVersion", e.target.value.trim())} />
      </Field>
      <Field label="Authorized domains" hint="Comma separated, e.g. nfc.logixdz.com">
        <input
          value={(draft.domains || []).join(", ")}
          onChange={(e) => set("domains", e.target.value.split(",").map((v) => v.trim()).filter(Boolean))}
        />
      </Field>
      <label className="checkbox-field">
        <input type="checkbox" checked={draft.disabled} onChange={(e) => set("disabled", e.target.checked)} />
        Disable this profile
      </label>
    </fieldset>
  );
}

// Orders without a chosen source use the ERP's default source; without one, checkout fails.
const defaultSourceLabel = (options) => {
  const fallback = (options.sources || []).find((s) => s.isDefault);
  return fallback ? `Default source (${fallback.name})` : "Default source (none set: choose a source)";
};

const missingKeys = (page, data) =>
  (data.options?.builtin?.[page.builtinKey]?.productKeys || []).filter((k) => !(page.products || []).some((m) => m.key === k));

function PageIntakeFields({ draft, set, data }) {
  const options = data.options || {};
  const setMapping = (index, key, value) =>
    set("products", draft.products.map((m, i) => (i === index ? { ...m, [key]: value } : m)));
  return (
    <fieldset className="meta-fields">
      <legend>Order intake</legend>
      <label className="checkbox-field">
        <input type="checkbox" checked={draft.intakeEnabled} onChange={(e) => set("intakeEnabled", e.target.checked)} />
        Receive orders from this page into Orders (auto)
      </label>
      <Field label="Landing page version">
        <input value={draft.landingVersion} maxLength={50} placeholder="offer01" onChange={(e) => set("landingVersion", e.target.value)} />
      </Field>
      <Field label="Order source">
        <select value={draft.sourceId || ""} onChange={(e) => set("sourceId", e.target.value || null)}>
          <option value="">{defaultSourceLabel(options)}</option>
          {(options.sources || []).map((s) => <option key={s._id} value={s._id}>{s.name}</option>)}
        </select>
      </Field>
      <div className="meta-mappings">
        <strong>Product mappings</strong>
        <small>Landing-page key (product:design) → ERP catalog item, ERP price and Shopify variant. Prices are always calculated by the ERP.</small>
        {draft.products.map((m, i) => (
          <div className="meta-mapping" key={i}>
            <input aria-label="Landing-page product key" placeholder="plaque:standard" value={m.key} onChange={(e) => setMapping(i, "key", e.target.value)} />
            <input aria-label="Label" placeholder="Plaque NFC · Standard" value={m.label || ""} onChange={(e) => setMapping(i, "label", e.target.value)} />
            <select aria-label="ERP product" value={m.catalogItemId || ""} onChange={(e) => setMapping(i, "catalogItemId", e.target.value)} required>
              <option value="">ERP product…</option>
              {(options.products || []).map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
            </select>
            <input aria-label="ERP unit price" type="number" min="0" step="0.01" placeholder="Catalog price" value={m.unitPrice ?? ""} onChange={(e) => setMapping(i, "unitPrice", e.target.value)} />
            <input aria-label="Shopify variant ID" inputMode="numeric" placeholder="Shopify variant ID" value={m.shopifyVariantId || ""} onChange={(e) => setMapping(i, "shopifyVariantId", e.target.value.trim())} />
            <button type="button" onClick={() => set("products", draft.products.filter((_, j) => j !== i))}>Remove</button>
          </div>
        ))}
        <button type="button" onClick={() => set("products", [...draft.products, { key: "", label: "", catalogItemId: "", unitPrice: "", shopifyVariantId: "" }])}>
          <Plus size={14} /> Add product mapping
        </button>
        {draft.builtinKey && missingKeys(draft, data).length > 0 && (
          <button type="button" onClick={() => set("products", [...draft.products,
            ...missingKeys(draft, data).map((key) => ({ key, label: "", catalogItemId: "", unitPrice: "", shopifyVariantId: "" }))])}>
            <Plus size={14} /> Add the page’s product keys ({missingKeys(draft, data).join(", ")})
          </button>
        )}
      </div>
      <label className="checkbox-field">
        <input type="checkbox" checked={draft.shopifyEnabled} onChange={(e) => set("shopifyEnabled", e.target.checked)} />
        Register each order in Shopify (COD, payment pending)
        {!options.shopifyConfigured && <small> · Shopify credentials are not configured on the server</small>}
      </label>
      <fieldset>
        <legend>Telegram confirmation group</legend>
        {(options.telegramDestinations || []).length ? options.telegramDestinations.map((d) => (
          <label className="checkbox-field" key={d._id}>
            <input
              type="checkbox"
              checked={draft.telegramDestinationIds.includes(d._id)}
              onChange={(e) => set("telegramDestinationIds", e.target.checked
                ? [...draft.telegramDestinationIds, d._id]
                : draft.telegramDestinationIds.filter((v) => v !== d._id))}
            />
            {d.name} {!d.enabled && <small>(disabled)</small>}
          </label>
        )) : <small>No Telegram destinations. Without a selection, business-type routing applies.</small>}
      </fieldset>
    </fieldset>
  );
}

function SetupModal({ base, page, revision, onClose, onChanged }) {
  const [issued, setIssued] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function rotate() {
    setBusy(true);
    setError("");
    try {
      const result = await api(`${base}/pages/${page._id}/secret`, { method: "POST", body: { revision } });
      setIssued(result.issued.secret);
      onChanged();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const origin = location.origin;
  return (
    <Modal title={"Connect " + page.name} onClose={onClose}>
      <div className="modal-body meta-fields">
        <p>Set these variables on the landing-page server and restart it. The page server signs every request; browsers never call the ERP intake API.</p>
        {[
          ["LOGIX_ERP_URL", origin],
          ["LOGIX_ERP_PAGE_ID", page._id],
        ].map(([name, value]) => (
          <Field key={name} label={name}>
            <input readOnly value={value} onFocus={(e) => e.target.select()} />
          </Field>
        ))}
        <Field label="LOGIX_ERP_PAGE_SECRET" hint={issued ? "Shown once. Store it in the landing-page server environment now." : page.hasIntakeSecret ? `Issued ${date(page.secretRotatedAt, true)}. Rotating invalidates the previous secret immediately.` : "No secret issued yet."}>
          <input readOnly value={issued || (page.hasIntakeSecret ? "•••••••• (hidden)" : "")} onFocus={(e) => e.target.select()} />
        </Field>
        <ErrorBox error={error} />
        <div className="row-actions">
          <button type="button" className="primary" disabled={busy || Boolean(issued)} onClick={rotate}>
            <KeyRound size={14} /> {page.hasIntakeSecret ? "Rotate secret" : "Issue secret"}
          </button>
          <button type="button" onClick={onClose}>Close</button>
        </div>
        <small>Legacy browser-only connector: {origin}/api/public/meta/{page._id}</small>
      </div>
    </Modal>
  );
}

function TokenModal({ base, profile, revision, onClose, onSaved }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(value) {
    setBusy(true);
    setError("");
    try {
      await api(`${base}/profiles/${profile._id}/token`, { method: "PUT", body: { token: value, revision } });
      onSaved(value ? "Conversions API token saved (encrypted)." : "Conversions API token removed.");
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }
  return (
    <Modal title={"Conversions API token · " + profile.name} onClose={() => !busy && onClose()}>
      <form className="modal-body meta-fields" onSubmit={(e) => { e.preventDefault(); save(token.trim()); }}>
        <Field label="Access token" hint="Generated in Events Manager for this dataset. Stored encrypted on the server; it is never shown again.">
          <input required type="password" autoComplete="new-password" value={token} onChange={(e) => setToken(e.target.value)} />
        </Field>
        <ErrorBox error={error} />
        <div className="row-actions">
          <button className="primary" disabled={busy || token.trim().length < 20}>{profile.hasCapiToken ? "Rotate token" : "Save token"}</button>
          {profile.hasCapiToken && <button type="button" disabled={busy} onClick={() => save(null)}>Remove token</button>}
        </div>
      </form>
    </Modal>
  );
}

function RulesPanel({ base, data, reload, setFeedback }) {
  const [drafts, setDrafts] = useState({});
  const [error, setError] = useState("");
  const milestones = data.options?.milestones || {};
  const rulesOf = (page) => drafts[page._id] || page.rules;
  const toggle = (page, index, enabled) =>
    setDrafts((d) => ({ ...d, [page._id]: rulesOf(page).map((r, i) => (i === index ? { ...r, enabled } : r)) }));
  async function save(page) {
    setError("");
    try {
      await api(`${base}/pages/${page._id}/rules`, { method: "PUT", body: { rules: rulesOf(page), revision: data.revision } });
      setDrafts((d) => ({ ...d, [page._id]: undefined }));
      setFeedback(`Conversion rules saved for ${page.name}. New orders use them; orders already received keep their rules.`);
      reload();
    } catch (e) {
      setError(e.message);
    }
  }
  return (
    <Panel title="Conversion rules" subtitle="Which ERP milestone sends which server event. Purchase is only allowed on telephone confirmation. Changing rules here does not change the optimization event of a campaign in Ads Manager.">
      <ErrorBox error={error} />
      {!data.pages.length && <p className="detail-body">Add a landing page first.</p>}
      {data.pages.map((page) => (
        <div className="detail-body" key={page._id}>
          <strong>{page.name}</strong>
          <DataTable
            rowKey="milestone"
            rows={rulesOf(page).map((r, i) => ({ ...r, index: i }))}
            columns={[
              { key: "milestone", label: "ERP milestone", render: (r) => milestones[r.milestone]?.label || human(r.milestone) },
              { key: "eventName", label: "Meta event", render: (r) => <code>{r.eventName}</code> },
              { key: "source", label: "Action source", render: (r) => (r.eventName === "Purchase" ? "phone_call" : "system_generated") },
              {
                key: "enabled",
                label: "Enabled",
                render: (r) => (
                  <input type="checkbox" aria-label={`Send ${r.eventName}`} disabled={!data.can?.rules} checked={r.enabled}
                    onChange={(e) => toggle(page, r.index, e.target.checked)} />
                ),
              },
            ]}
          />
          <p className="muted">Order submitted: no server event (browser Lead or OrderSubmitted only, after consent). Contact attempts, cancellations and duplicates: never a Purchase.</p>
          {data.can?.rules && drafts[page._id] && (
            <div className="row-actions"><button className="primary" onClick={() => save(page)}>Save rules</button></div>
          )}
        </div>
      ))}
    </Panel>
  );
}

const EVENT_STATES = ["PENDING", "PROCESSING", "ACCEPTED", "FAILED", "SUPPRESSED"];
function EventMonitor({ base, data }) {
  const [filters, setFilters] = useState({ state: "", eventName: "", landingPageId: "", order: "", datasetId: "", page: 1 });
  const [error, setError] = useState("");
  const [test, setTest] = useState(null);
  const result = useApi(`${base}/events?${params(filters)}`);
  const set = (key, value) => setFilters((f) => ({ ...f, [key]: value, page: key === "page" ? value : 1 }));
  async function retry(id) {
    setError("");
    try {
      await api(`${base}/events/${id}/retry`, { method: "POST" });
      result.reload();
    } catch (e) {
      setError(e.message);
    }
  }
  async function sendTest(profile) {
    setError("");
    setTest(null);
    try {
      setTest({ profile: profile.name, ...(await api(`${base}/profiles/${profile._id}/test-event`, { method: "POST" })) });
    } catch (e) {
      setError(e.message);
    }
  }
  const counts = result.data?.counts || {};
  return (
    <Panel title="Event monitor" subtitle="Generated → queued → transmitted → accepted by Meta. Acceptance does not mean an ad was credited: attribution is reported only in Ads Manager.">
      <div className="detail-body meta-monitor-filters">
        <select aria-label="Delivery status" value={filters.state} onChange={(e) => set("state", e.target.value)}>
          <option value="">All states</option>
          {EVENT_STATES.map((s) => <option key={s} value={s}>{human(s)} {counts[s] ? `(${counts[s]})` : ""}</option>)}
        </select>
        <select aria-label="Event" value={filters.eventName} onChange={(e) => set("eventName", e.target.value)}>
          <option value="">All events</option>
          {["Purchase", "OrderConfirmed", "OrderDelivered", "OrderReturned"].map((n) => <option key={n}>{n}</option>)}
        </select>
        <select aria-label="Landing page" value={filters.landingPageId} onChange={(e) => set("landingPageId", e.target.value)}>
          <option value="">All landing pages</option>
          {data.pages.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
        </select>
        <select aria-label="Dataset" value={filters.datasetId} onChange={(e) => set("datasetId", e.target.value)}>
          <option value="">All datasets</option>
          {[...new Set(data.profiles.map((p) => p.pixelId))].map((id) => <option key={id}>{id}</option>)}
        </select>
        <input aria-label="Order number" placeholder="Order" value={filters.order} onChange={(e) => set("order", e.target.value)} />
        <button onClick={result.reload}><RefreshCw size={14} /> Refresh</button>
      </div>
      <ErrorBox error={error || result.error} />
      {result.loading && !result.data ? <Loading /> : (
        <DataTable
          rows={result.data?.items || []}
          empty="No conversion events yet. Purchase is generated only at telephone confirmation."
          columns={[
            { key: "eventName", label: "Event", render: (r) => <div><code>{r.eventName}</code><br /><small>{human(r.trigger)}</small></div> },
            { key: "orderNumber", label: "Order", render: (r) => <div>{r.orderNumber}<br /><small>{r.landingPageName}</small></div> },
            { key: "datasetId", label: "Dataset", render: (r) => r.datasetId || "—" },
            { key: "origin", label: "Origin", render: (r) => (r.origin === "ERP_SERVER" ? "ERP · CAPI" : r.origin) },
            { key: "occurredAt", label: "Event time", render: (r) => date(r.occurredAt, true) },
            {
              key: "state",
              label: "Delivery",
              render: (r) => (
                <div>
                  <Badge tone={r.state === "ACCEPTED" ? "delivered" : r.state === "FAILED" ? "cancelled" : undefined}>{human(r.state)}</Badge>
                  {r.testEventCode && <small> · test</small>}
                  <br />
                  <small>{r.attempts ? `${r.attempts} attempt(s)` : "Not transmitted yet"}{r.suppressedReason ? ` · ${human(r.suppressedReason)}` : ""}</small>
                </div>
              ),
            },
            { key: "lastError", label: "Meta response", render: (r) => <small>{r.state === "ACCEPTED" ? `events_received ${r.response?.eventsReceived ?? "—"}${r.response?.fbtraceId ? ` · ${r.response.fbtraceId}` : ""}` : r.lastError || "—"}</small> },
            { key: "actions", label: "", render: (r) => r.state === "FAILED" && data.can?.events ? <button onClick={() => retry(r._id)}>Retry</button> : null },
          ]}
        />
      )}
      {result.data?.total > result.data?.limit && (
        <Pagination page={result.data.page} limit={result.data.limit} total={result.data.total} onChange={(p) => set("page", p)} />
      )}
      {data.can?.events && (
        <div className="detail-body">
          <strong>Meta Test Events</strong>
          <p className="muted">Sends one synthetic <code>ERPConnectionTest</code> custom event with the profile’s Test Event Code. Never a Purchase, never customer data. Meta keeps test events in the dataset; prefer a dedicated test dataset.</p>
          <div className="row-actions">
            {data.profiles.filter((p) => p.testEventCode && p.hasCapiToken).map((p) => (
              <button key={p._id} onClick={() => sendTest(p)}><Send size={14} /> Test {p.name}</button>
            ))}
          </div>
          {test && (
            <p role="status">
              {test.profile}: transmitted · {test.accepted ? `accepted by Meta (events_received ${test.eventsReceived})` : `not accepted: ${test.error}`}. Check Events Manager → Test Events for code {test.testEventCode}.
            </p>
          )}
        </div>
      )}
    </Panel>
  );
}

const TONE = { OK: "delivered", ERROR: "cancelled" };
const HEALTH_LABEL = {
  OK: "OK", ERROR: "Error", OFF: "Off", IDLE: "Not in use", UNVERIFIED: "Not verified",
  NOT_CONNECTED: "Not connected", UNAVAILABLE: "Unavailable", SKIPPED: "Skipped",
};
function HealthBadge({ status }) {
  return <Badge tone={TONE[status]}>{HEALTH_LABEL[status] || human(status || "UNKNOWN")}</Badge>;
}
// One line per channel: a working Conversions API is never shown as broken
// because the Marketing API (discovery, ROAS) is not authorized.
function ProfileHealth({ diag }) {
  if (!diag) return null;
  const rows = [
    ["dataset", "Dataset / Pixel ID"],
    ["browser", "Browser tracking"],
    ["capi", "Conversions API delivery"],
    ["marketing", "Marketing API access"],
    ["insights", "Ad insights (ROAS)"],
  ];
  return (
    <dl className="meta-health">
      {rows.map(([key, label]) => {
        const d = diag[key] || {};
        return (
          <div key={key}>
            <dt>{label}</dt>
            <dd>
              <HealthBadge status={d.status} />{" "}
              <small>
                {d.detail}
                {d.code ? ` · code ${d.code}` : ""}
                {d.fbtraceId ? ` · trace ${d.fbtraceId}` : ""}
                {key === "capi" && d.lastAcceptedAt ? ` · last accepted ${date(d.lastAcceptedAt, true)}` : ""}
                {key === "capi" && d.failed ? ` · ${d.failed} failed event(s)` : ""}
              </small>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function BuiltinPage({ page, data, base, edit, reload, setFeedback }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const profile = data.profiles.find((p) => p._id === page.profileId);
  const missing = missingKeys(page, data);
  const unmappedCatalog = (page.products || []).filter((m) => !m.catalogItemId);
  async function assign(profileId) {
    setBusy(true);
    setError("");
    try {
      await api(`${base}/pages/${page._id}`, {
        method: "PUT",
        body: {
          ...pick(page, PAGE_FIELDS),
          profileId: profileId || null,
          enabled: profileId ? page.enabled : false,
          products: (page.products || []).map((m) => ({ ...m, unitPrice: m.unitPrice ?? null })),
          revision: data.revision,
        },
      });
      setFeedback(profileId
        ? `${page.name} now uses ${data.profiles.find((p) => p._id === profileId)?.name}. New visits load this Pixel; open checkouts and earlier orders keep their dataset.`
        : `${page.name} has no tracking profile. Browser tracking is off for new visits.`);
      reload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const ready = page.intakeEnabled && !missing.length;
  return (
    <div className="detail-body meta-builtin">
      <div className="meta-builtin-head">
        <div>
          <strong>{page.name}</strong> <small>built in · {page.builtinKey}</small>
          <br />
          <a href={page.url} target="_blank" rel="noreferrer">{page.url}</a>
        </div>
        <div className="row-actions">
          <a className="button" href={page.url} target="_blank" rel="noreferrer"><ExternalLink size={14} /> Open landing page</a>
          {data.can?.pages && <button onClick={() => edit("pages", page)}><Pencil size={14} /> Configure</button>}
        </div>
      </div>
      <dl className="meta-health">
        <div>
          <dt>Connection</dt>
          <dd>
            <HealthBadge status={ready ? "OK" : page.intakeEnabled ? "ERROR" : "OFF"} />{" "}
            <small>{!page.intakeEnabled ? "Order intake is off: the checkout shows “not available”." : missing.length ? `Missing product mappings: ${missing.join(", ")}` : "Checkout sends orders to Orders (auto)."}</small>
          </dd>
        </div>
        <div>
          <dt>Active Meta tracking profile</dt>
          <dd>
            <select aria-label="Active tracking profile" disabled={busy || !data.can?.pages} value={page.profileId || ""} onChange={(e) => assign(e.target.value)}>
              <option value="">None (no Pixel, no server events for new orders)</option>
              {data.profiles.filter((p) => !p.disabled).map((p) => (
                <option key={p._id} value={p._id}>{p.name} · {p.pixelId} · {p.mode === "TEST" ? "Testing" : "Production"}</option>
              ))}
            </select>
            <br />
            <small>
              {profile
                ? `Browser Pixel ${page.enabled && profile.browserEnabled ? "on" : "off"} (${(page.events || []).join(", ") || "no events"}) · Server events ${profile.serverEnabled ? "on" : "off"}${profile.mode === "TEST" ? ` · Test code ${profile.testEventCode || "missing"}` : ""}`
                : "Only one profile can be active on this page. Switching affects new visits only."}
            </small>
          </dd>
        </div>
        <div>
          <dt>Product mappings</dt>
          <dd>
            <small>
              {(page.products || []).map((m) => {
                const product = data.options?.products?.find((p) => p._id === m.catalogItemId);
                return `${m.key} → ${product?.name || "?"} (${m.unitPrice ?? product?.price ?? "?"} DA)`;
              }).join(" · ") || "None"}
              {unmappedCatalog.length ? " · some mappings have no ERP product" : ""}
            </small>
          </dd>
        </div>
        <div>
          <dt>Shopify</dt>
          <dd><small>{page.shopifyEnabled ? (data.options?.shopifyConfigured ? "On: COD order created after each ERP order" : "On, but Shopify credentials are not configured on the server") : "Off: orders stay ERP-only"}</small></dd>
        </div>
        <div>
          <dt>Telegram</dt>
          <dd><small>{(page.telegramDestinationIds || []).map((id) => data.options?.telegramDestinations?.find((d) => d._id === id)?.name || id).join(", ") || "Business routing (no group selected)"}</small></dd>
        </div>
        <div>
          <dt>Last order received</dt>
          <dd>
            <small>{page.health?.lastOrderAt ? date(page.health.lastOrderAt, true) : "No order yet"}</small>
            {page.health?.lastErrorAt && <><br /><small>Last checkout error {date(page.health.lastErrorAt, true)}: {page.health.lastError}</small></>}
          </dd>
        </div>
      </dl>
      {profile && <ProfileHealth diag={data.diagnostics?.[profile._id]} />}
      <ErrorBox error={error} />
    </div>
  );
}

function BusinessSettings({ business }) {
  const base = "/settings/meta/" + business;
  const { data, loading, error, reload } = useApi(base, {
    keepPreviousData: false,
  });
  const [area, setArea] = useState("sources");
  const [editor, setEditor] = useState(null);
  const [connection, setConnection] = useState(false);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [failure, setFailure] = useState("");
  const [install, setInstall] = useState(null);
  const [capi, setCapi] = useState(null);
  const edit = (type, initial) => {
    setEditor({ type, initial, data });
    setFeedback("");
  };
  async function saveToken(value) {
    setBusy(true);
    setFailure("");
    try {
      await api(base + "/connection", {
        method: "PUT",
        body: { token: value, revision: data.revision },
      });
      setConnection(false);
      setToken("");
      reload();
      setFeedback(
        value ? "Meta token verified and saved." : "Meta token removed.",
      );
    } catch (e) {
      setFailure(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function testMarketing() {
    setFeedback("");
    setFailure("");
    try {
      const result = await api(`${base}/connection/test`, { method: "POST" });
      const failed = result.checks.filter((c) => c.status === "ERROR").length;
      setFeedback(failed ? `Marketing API: ${failed} check(s) failed. Conversion tracking is not affected.` : "Marketing API: all checks passed.");
      reload();
    } catch (e) {
      setFeedback(e.message);
    }
  }
  async function testProfile(profile) {
    setFeedback("");
    setFailure("");
    try {
      const health = await api(`${base}/profiles/${profile._id}/test`, { method: "POST" });
      setFeedback(health.status === "OK"
        ? `${profile.name}: Conversions API ${health.method === "TEST_EVENT" ? `test event accepted by Meta${health.fbtraceId ? ` (trace ${health.fbtraceId})` : ""}. Check Events Manager → Test events, code ${health.testEventCode}.` : "last event accepted by Meta."}`
        : `${profile.name}: ${health.error}${health.code ? ` (code ${health.code}${health.fbtraceId ? `, trace ${health.fbtraceId}` : ""})` : ""}`);
      reload();
    } catch (e) {
      setFeedback(e.message);
    }
  }
  const closeConnection = () => {
    if (!busy) {
      setConnection(false);
      setFailure("");
      setToken("");
    }
  };
  if (loading) return <Loading />;
  if (error)
    return (
      <>
        <ErrorBox error={error} />
        <button onClick={reload}>Retry</button>
      </>
    );
  const profileName = (id) =>
    data.profiles.find((p) => p._id === id)?.name || "Unassigned";
  const areas = [
    ["sources", "Data sources"],
    ["pages", "Landing pages"],
    ["rules", "Conversion rules"],
    ["events", "Event monitor"],
  ];
  return (
    <div className="meta-fields">
      <div className="tabs erp-tabs" role="group" aria-label="Meta tracking areas">
        {areas.map(([key, label]) => (
          <button key={key} type="button" className={area === key ? "active" : ""} aria-pressed={area === key} onClick={() => setArea(key)}>
            {label}
          </button>
        ))}
      </div>
      {feedback && <p role="status">{feedback}</p>}
      {area === "sources" && (
        <>
          <Panel
            title="Meta asset access"
            subtitle="Marketing API token for browsing ad accounts, creating pixels and reading ad spend (ROAS). Separate from Conversions API tokens."
            action={data.can?.profiles && (
              <button onClick={() => { setConnection(true); setFailure(""); }}>
                {data.hasCredential ? "Manage token" : "Connect Meta"}
              </button>
            )}
          >
            <div className="detail-body">
              <Badge tone={data.hasCredential ? "delivered" : undefined}>
                {data.hasCredential ? "Token saved" : "No token saved"}
              </Badge>{" "}
              {!data.hasCredential && <small>Discovery and ROAS are unavailable. Conversions API tracking does not need this token.</small>}
              {data.hasCredential && data.can?.profiles && <button onClick={testMarketing}><ShieldCheck size={14} /> Check Marketing API</button>}
              {data.marketingHealth?.checks?.length > 0 && (
                <dl className="meta-health">
                  {data.marketingHealth.checks.map((c) => (
                    <div key={c.key}>
                      <dt>{c.label}</dt>
                      <dd><HealthBadge status={c.status} /> <small>{c.error ? `${c.error}${c.code ? ` · code ${c.code}` : ""}${c.fbtraceId ? ` · trace ${c.fbtraceId}` : ""}${c.hint ? `. ${c.hint}` : ""}` : "OK"}</small></dd>
                    </div>
                  ))}
                  <small>Checked {date(data.marketingHealth.checkedAt, true)}</small>
                </dl>
              )}
            </div>
          </Panel>
          <Panel
            title="Tracking profiles"
            subtitle="One dataset per profile, with its Conversions API token, mode and domains. Credentials stay encrypted on the server."
            action={data.can?.profiles && (
              <button onClick={() => edit("profiles", emptyProfile)}>
                <Plus size={15} />
                Add profile
              </button>
            )}
          >
            <DataTable
              rows={data.profiles}
              empty="No tracking profiles yet."
              columns={[
                { key: "name", label: "Profile", render: (r) => <div>{r.name}<br /><small>{r.disabled ? "Disabled" : r.mode === "TEST" ? `Testing · ${r.testEventCode || "no test code"}` : "Production"}</small></div> },
                { key: "pixelId", label: "Dataset / pixel", render: (r) => <div>{r.pixelId}<br /><small>{r.accountId ? `act_${r.accountId}` : "No ad account"} · {r.graphVersion}</small></div> },
                { key: "tracking", label: "Tracking", render: (r) => <small>{r.browserEnabled ? "Browser" : "—"} · {r.serverEnabled ? "Server (CAPI)" : "No server"}</small> },
                {
                  key: "health",
                  label: "Connection",
                  render: (r) => {
                    const d = data.diagnostics?.[r._id] || {};
                    return (
                      <div>
                        <small>CAPI</small> <HealthBadge status={d.capi?.status} />{" "}
                        <small>Marketing</small> <HealthBadge status={d.marketing?.status} />
                        {d.capi?.status === "ERROR" && d.capi.detail && <><br /><small>{d.capi.detail}{d.capi.code ? ` · code ${d.capi.code}` : ""}</small></>}
                      </div>
                    );
                  },
                },
                {
                  key: "actions",
                  label: "",
                  render: (row) => data.can?.profiles && (
                    <div className="row-actions">
                      <button onClick={() => edit("profiles", row)}><Pencil size={14} /> Edit</button>
                      <button onClick={() => setCapi(row)}><KeyRound size={14} /> Token</button>
                      {row.hasCapiToken && <button onClick={() => testProfile(row)} title="Sends one ERPConnectionTest event with the Test Event Code, or reports the last delivery"><ShieldCheck size={14} /> Verify CAPI</button>}
                    </div>
                  ),
                },
              ]}
            />
          </Panel>
          {data.profiles.length > 0 && (
            <Panel title="Integration health" subtitle="Each channel is verified separately with the credential it actually uses.">
              {data.profiles.map((p) => (
                <div className="detail-body" key={p._id}>
                  <strong>{p.name}</strong> <small>{p.pixelId}</small>
                  <ProfileHealth diag={data.diagnostics?.[p._id]} />
                </div>
              ))}
            </Panel>
          )}
        </>
      )}
      {area === "pages" && (
        <>
          <Panel
            title="Landing page"
            subtitle="The landing page is built into the project. Its design is fixed in code; its Meta tracking profile, events, product mappings, Shopify and Telegram routing are configured here."
          >
            {data.pages.filter((p) => p.builtinKey).map((page) => (
              <BuiltinPage key={page._id} page={page} data={data} base={base} edit={edit} reload={reload} setFeedback={setFeedback} />
            ))}
            {!data.pages.some((p) => p.builtinKey) && <p className="detail-body">The built-in landing page registers itself when the server starts.</p>}
            {data.pages.some((p) => ["STUDIO", "EXTERNAL"].includes(p.managedBy)) && <p className="detail-body">Pages created or connected in Marketing → Landing pages are managed there (products, checkout, tracking and integrations). Their conversion rules and events still appear in this screen.</p>}
          </Panel>
          {data.pages.some((p) => !p.managedBy && !p.builtinKey) && (
            <Panel title="External integrations" subtitle="Pages hosted elsewhere, connected before Marketing → Landing pages could manage them. Open them there for documentation, tests and statistics.">
              <DataTable
                rows={data.pages.filter((p) => !p.managedBy && !p.builtinKey)}
                columns={[
                  { key: "name", label: "Page", render: (row) => <div>{row.name}<br /><small>{row.url}</small></div> },
                  { key: "profileId", label: "Profile", render: (row) => profileName(row.profileId) },
                  { key: "enabled", label: "Status", render: (row) => <small>{row.intakeEnabled ? "Intake on" : "Intake off"} · {row.enabled ? "Pixel on" : "Pixel off"}</small> },
                  {
                    key: "actions",
                    label: "",
                    render: (row) => data.can?.pages && (
                      <div className="row-actions">
                        <button onClick={() => edit("pages", row)}>Edit</button>
                        <button onClick={() => setInstall(row)}>Setup</button>
                      </div>
                    ),
                  },
                ]}
              />
            </Panel>
          )}
        </>
      )}
      {area === "rules" && <RulesPanel base={base} data={data} reload={reload} setFeedback={setFeedback} />}
      {area === "events" && <EventMonitor base={base} data={data} />}
      <div>
        <button onClick={reload}>
          <RefreshCw size={14} />
          Reload settings
        </button>
      </div>
      {editor && (
        <Editor
          {...editor}
          base={base}
          onClose={() => setEditor(null)}
          onSaved={() => {
            setEditor(null);
            reload();
            setFeedback("Settings saved.");
          }}
        />
      )}
      {capi && (
        <TokenModal base={base} profile={capi} revision={data.revision} onClose={() => setCapi(null)}
          onSaved={(message) => { setCapi(null); reload(); setFeedback(message); }} />
      )}
      {connection && (
        <Modal title="Meta asset access" onClose={closeConnection}>
          <form
            className="modal-body"
            onSubmit={(e) => {
              e.preventDefault();
              saveToken(token.trim());
            }}
          >
            <Field
              label="Meta Marketing API access token"
              hint="Use a token restricted to this business’s ad accounts."
            >
              <input
                required
                type="password"
                autoComplete="new-password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
            </Field>
            <ErrorBox error={failure} />
            <div className="row-actions">
              <button className="primary" disabled={busy || !token.trim()}>
                Verify and save
              </button>
              {data.hasCredential && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => saveToken(null)}
                >
                  Remove saved token
                </button>
              )}
            </div>
          </form>
        </Modal>
      )}
      {install && (
        <SetupModal base={base} page={install} revision={data.revision} onClose={() => setInstall(null)} onChanged={reload} />
      )}
    </div>
  );
}

export function MetaSettings() {
  const { business, options } = useBusiness();
  const [choice, setChoice] = useState("");
  const businesses = options.filter((value) => value !== "ALL");
  const selected =
    business === "ALL"
      ? businesses.includes(choice)
        ? choice
        : businesses[0]
      : business;
  if (!selected) return <p>Business access is required to manage Meta.</p>;
  return (
    <section className="meta-fields">
      {business === "ALL" && (
        <Field label="Business">
          <select value={selected} onChange={(e) => setChoice(e.target.value)}>
            {businesses.map((key) => (
              <option key={key}>{key}</option>
            ))}
          </select>
        </Field>
      )}
      <BusinessSettings key={selected} business={selected} />
    </section>
  );
}

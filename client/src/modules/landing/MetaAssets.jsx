import { useState } from "react";
import { Plus, PlugZap, Trash2 } from "lucide-react";
import { api, date, useApi } from "../../api";
import { Badge, ConfirmDialog, DataTable, ErrorBox, Field, Loading, Modal, PageHeader, Panel, useToast } from "../../components";
import { brandLabel } from "../../app/providers/OrganizationContext";
import { Chip } from "./LandingPages";
import "./landing.css";

const ownerText = (x) => (x.ownerType === "BRAND" ? `Brand ${brandLabel(x.ownerBrandCode)}` : x.ownerType === "EXTERNAL" ? `External · ${x.ownerName}` : "Organization");

// Meta connections and explicit authorizations. Owning an asset and using it
// are independent: an agency's ad account can serve several brands, but only
// the brands it is authorized for.
export function MetaAssets() {
  const connections = useApi("/meta-assets/connections");
  const grants = useApi("/meta-assets/grants");
  const [dialog, setDialog] = useState(null);
  const [error, setError] = useState("");
  const toast = useToast();
  const reload = () => {
    connections.reload();
    grants.reload();
  };
  const act = async (fn, message) => {
    setError("");
    try {
      await fn();
      if (message) toast(message);
      reload();
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    }
  };
  if ((connections.loading && !connections.data) || (grants.loading && !grants.data)) return <Loading />;
  const brands = grants.data?.brands || [];
  const adAccounts = (grants.data?.grants || []).filter((g) => g.kind === "AD_ACCOUNT");
  const datasets = (grants.data?.grants || []).filter((g) => g.kind === "DATASET");
  return (
    <>
      <PageHeader title="Ad accounts & sharing" back={{ to: "/marketing/landing-pages", label: "Landing pages" }}
        description="Meta connections, the ad accounts they reach, and which brands may use each ad account or dataset. Nothing here changes your campaigns in Meta.">
        <button type="button" onClick={() => setDialog({ type: "import" })}>Use a Meta Tracking token</button>
        <button type="button" className="primary" onClick={() => setDialog({ type: "connection" })}><Plus size={15} aria-hidden="true" /> Add connection</button>
      </PageHeader>
      <ErrorBox error={error || connections.error || grants.error} />
      <div className="lp-steps">
        <Panel title="Connections" subtitle="Marketing API tokens (ads_read). Stored encrypted; never shown again.">
          <DataTable
            rows={connections.data || []}
            empty="No connection"
            emptyText="Add a Marketing API token of the organization, a brand or an agency."
            columns={[
              { key: "name", label: "Connection", render: (c) => <span className="cell-stack"><strong>{c.name}</strong><small>{ownerText(c)}</small></span> },
              { key: "health", label: "Status", render: (c) => <span className="cell-stack"><Badge tone={c.health?.status === "OK" ? "success" : c.health?.status === "ERROR" ? "critical" : "neutral"}>{c.health?.status || "UNVERIFIED"}</Badge>{c.health?.error && <small>{c.health.error}</small>}</span> },
              { key: "checked", label: "Checked", render: (c) => date(c.health?.checkedAt, true) },
              {
                key: "actions",
                label: "",
                render: (c) => (
                  <span className="row-actions">
                    <button type="button" onClick={() => act(() => api(`/meta-assets/connections/${c._id}/test`, { method: "POST" }), "Connection checked.")}><PlugZap size={14} aria-hidden="true" /> Test</button>
                    <button type="button" onClick={() => setDialog({ type: "grant", connection: c })}>Authorize an ad account</button>
                    <button type="button" aria-label={`Remove ${c.name}`} onClick={() => setDialog({ type: "remove", connection: c })}><Trash2 size={14} /></button>
                  </span>
                ),
              },
            ]}
          />
        </Panel>
        <Panel title="Ad accounts" subtitle="Landing pages of the authorized brands can associate ad sets of these accounts.">
          <DataTable
            rows={adAccounts}
            empty="No authorized ad account"
            emptyText="Add a connection, then authorize the ad accounts it reaches for one or more brands."
            columns={[
              { key: "name", label: "Ad account", render: (g) => <span className="cell-stack"><strong>{g.name || g.assetId}</strong><small>act_{g.assetId}</small></span> },
              { key: "owner", label: "Owner", render: ownerText },
              { key: "brands", label: "Authorized brands", render: (g) => <span className="lp-chips">{g.authorizedBrandCodes.map((b) => <Chip key={b} tone="info">{brandLabel(b)}</Chip>)}{!g.authorizedBrandCodes.length && <span className="muted">None</span>}</span> },
              { key: "active", label: "Status", render: (g) => <Badge tone={g.active ? "success" : "neutral"}>{g.active ? "ACTIVE" : "REVOKED"}</Badge> },
              { key: "edit", label: "", render: (g) => <button type="button" onClick={() => setDialog({ type: "brands", grant: g })}>Edit access</button> },
            ]}
          />
        </Panel>
        <Panel title="Shared datasets" subtitle="A brand's tracking dataset (Pixel) used by landing pages of other brands." action={<button type="button" onClick={() => setDialog({ type: "dataset" })}>Share a dataset</button>}>
          <DataTable
            rows={datasets}
            empty="No shared dataset"
            emptyText="Each brand always uses its own datasets. Share one only if another brand's pages must report to it."
            columns={[
              { key: "name", label: "Dataset", render: (g) => <span className="cell-stack"><strong>{g.name}</strong><small>{g.assetId}</small></span> },
              { key: "owner", label: "Owner", render: ownerText },
              { key: "brands", label: "Shared with", render: (g) => <span className="lp-chips">{g.authorizedBrandCodes.map((b) => <Chip key={b} tone="info">{brandLabel(b)}</Chip>)}</span> },
              { key: "active", label: "Status", render: (g) => <Badge tone={g.active ? "success" : "neutral"}>{g.active ? "ACTIVE" : "REVOKED"}</Badge> },
              { key: "edit", label: "", render: (g) => <button type="button" onClick={() => setDialog({ type: "brands", grant: g })}>Edit access</button> },
            ]}
          />
        </Panel>
      </div>

      {dialog?.type === "connection" && <ConnectionDialog brands={brands} onClose={() => setDialog(null)} onSave={(body) => act(() => api("/meta-assets/connections", { method: "POST", body }), "Connection verified and saved.").then((ok) => ok && setDialog(null))} />}
      {dialog?.type === "import" && (
        <SimpleDialog title="Use a Meta Tracking token" confirm="Create connection" onClose={() => setDialog(null)}
          onConfirm={(brandCode) => act(() => api("/meta-assets/connections/import", { method: "POST", body: { brandCode } }), "Connection created.").then((ok) => ok && setDialog(null))}>
          {(value, set) => (
            <Field label="Brand" hint="Re-uses the Marketing API token saved for this brand in Settings → Integrations → Meta Tracking, without showing it.">
              <select value={value} onChange={(e) => set(e.target.value)}><option value="">Choose</option>{brands.map((b) => <option key={b} value={b}>{brandLabel(b)}</option>)}</select>
            </Field>
          )}
        </SimpleDialog>
      )}
      {dialog?.type === "grant" && <GrantDialog connection={dialog.connection} brands={brands} onClose={() => setDialog(null)} onSave={(body) => act(() => api("/meta-assets/grants", { method: "POST", body }), "Ad account authorized.").then((ok) => ok && setDialog(null))} />}
      {dialog?.type === "dataset" && <DatasetDialog datasets={grants.data?.datasets || []} brands={brands} onClose={() => setDialog(null)} onSave={(body) => act(() => api("/meta-assets/grants", { method: "POST", body }), "Dataset shared.").then((ok) => ok && setDialog(null))} />}
      {dialog?.type === "brands" && (
        <BrandsDialog grant={dialog.grant} brands={brands} onClose={() => setDialog(null)}
          onSave={(body) => act(() => api(`/meta-assets/grants/${dialog.grant._id}`, { method: "PATCH", body }), "Access updated.").then((ok) => ok && setDialog(null))} />
      )}
      {dialog?.type === "remove" && (
        <ConfirmDialog title={`Remove ${dialog.connection.name}?`} confirmLabel="Remove" destructive onClose={() => setDialog(null)}
          onConfirm={() => act(() => api(`/meta-assets/connections/${dialog.connection._id}`, { method: "DELETE" }), "Connection removed.").then(() => setDialog(null))}>
          Its ad accounts are revoked for every brand. This is refused while a landing page is associated with one of its ad sets.
        </ConfirmDialog>
      )}
    </>
  );
}

function OwnerFields({ form, setForm, brands }) {
  return (
    <>
      <Field label="Owner">
        <select value={form.ownerType} onChange={(e) => setForm({ ...form, ownerType: e.target.value })}>
          <option value="ORGANIZATION">The organization</option>
          <option value="BRAND">A brand</option>
          <option value="EXTERNAL">External (agency, partner)</option>
        </select>
      </Field>
      {form.ownerType === "BRAND" && (
        <Field label="Owning brand"><select required value={form.ownerBrandCode} onChange={(e) => setForm({ ...form, ownerBrandCode: e.target.value })}><option value="">Choose</option>{brands.map((b) => <option key={b} value={b}>{brandLabel(b)}</option>)}</select></Field>
      )}
      {form.ownerType === "EXTERNAL" && <Field label="External owner"><input required maxLength={100} value={form.ownerName} onChange={(e) => setForm({ ...form, ownerName: e.target.value })} /></Field>}
    </>
  );
}

function ConnectionDialog({ brands, onClose, onSave }) {
  const [form, setForm] = useState({ name: "", token: "", ownerType: "ORGANIZATION", ownerBrandCode: "", ownerName: "" });
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="Add Meta connection" onClose={onClose}>
      <form className="modal-body" onSubmit={async (e) => { e.preventDefault(); setBusy(true); await onSave(form); setBusy(false); }}>
        <div className="form-grid">
          <Field label="Name"><input required maxLength={100} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Agency X system user" /></Field>
          <OwnerFields form={form} setForm={setForm} brands={brands} />
          <div className="span-2"><Field label="Marketing API access token" hint="Needs ads_read on the ad accounts. Verified with Meta (read-only) before saving."><input required type="password" autoComplete="off" value={form.token} onChange={(e) => setForm({ ...form, token: e.target.value })} /></Field></div>
        </div>
        <div className="modal-actions"><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>{busy ? "Verifying…" : "Verify and save"}</button></div>
      </form>
    </Modal>
  );
}

function BrandChecks({ brands, value, onChange }) {
  return (
    <fieldset>
      <legend>Brands that may use it</legend>
      {brands.map((b) => (
        <label key={b} className="check-row"><input type="checkbox" checked={value.includes(b)} onChange={(e) => onChange(e.target.checked ? [...value, b] : value.filter((x) => x !== b))} /> {brandLabel(b)}</label>
      ))}
    </fieldset>
  );
}

function GrantDialog({ connection, brands, onClose, onSave }) {
  const accounts = useApi(`/meta-assets/connections/${connection._id}/ad-accounts`);
  const [form, setForm] = useState({ assetId: "", ownerType: connection.ownerType, ownerBrandCode: connection.ownerBrandCode || "", ownerName: connection.ownerName || "", authorizedBrandCodes: [] });
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={`Authorize an ad account · ${connection.name}`} onClose={onClose}>
      <form className="modal-body lp-steps" onSubmit={async (e) => { e.preventDefault(); setBusy(true); await onSave({ kind: "AD_ACCOUNT", connectionId: connection._id, ...form, name: accounts.data?.items?.find((a) => a.id.replace(/^act_/, "") === form.assetId)?.name || "" }); setBusy(false); }}>
        <ErrorBox error={accounts.error} />
        <Field label="Ad account" hint="Accounts this connection's token can read in Meta.">
          {accounts.loading ? <Loading /> : (
            <select required value={form.assetId} onChange={(e) => setForm({ ...form, assetId: e.target.value })}>
              <option value="">Choose</option>
              {(accounts.data?.items || []).map((a) => <option key={a.id} value={a.id.replace(/^act_/, "")}>{a.name} · {a.id}</option>)}
            </select>
          )}
        </Field>
        <div className="form-grid flush"><OwnerFields form={form} setForm={setForm} brands={brands} /></div>
        <BrandChecks brands={brands} value={form.authorizedBrandCodes} onChange={(authorizedBrandCodes) => setForm({ ...form, authorizedBrandCodes })} />
        <div className="modal-actions"><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy || !form.assetId}>Authorize</button></div>
      </form>
    </Modal>
  );
}

function DatasetDialog({ datasets, brands, onClose, onSave }) {
  const [choice, setChoice] = useState("");
  const [authorized, setAuthorized] = useState([]);
  const dataset = datasets.find((d) => `${d.workspaceId}|${d.profileId}` === choice);
  return (
    <Modal title="Share a dataset" onClose={onClose}>
      <form className="modal-body lp-steps" onSubmit={(e) => { e.preventDefault(); onSave({ kind: "DATASET", workspaceId: dataset.workspaceId, profileId: dataset.profileId, authorizedBrandCodes: authorized }); }}>
        <Field label="Dataset" hint="Tracking profiles of your brands (Settings → Integrations → Meta Tracking).">
          <select required value={choice} onChange={(e) => setChoice(e.target.value)}>
            <option value="">Choose</option>
            {datasets.map((d) => <option key={`${d.workspaceId}|${d.profileId}`} value={`${d.workspaceId}|${d.profileId}`}>{d.name} · {d.pixelId} · {brandLabel(d.brandCode)}</option>)}
          </select>
        </Field>
        <BrandChecks brands={brands.filter((b) => b !== dataset?.brandCode)} value={authorized} onChange={setAuthorized} />
        <p className="muted">Conversions of those brands' pages will be sent to this dataset with its Conversions API settings.</p>
        <div className="modal-actions"><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={!dataset || !authorized.length}>Share</button></div>
      </form>
    </Modal>
  );
}

function BrandsDialog({ grant, brands, onClose, onSave }) {
  const [value, setValue] = useState(grant.authorizedBrandCodes);
  const [active, setActive] = useState(grant.active);
  return (
    <Modal title={`Access · ${grant.name || grant.assetId}`} onClose={onClose}>
      <form className="modal-body lp-steps" onSubmit={(e) => { e.preventDefault(); onSave({ authorizedBrandCodes: value, active }); }}>
        <BrandChecks brands={brands} value={value} onChange={setValue} />
        <label className="switch-field"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Authorization active</label>
        <p className="muted">Removing a brand is refused while one of its pages is associated with this ad account. Revoking a shared dataset stops tracking on the pages using it; it never falls back to another dataset.</p>
        <div className="modal-actions"><button type="button" onClick={onClose}>Cancel</button><button className="primary">Save</button></div>
      </form>
    </Modal>
  );
}

function SimpleDialog({ title, confirm, onClose, onConfirm, children }) {
  const [value, setValue] = useState("");
  return (
    <Modal title={title} onClose={onClose}>
      <form className="modal-body" onSubmit={(e) => { e.preventDefault(); onConfirm(value); }}>
        {children(value, setValue)}
        <div className="modal-actions"><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={!value}>{confirm}</button></div>
      </form>
    </Modal>
  );
}

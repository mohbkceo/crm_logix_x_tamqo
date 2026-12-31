import { useState } from "react";
import { api, useApi, useConfig, money } from "../api";
import { P, can, hasBusinessAccess, useUser, Can } from "../access";
import { organizationBrands, brandLabel } from "../app/providers/OrganizationContext";
import { PageHeader, DataTable, Field, Modal, ErrorBox } from "../components";
export function Agencies({ heading }) {
  const user = useUser(),
    result = useApi("/delivery-agencies"),
    configuration = useConfig(),
    [editing, setEditing] = useState(null),
    [rates, setRates] = useState(null),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const brands = organizationBrands().filter((b) => hasBusinessAccess(user, b));
  async function save(e) {
    e.preventDefault();
    setBusy(true);
    const form = e.currentTarget,
      fields = new FormData(form),
      body = { ...editing };
    delete body._id;
    if (fields.get("apiKey") || fields.get("tenantId") || fields.get("bearerToken"))
      body.credentials = {
        apiKey: fields.get("apiKey"),
        tenantId: fields.get("tenantId"),
        ...(fields.get("bearerToken") ? { bearerToken: fields.get("bearerToken") } : {}),
      };
    else if (fields.get("token") || fields.get("key"))
      body.credentials = { token: fields.get("token"), key: fields.get("key") };
    form.querySelectorAll("input[type=password]").forEach((i) => {
      i.value = "";
    });
    if (editing._id && !can(user, P.deliveryAgencies.assignBusinesses))
      delete body.businesses;
    if (editing._id && !can(user, P.deliveryAgencies.disable))
      delete body.active;
    try {
      await api("/delivery-agencies" + (editing._id ? "/" + editing._id : ""), {
        method: editing._id ? "PATCH" : "POST",
        body,
      });
      setEditing(null);
      result.reload();
      // The first agency of an organization can add its wilayas.
      if (!editing._id) configuration.reload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function test(r) {
    setError("");
    setMessage("");
    try {
      const data = await api(`/delivery-agencies/${r._id}/test`, {
        method: "POST",
      });
      setMessage(data.message);
    } catch (e) {
      setError(e.message);
    }
  }
  return (
    <>
      <PageHeader
        heading={heading}
        title="Delivery agencies"
        description="Business assignments, agency rates and protected API credentials."
      >
        <Can permission={P.deliveryAgencies.create}>
          <button
            className="primary"
            onClick={() =>
              setEditing({
                name: "",
                code: "",
                active: true,
                // A single brand is the only possible choice.
                businesses: brands.length === 1 ? brands : [],
                integrationType: "MANUAL",
                apiProvider: "MANUAL",
                config: {},
                capabilities: {
                  createShipment: true,
                  updateShipment: false,
                  deleteShipment: false,
                  tracking: true,
                  readyToShip: true,
                  pricing: true,
                },
              })
            }
          >
            Add agency
          </button>
        </Can>
      </PageHeader>
      <ErrorBox error={error || result.error} />
      {message && <p className="note">{message}</p>}
      <div className="panel">
      <DataTable
        rows={result.data || []}
        columns={[
          { key: "name", label: "Agency" },
          {
            key: "businesses",
            label: "Businesses",
            render: (r) => r.businesses.map(brandLabel).join(", "),
          },
          {
            key: "integrationType", label: "Integration",
            render: (r) => r.apiProvider === "ABEX" ? "ABEX TMS" : r.apiProvider || r.integrationType,
          },
          {
            key: "active",
            label: "Status",
            render: (r) => (r.active ? "Active" : "Disabled"),
          },
          {
            key: "credentialsConfigured",
            label: "Connection",
            render: (r) =>
              r.integrationType === "MANUAL"
                ? "Manual"
                : r.credentialsConfigured
                  ? "Credentials configured"
                  : "Not configured",
          },
          {
            key: "actions",
            label: "Actions",
            render: (r) => (
              <div className="row-actions">
                <Can permission={P.deliveryAgencies.update}>
                  <button
                    onClick={() =>
                      setEditing({
                        _id: r._id,
                        name: r.name,
                        code: r.code,
                        active: r.active,
                        businesses: r.businesses,
                        integrationType: r.integrationType,
                        apiProvider: r.apiProvider,
                        config: r.config || {},
                        capabilities: r.capabilities,
                      })
                    }
                  >
                    Edit
                  </button>
                </Can>
                <button onClick={() => setRates(r)}>Rates</button>
                <Can permission={P.deliveryAgencies.testConnection}>
                  <button onClick={() => test(r)}>Test connection</button>
                </Can>
                <Can permission={P.deliveryAgencies.disable}>
                  <button
                    onClick={async () => {
                      try {
                        await api("/delivery-agencies/" + r._id, {
                          method: "PATCH",
                          body: { active: !r.active },
                        });
                        result.reload();
                      } catch (e) {
                        setError(e.message);
                      }
                    }}
                  >
                    {r.active ? "Disable" : "Enable"}
                  </button>
                </Can>
              </div>
            ),
          },
        ]}
      />
      </div>
      {editing && (
        <Modal
          title={editing._id ? "Edit agency" : "Add agency"}
          onClose={() => setEditing(null)}
        >
          <form className="modal-body" onSubmit={save}>
            <ErrorBox error={error} />
            {["name", "code"].map((k) => (
              <Field key={k} label={k === "name" ? "Agency name" : "Code"}>
                <input
                  required
                  value={editing[k]}
                  onChange={(e) =>
                    setEditing({ ...editing, [k]: e.target.value })
                  }
                />
              </Field>
            ))}
            <fieldset>
              <legend>Businesses</legend>
              {brands.map((b) => (
                <label key={b}>
                  <input
                    type="checkbox"
                    disabled={!can(user, P.deliveryAgencies.assignBusinesses)}
                    checked={editing.businesses.includes(b)}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        businesses: e.target.checked
                          ? [...editing.businesses, b]
                          : editing.businesses.filter((x) => x !== b),
                      })
                    }
                  />
                  {brandLabel(b)}
                </label>
              ))}
              {!brands.length && <p>No brand is available to you in this organization.</p>}
            </fieldset>
            <Field label="Integration">
              <select
                value={editing.integrationType}
                onChange={(e) =>
                  setEditing({
                    ...editing,
                    integrationType: e.target.value,
                    apiProvider:
                      e.target.value === "API" ? "ABEX" : "MANUAL",
                    config: {
                      ...editing.config,
                      baseUrl: undefined,
                    },
                  })
                }
              >
                <option>MANUAL</option>
                <option>API</option>
              </select>
            </Field>
            {editing.integrationType === "API" && editing.apiProvider === "ABEX" && (
              <Can permission={P.deliveryAgencies.manageCredentials}>
                <p>ABEX TMS</p>
                {[
                  ["tenantId", "ABEX tenant ID"],
                  ["apiKey", "Replace ABEX API key"],
                  ["bearerToken", "Bearer token, if required"],
                ].map(([name, label]) => (
                  <Field key={name} label={label}>
                    <input type="password" name={name} autoComplete="new-password" />
                  </Field>
                ))}
              </Can>
            )}
            {editing.integrationType === "API" && editing.apiProvider === "PROCOLIS" && (
              <>
                <p>API provider: PROCOLIS</p>
                <Field label="Base URL">
                  <input
                    value={editing.config.baseUrl || ""}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        config: { ...editing.config, baseUrl: e.target.value },
                      })
                    }
                  />
                </Field>
                <Can permission={P.deliveryAgencies.manageCredentials}>
                  <Field label="Replace token">
                    <input
                      type="password"
                      name="token"
                      autoComplete="new-password"
                    />
                  </Field>
                  <Field label="Replace key">
                    <input
                      type="password"
                      name="key"
                      autoComplete="new-password"
                    />
                  </Field>
                </Can>
              </>
            )}
            <Field label="Notes">
              <textarea
                value={editing.config.notes || ""}
                onChange={(e) =>
                  setEditing({
                    ...editing,
                    config: { ...editing.config, notes: e.target.value },
                  })
                }
              />
            </Field>
            <fieldset>
              <legend>Capabilities</legend>
              {["createShipment", "updateShipment", "deleteShipment", "tracking", "readyToShip", "pricing"]
                .filter((k) => editing.apiProvider !== "ABEX" || !["updateShipment", "deleteShipment"].includes(k))
                .map((k) => (
                  <label key={k}>
                    <input
                      type="checkbox"
                      checked={Boolean(editing.capabilities?.[k])}
                      onChange={(e) =>
                        setEditing({
                          ...editing,
                          capabilities: {
                            ...editing.capabilities,
                            [k]: e.target.checked,
                          },
                        })
                      }
                    />
                    {k}
                  </label>
                ))}
            </fieldset>
            <button className="primary" disabled={busy}>
              Save agency
            </button>
          </form>
        </Modal>
      )}
      {rates && (
        <Modal title={rates.name + " — rates"} onClose={() => setRates(null)}>
          <AgencyRates agency={rates} />
        </Modal>
      )}
    </>
  );
}
function AgencyRates({ agency }) {
  const result = useApi(`/delivery-agencies/${agency._id}/rates`),
    { data: config, reload: reloadConfig } = useConfig(),
    [editing, setEditing] = useState({
      wilayaId: "",
      homePrice: 0,
      deskPrice: 0,
      active: true,
    }),
    [error, setError] = useState(""),
    [providerRates, setProviderRates] = useState(null),
    [applied, setApplied] = useState(""),
    [applying, setApplying] = useState(false);
  async function applyProviderRates() {
    if (!window.confirm(`Replace the rates of ${agency.name} with the current ABEX rates? Existing orders keep their delivery fee.`)) return;
    setError("");
    setApplied("");
    setApplying(true);
    try {
      const { total, updated, missing } = await api(`/delivery-agencies/${agency._id}/provider-rates/apply`, { method: "POST" });
      setApplied(
        `ABEX rates applied to ${total} wilayas, ${updated} changed.` +
          (missing.length ? ` No ABEX rate for: ${missing.join(", ")}.` : ""),
      );
      result.reload();
      reloadConfig();
    } catch (e) {
      setError(e.message);
    } finally {
      setApplying(false);
    }
  }
  async function loadProviderRates() {
    setError("");
    try {
      setProviderRates(await api(`/delivery-agencies/${agency._id}/provider-rates`));
    } catch (e) {
      setError(e.message);
    }
  }
  async function save(e) {
    e.preventDefault();
    try {
      await api(
        `/delivery-agencies/${agency._id}/rates` +
          (editing._id ? "/" + editing._id : ""),
        {
          method: editing._id ? "PATCH" : "POST",
          body: {
            ...editing,
            homePrice: Number(editing.homePrice),
            deskPrice: Number(editing.deskPrice),
          },
        },
      );
      setEditing({ wilayaId: "", homePrice: 0, deskPrice: 0, active: true });
      result.reload();
    } catch (e) {
      setError(e.message);
    }
  }
  const wilayaOf = (r) => config?.wilayas.find((w) => w._id === r.wilayaId);
  const rates = [...(result.data || [])].sort((a, b) =>
    (wilayaOf(a)?.agencyId || "").localeCompare(wilayaOf(b)?.agencyId || ""));
  return (
    <div className="modal-body">
      <ErrorBox error={error || result.error} />
      <Can permission={P.deliveryAgencies.manageRates}>
        {agency.apiProvider === "ABEX" && agency.capabilities?.pricing && (
          <details>
            <summary>ABEX rates</summary>
            <div className="row-actions">
              <button type="button" onClick={loadProviderRates}>Fetch ABEX rates</button>
              <button type="button" className="primary" disabled={applying} onClick={applyProviderRates}>
                {applying ? "Applying…" : "Use ABEX rates"}
              </button>
            </div>
            {applied && <p className="note" role="status">{applied}</p>}
            {providerRates && <DataTable
              rows={providerRates.map((row) => ({ ...row, _id: row.territoryId }))}
              empty="ABEX returned no rates."
              columns={[
                { key: "name", label: "Territory", render: (row) => row.name || row.territoryId },
                { key: "prices", label: "Effective prices", render: (row) => row.prices.map((p) =>
                  `${p.deliveryType} ${money(p.discountedPriceTtc ?? p.discountedPrice ?? p.priceTtc ?? p.price)}`).join(" / ") },
              ]}
            />}
          </details>
        )}
      </Can>
      <DataTable
        rows={rates}
        columns={[
          {
            key: "wilayaId",
            label: "Wilaya",
            render: (r) =>
              config.wilayas.find((w) => w._id === r.wilayaId)?.name ||
              r.wilayaId,
          },
          {
            key: "homePrice",
            label: "Home",
            render: (r) => money(r.homePrice),
          },
          {
            key: "deskPrice",
            label: "Desk",
            render: (r) => money(r.deskPrice),
          },
          {
            key: "active",
            label: "Active",
            render: (r) => (r.active ? "Yes" : "No"),
          },
          {
            key: "action",
            label: "Action",
            render: (r) => (
              <Can permission={P.deliveryAgencies.manageRates}>
                <button onClick={() => setEditing(r)}>Edit</button>
              </Can>
            ),
          },
        ]}
      />
      <Can permission={P.deliveryAgencies.manageRates}>
        <form onSubmit={save}>
          <Field label="Wilaya">
            <select
              required
              value={editing.wilayaId}
              onChange={(e) =>
                setEditing({ ...editing, wilayaId: e.target.value })
              }
            >
              <option value="">Choose Wilaya</option>
              {config.wilayas.map((w) => (
                <option key={w._id} value={w._id}>
                  {w.name}
                </option>
              ))}
            </select>
          </Field>
          {["homePrice", "deskPrice"].map((k) => (
            <Field
              key={k}
              label={k === "homePrice" ? "Home (DA)" : "Desk (DA)"}
            >
              <input
                type="number"
                required
                min="0"
                step="0.01"
                value={editing[k]}
                onChange={(e) =>
                  setEditing({ ...editing, [k]: e.target.value })
                }
              />
            </Field>
          ))}
          <label>
            <input
              type="checkbox"
              checked={editing.active}
              onChange={(e) =>
                setEditing({ ...editing, active: e.target.checked })
              }
            />
            Active
          </label>
          <button className="primary">Save rate</button>
        </form>
      </Can>
    </div>
  );
}

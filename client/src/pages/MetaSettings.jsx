import { useState } from "react";
import { Pencil, Plus, RefreshCw } from "lucide-react";
import { api, useApi } from "../api";
import {
  Badge,
  DataTable,
  ErrorBox,
  Field,
  Loading,
  Modal,
  Panel,
} from "../components";
import { useBusiness } from "../app/providers/BusinessContext";

const eventLabels = {
  PageView: "Page visit",
  InitiateCheckout: "Checkout started",
  Lead: "Order request submitted",
};
const emptyProfile = { name: "", accountId: "", pixelId: "" };
const emptyPage = {
  name: "",
  url: "",
  profileId: null,
  events: ["PageView"],
  enabled: false,
};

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
  const [draft, setDraft] = useState(initial);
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
      await api(base + "/" + type + "/" + (draft._id || "new"), {
        method: "PUT",
        body: { ...draft, revision: data.revision },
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
                  <Field label="Ad account ID">
                    <input
                      required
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
          {draft._id && (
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
                (!isPage && !(draft.accountId && draft.pixelId))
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

function BusinessSettings({ business }) {
  const base = "/settings/meta/" + business;
  const { data, loading, error, reload } = useApi(base, {
    keepPreviousData: false,
  });
  const [editor, setEditor] = useState(null);
  const [connection, setConnection] = useState(false);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [failure, setFailure] = useState("");
  const [install, setInstall] = useState(null);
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
  return (
    <div className="meta-fields">
      {feedback && <p role="status">{feedback}</p>}
      <Panel
        title="Meta asset access"
        subtitle="Connect a token to browse ad accounts and create pixels, or register existing assets by ID."
        action={
          <button
            onClick={() => {
              setConnection(true);
              setFailure("");
            }}
          >
            {data.hasCredential ? "Manage token" : "Connect Meta"}
          </button>
        }
      >
        <div className="detail-body">
          <Badge tone={data.hasCredential ? "delivered" : undefined}>
            {data.hasCredential ? "Token saved" : "No token saved"}
          </Badge>
        </div>
      </Panel>
      <Panel
        title="Tracking profiles"
        subtitle="Each profile pairs an ad account with a web pixel or dataset."
        action={
          <button onClick={() => edit("profiles", emptyProfile)}>
            <Plus size={15} />
            Add profile
          </button>
        }
      >
        <DataTable
          rows={data.profiles}
          empty="No tracking profiles yet."
          columns={[
            { key: "name", label: "Profile" },
            { key: "accountId", label: "Ad account ID" },
            { key: "pixelId", label: "Pixel / dataset ID" },
            {
              key: "actions",
              label: "",
              render: (row) => (
                <button onClick={() => edit("profiles", row)}>
                  <Pencil size={14} />
                  Edit
                </button>
              ),
            },
          ]}
        />
      </Panel>
      <Panel
        title="Landing pages"
        subtitle="Choose a profile and the events each page sends after consent."
        action={
          <button onClick={() => edit("pages", emptyPage)}>
            <Plus size={15} />
            Add page
          </button>
        }
      >
        <DataTable
          rows={data.pages}
          empty="No landing pages linked."
          columns={[
            {
              key: "name",
              label: "Page",
              render: (row) => (
                <div>
                  {row.name}
                  <br />
                  <small>{row.url}</small>
                </div>
              ),
            },
            {
              key: "profileId",
              label: "Profile",
              render: (row) => profileName(row.profileId),
            },
            {
              key: "enabled",
              label: "Tracking",
              render: (row) => (
                <Badge tone={row.enabled ? "delivered" : undefined}>
                  {row.enabled ? "Enabled" : "Paused"}
                </Badge>
              ),
            },
            {
              key: "actions",
              label: "",
              render: (row) => (
                <div className="row-actions">
                  <button onClick={() => edit("pages", row)}>Edit</button>
                  <button onClick={() => setInstall(row)}>Setup</button>
                </div>
              ),
            },
          ]}
        />
      </Panel>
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
        <Modal
          title={"Connect " + install.name}
          onClose={() => setInstall(null)}
        >
          <div className="modal-body">
            <Field
              label="LOGIX_META_CONFIG_URL"
              hint="Set this variable on the landing-page server and restart it. Later profile and event changes apply on the next page load."
            >
              <input
                readOnly
                onFocus={(e) => e.target.select()}
                value={location.origin + "/api/public/meta/" + install._id}
              />
            </Field>
            <p>
              The connector checks the published page address against{" "}
              {install.url}.
            </p>
          </div>
        </Modal>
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

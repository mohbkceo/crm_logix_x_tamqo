import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Check, Download, Maximize2, Play, RefreshCw } from "lucide-react";
import { api, date, useApi } from "../../../api";
import { ActionMenu, Badge, Banner, ConfirmDialog, DataTable, ErrorBox, Field, Loading, Modal, Pagination, Panel, Tabs, useToast } from "../../../components";
import { CONNECTION_STATUSES, TARGET_TECHNOLOGIES } from "../../../../../shared/externalLanding.js";
import { Chip } from "../LandingPages";
import { amount, CAPABILITY_LABELS, configurationText, environmentText, promptState } from "./model";
import { Code, CopyButton, download } from "./parts";

const TABS = [["connection", "Connection"], ["endpoints", "API endpoints"], ["prompt", "AI integration prompt"], ["testing", "Testing and logs"]];

// Everything needed to connect the website. Each part loads when opened.
export function IntegrationCenter({ editor }) {
  const [search, setSearch] = useSearchParams();
  const wanted = search.get("center");
  const tab = TABS.some(([k]) => k === wanted) ? wanted : "connection";
  const open = (key) => setSearch((s) => {
    const next = new URLSearchParams(s);
    next.set("center", key);
    return next;
  });
  // A saved configuration gives new documentation and a new prompt.
  const version = editor.data.page.external.version;
  return (
    <div className="xl-stack">
      <Tabs label="Integration Center" value={tab} options={TABS} onChange={open} />
      {tab === "connection" && <ConnectionTab editor={editor} openTab={open} />}
      {tab === "endpoints" && <EndpointsTab key={version} editor={editor} />}
      {tab === "prompt" && <PromptTab key={version} editor={editor} />}
      {tab === "testing" && <TestingTab editor={editor} />}
    </div>
  );
}

export const useSelfTest = (editor) => {
  const [results, setResults] = useState({});
  const [running, setRunning] = useState("");
  async function run(endpoint, options = {}, key = endpoint) {
    setRunning(key);
    let result;
    try {
      result = await api(`/landing-pages/${editor.data.page._id}/external/test`, { method: "POST", body: { endpoint, ...options } });
    } catch (e) {
      result = { ok: false, error: e.message };
    }
    setResults((r) => ({ ...r, [key]: result }));
    setRunning("");
    return result;
  }
  return { results, running, run };
};
const testMessage = (r) => (r.error ? r.error : r.ok ? `${r.status} in ${r.ms} ms` : `${r.status} · ${r.response?.details?.[0]?.message || r.response?.message || r.response?.code}`);

// ---------------------------------------------------------------------------
// Connection

function ConnectionTab({ editor, openTab }) {
  const { page, organization, brand, connection, products, capabilities, can } = editor.data;
  const test = useSelfTest(editor);
  const status = CONNECTION_STATUSES[connection.status];
  const h = connection.health;
  const rows = [
    ["Organization", organization.name], ["Organization ID", organization._id, true], ["Brand", brand.name], ["Brand ID", brand._id, true],
    ["Landing page", page.name], ["Landing page ID", page._id, true], ["Website address", page.url, true],
    ["API base URL", connection.baseUrl, true], ["API version", connection.apiVersion], ["Authentication", "HMAC-SHA256 signed requests"], ["Environment", connection.environment],
  ];
  return (
    <div className="xl-two">
      <div className="xl-stack">
        <Panel title="Connection details" action={<CopyButton text={() => configurationText(editor.data)} label="Copy configuration" />}>
          <div className="xl-body">
            <dl className="xl-kv">
              {rows.map(([label, value, copy]) => (
                <div key={label}><dt>{label}</dt><dd>{value}</dd>{copy ? <CopyButton iconOnly text={value} label={`Copy ${label}`} /> : <span />}</div>
              ))}
            </dl>
          </div>
        </Panel>
        <Panel title="Products" subtitle="The website refers to each product by its key.">
          <DataTable
            rows={products} rowKey="key" empty="No product selected" emptyText="Select products in Products and shipping."
            columns={[
              { key: "name", label: "Product", render: (p) => <span className="cell-stack"><strong>{p.name}</strong>{p.variant && <small>{p.variant}</small>}</span> },
              { key: "key", label: "Integration key", render: (p) => <span className="xl-toolbar"><code>{p.key}</code><CopyButton iconOnly text={p.key} label={`Copy ${p.key}`} /></span> },
              { key: "price", label: "Price", align: "end", render: (p) => amount(p.price, p.currency) },
              { key: "ships", label: "Delivery", render: (p) => (p.requiresShipping ? "Shipped" : "None") },
              { key: "available", label: "", render: (p) => !p.available && <Chip tone="attention">Not sold now</Chip> },
            ]}
          />
        </Panel>
      </div>
      <div className="xl-stack">
        <Panel title="Status" action={<Chip tone={status.tone}>{status.label}</Chip>}>
          <div className="xl-body">
            <p className="muted">{status.hint}</p>
            <dl className="lp-kv">
              <dt>Last request</dt><dd>{h.lastRequestAt || h.lastConfigAt ? date(h.lastRequestAt || h.lastConfigAt, true) : "Never"}</dd>
              <dt>Last order</dt><dd>{h.lastOrderAt ? date(h.lastOrderAt, true) : "Never"}</dd>
              {capabilities.sync && <><dt>Last synchronization</dt><dd>{h.lastSyncAt ? date(h.lastSyncAt, true) : "Never"}</dd></>}
              {connection.status === "ERROR" && <><dt>Last error</dt><dd>{h.lastError}</dd></>}
            </dl>
            <div className="xl-toolbar">
              {can.manage && <button type="button" disabled={!connection.hasSecret || Boolean(test.running)} onClick={() => test.run("health")}>{test.running ? "Testing…" : "Test connection"}</button>}
              <PauseButton editor={editor} />
              <button type="button" onClick={() => openTab("testing")}>Open tests</button>
            </div>
            {test.results.health && <p role="status" className={test.results.health.ok ? "success-text" : "warning-text"}>{test.results.health.ok ? `The API answers and the secret is valid (${testMessage(test.results.health)}).` : testMessage(test.results.health)}</p>}
          </div>
        </Panel>
        <SecretPanel editor={editor} />
        <Panel title="Enabled for this page">
          <div className="xl-body"><div className="lp-chips">{Object.keys(CAPABILITY_LABELS).filter((k) => capabilities[k]).map((k) => <Chip key={k}>{CAPABILITY_LABELS[k]}</Chip>)}</div></div>
        </Panel>
      </div>
    </div>
  );
}

// Order reception: open, pause, resume.
export function PauseButton({ editor, primary = false }) {
  const { page, connection, can, checklist } = editor.data;
  const toast = useToast();
  const [pausing, setPausing] = useState(false);
  const base = `/landing-pages/${page._id}/external`;
  if (!can.publish || page.status === "ARCHIVED") return null;
  const missing = checklist.filter((c) => c.required && !c.done);
  async function activate() {
    if (await editor.run(() => api(`${base}/activate`, { method: "POST" }))) toast("The page accepts orders.");
  }
  return (
    <>
      {connection.live ? (
        <button type="button" disabled={editor.busy} onClick={() => setPausing(true)}>Pause orders</button>
      ) : (
        <button type="button" className={primary ? "primary" : ""} disabled={editor.busy || missing.length > 0} title={missing.map((c) => c.detail).join(" ") || undefined} onClick={activate}>
          {page.external.pausedAt ? "Resume orders" : "Activate"}
        </button>
      )}
      {pausing && (
        <ConfirmDialog title="Pause orders from this page?" confirmLabel="Pause orders" busy={editor.busy} onClose={() => setPausing(false)}
          onConfirm={async () => { await editor.run(() => api(`${base}/pause`, { method: "POST" })); setPausing(false); }}>
          New orders are refused until you resume. The website stays connected, and refunds or cancellations of existing orders are still accepted.
        </ConfirmDialog>
      )}
    </>
  );
}

function SecretPanel({ editor }) {
  const { page, connection, can } = editor.data;
  const [secret, setSecret] = useState("");
  const [confirm, setConfirm] = useState("");
  const path = `/landing-pages/${page._id}/external/secret`;
  const archived = page.status === "ARCHIVED";
  async function issue() {
    const result = await editor.run(async () => {
      const r = await api(path, { method: "POST" });
      setSecret(r.secret);
      return r.view;
    });
    if (result) setConfirm("");
  }
  return (
    <Panel title="Private secret">
      <div className="xl-body">
        <p className="muted">{connection.hasSecret ? `Issued ${date(connection.secretRotatedAt, true)}. It is stored encrypted and cannot be shown again.` : "The website's server signs its requests with a secret. Generate it, then add it to the server's environment variables."}</p>
        {can.manage && !archived && (
          <div className="xl-toolbar">
            <button type="button" className={connection.hasSecret ? "" : "primary"} disabled={editor.busy} onClick={() => (connection.hasSecret ? setConfirm("rotate") : issue())}>{connection.hasSecret ? "Replace secret" : "Generate secret"}</button>
            {connection.hasSecret && <button type="button" className="danger-text" disabled={editor.busy} onClick={() => setConfirm("revoke")}>Revoke</button>}
          </div>
        )}
        <Code title="Environment variables" text={environmentText(connection, page._id)} copyLabel="Copy variables" />
        <small className="muted">For the website's server only. Never use a public variable (VITE_…, NEXT_PUBLIC_…) for the secret.</small>
      </div>
      {confirm === "rotate" && (
        <ConfirmDialog title="Replace the secret?" confirmLabel="Replace secret" busy={editor.busy} onClose={() => setConfirm("")} onConfirm={issue}>
          The current secret stops working immediately. The website cannot send orders until its server uses the new one.
        </ConfirmDialog>
      )}
      {confirm === "revoke" && (
        <ConfirmDialog title="Revoke the secret?" confirmLabel="Revoke" destructive busy={editor.busy} onClose={() => setConfirm("")}
          onConfirm={async () => { await editor.run(() => api(path, { method: "DELETE" })); setConfirm(""); }}>
          Every request of the website is refused until you generate a new secret. Orders already received are kept.
        </ConfirmDialog>
      )}
      {secret && (
        <Modal title="Copy the secret now" onClose={() => setSecret("")}>
          <div className="modal-body xl-secret">
            <Banner tone="warning">This is the only time the secret is shown. Add it to the website's server, then close this window.</Banner>
            <Code title="Environment variables" text={environmentText(connection, page._id, secret)} copyLabel="Copy variables" />
            <div className="xl-toolbar"><CopyButton text={secret} label="Copy secret only" /></div>
            <div className="modal-actions"><button type="button" className="primary" onClick={() => setSecret("")}>I have saved it</button></div>
          </div>
        </Modal>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// API endpoints

const EXPORTS = [["markdown", "Markdown", "md"], ["openapi", "OpenAPI (JSON)", "openapi.json"], ["postman", "Postman collection", "postman_collection.json"]];

function EndpointsTab({ editor }) {
  const { page, can, connection } = editor.data;
  const toast = useToast();
  const docs = useApi(`/landing-pages/${page._id}/external/docs`);
  const [selected, setSelected] = useState("");
  const [language, setLanguage] = useState("fetch");
  const test = useSelfTest(editor);
  if (docs.loading && !docs.data) return <Loading />;
  if (!docs.data) return <ErrorBox error={docs.error} />;
  const { endpoints, languages, authentication } = docs.data;
  const e = endpoints.find((x) => x.id === selected) || endpoints[0];
  const groups = [...new Set(endpoints.map((x) => x.group))];
  const exported = (format) => api(`/landing-pages/${page._id}/external/docs?format=${format}`, { asBlob: true });
  async function save(format, extension) {
    try {
      download(`erp-integration.${extension}`, await exported(format));
    } catch (error) {
      toast(error.message);
    }
  }
  const result = test.results[e.id];
  return (
    <div className="xl-stack">
      <div className="xl-toolbar">
        <span className="muted">{endpoints.length} endpoints for this page</span>
        <span className="push" />
        <CopyButton text={async () => (await exported("markdown")).text()} label="Copy all documentation" />
        <ActionMenu label="Download" items={EXPORTS.map(([format, label, extension]) => ({ label, icon: Download, onClick: () => save(format, extension) }))} />
      </div>
      <div className="xl-api">
        <Panel>
          <nav aria-label="Endpoints" style={{ padding: 8 }}>
            {groups.map((group) => (
              <div key={group}>
                <h3>{group}</h3>
                {endpoints.filter((x) => x.group === group).map((x) => (
                  <button key={x.id} type="button" aria-current={x.id === e.id} onClick={() => setSelected(x.id)}><span className={`xl-method ${x.method}`}>{x.method}</span>{x.title}</button>
                ))}
              </div>
            ))}
          </nav>
        </Panel>
        <Panel title={e.title} subtitle={e.purpose} action={e.live && <Chip tone="info">Needs an active page</Chip>}>
          <div className="xl-body">
            <div className="xl-url"><span className={`xl-method ${e.method}`}>{e.method}</span><code>{e.url}</code><CopyButton iconOnly text={e.url} label="Copy URL" /></div>
            <Rows title="Headers" head={["Header", "Value"]} rows={e.headers.map((h) => [<code key="n">{h.name}</code>, h.description])} />
            <details>
              <summary>How to sign a request</summary>
              <p>Signature = {authentication.method}, in hexadecimal, of <code>{authentication.canonical}</code></p>
              <ul>{authentication.notes.map((n) => <li key={n}>{n}</li>)}</ul>
            </details>
            <Rows title="Path parameters" head={["Name", "Description"]} rows={e.params.map((p) => [<code key="n">{p.name}</code>, p.description])} />
            <Rows title="Query parameters" head={["Name", "Required", "Description"]} rows={e.query.map((p) => [<code key="n">{p.name}</code>, p.required ? "Yes" : "No", p.description])} />
            <Rows title="Request body" head={["Field", "Type", "Required", "Description"]} rows={e.fields.map((f) => [<code key="n">{f.path}</code>, f.type, f.required ? (f.conditional ? "With its parent" : "Yes") : "No", [f.description, f.limits].filter(Boolean).map((t) => t.replace(/\.$/, "")).join(". ")])} />
            <div>
              <Tabs label="Code example language" value={language} onChange={setLanguage} options={Object.entries(languages).map(([k, v]) => [k, v.label])} />
              <Code title="Server-side example" text={e.snippets[language]} copyLabel="Copy example" />
            </div>
            {e.request && <Code title="Request body" text={JSON.stringify(e.request, null, 2)} copyLabel="Copy request" />}
            {e.response ? <Code title={`Response (${e.successStatus})`} text={JSON.stringify(e.response, null, 2)} copyLabel="Copy response" /> : <p className="muted">Finish the configuration of this page to see an example response.</p>}
            <Rows title="Errors" head={["HTTP", "Code", "Meaning", "What to do"]} rows={e.errors.map((x) => [x.status, <code key="c">{x.code}</code>, x.message, x.fix])} />
            {e.errorExample && <Code title="Example of a refused request (422)" text={JSON.stringify(e.errorExample, null, 2)} />}
            {e.testable && can.manage && (
              <div className="xl-stack">
                <div className="xl-toolbar">
                  <button type="button" disabled={!connection.hasSecret || Boolean(test.running)} onClick={() => test.run(e.id)}><Play size={14} aria-hidden="true" /> {test.running ? "Running…" : "Test endpoint"}</button>
                  <small className="muted">{connection.hasSecret ? "Runs the example with this page's secret. Nothing is recorded as an order." : "Generate the secret in Connection first."}</small>
                </div>
                {result && (result.response ? <Code title={`Test result: ${testMessage(result)}`} text={JSON.stringify(result.response, null, 2)} /> : <ErrorBox error={result.error} />)}
              </div>
            )}
          </div>
        </Panel>
      </div>
    </div>
  );
}

function Rows({ title, head, rows }) {
  if (!rows.length) return null;
  return (
    <div>
      <strong>{title}</strong>
      <div className="table-wrap" role="region" aria-label={title} tabIndex={0}>
        <table>
          <thead><tr>{head.map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
          <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} style={{ whiteSpace: j ? "normal" : undefined }}>{c}</td>)}</tr>)}</tbody>
        </table>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// AI integration prompt

function PromptTab({ editor }) {
  const { page, can } = editor.data;
  const path = `/landing-pages/${page._id}/external/prompt`;
  const loaded = useApi(path);
  const [answer, setAnswer] = useState(null);
  const data = answer || loaded.data;
  if (!data) return loaded.error ? <ErrorBox error={loaded.error} /> : <Loading />;
  return <PromptEditor data={data} path={path} editable={can.manage && page.status !== "ARCHIVED"} onSaved={setAnswer} />;
}

function PromptEditor({ data, path, editable, onSaved }) {
  const toast = useToast();
  const [draft, setDraft] = useState(null);
  const [settings, setSettings] = useState({ technology: data.technology, repositoryUrl: data.repositoryUrl, instructions: data.instructions });
  const [full, setFull] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState("");
  const prompt = promptState(data, draft);
  const changed = ["technology", "repositoryUrl", "instructions"].some((k) => settings[k] !== data[k]);
  async function put(body, message) {
    setBusy(true);
    setError("");
    try {
      onSaved(await api(path, { method: "PUT", body }));
      if (message) toast(message);
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  // Regenerating keeps the person's own text unless they agree to replace it.
  const regenerate = async () => {
    if (await put({ ...settings, custom: null }, "Prompt generated from the current configuration.")) setDraft(null);
    setConfirm("");
  };
  const saveCustom = async () => {
    if (await put({ custom: prompt.value }, "Your prompt is saved.")) setDraft(null);
  };
  const editorView = (
    <div className="xl-prompt xl-stack">
      <textarea aria-label="Integration prompt" spellCheck={false} readOnly={!editable} value={prompt.value} onChange={(e) => setDraft(e.target.value)} />
      <div className="xl-prompt-foot">
        <small className="muted" role="status">{prompt.characters.toLocaleString("en-GB")} characters{prompt.dirty ? " · Unsaved changes" : prompt.custom ? ` · Your version${data.customAt ? `, saved ${date(data.customAt, true)}` : ""}` : " · Generated"}</small>
        <div className="xl-toolbar">
          {editable && prompt.dirty && <button type="button" disabled={busy} onClick={() => setDraft(null)}>Discard changes</button>}
          {editable && <button type="button" disabled={busy || !prompt.dirty} onClick={saveCustom}>Save custom prompt</button>}
          {editable && prompt.custom && <button type="button" disabled={busy} onClick={() => setConfirm("reset")}>Reset to default</button>}
        </div>
      </div>
    </div>
  );
  return (
    <div className="xl-stack">
      <ErrorBox error={error} />
      {data.outdated && (
        <Banner tone="warning" title="Your saved prompt may be outdated" action={editable && <button type="button" onClick={() => setConfirm("regenerate")}>Regenerate prompt</button>}>
          The configuration of this page changed after you edited the prompt. Your text is kept until you regenerate it.
        </Banner>
      )}
      <Panel title="Integration prompt" subtitle="Paste it into Claude Code, Codex, Cursor or another coding assistant that can open the website's code."
        action={
          <div className="xl-toolbar">
            <button type="button" onClick={() => setFull(true)}><Maximize2 size={14} aria-hidden="true" /> Expand</button>
            <button type="button" onClick={() => download("erp-integration-prompt.md", new Blob([prompt.value], { type: "text/markdown" }))}><Download size={14} aria-hidden="true" /> Download</button>
            <CopyButton className="primary" text={() => prompt.value} label="Copy prompt" done="Prompt copied" />
          </div>
        }>
        <div className="xl-body">{editorView}</div>
      </Panel>
      <Panel title="Adapt the prompt">
        <div className="xl-body">
          <div className="form-grid">
            <Field label="Website technology">
              <select disabled={!editable} value={settings.technology} onChange={(e) => setSettings({ ...settings, technology: e.target.value })}>
                {Object.entries(TARGET_TECHNOLOGIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </Field>
            <Field label="Code repository (optional)"><input type="url" placeholder="https://github.com/…" disabled={!editable} value={settings.repositoryUrl} onChange={(e) => setSettings({ ...settings, repositoryUrl: e.target.value })} /></Field>
            <div className="span-2">
              <Field label="Your own instructions (optional)">
                <textarea rows={3} maxLength={4000} disabled={!editable} placeholder="Preserve the existing landing page design, animations, typography, responsive behavior and checkout experience." value={settings.instructions} onChange={(e) => setSettings({ ...settings, instructions: e.target.value })} />
              </Field>
            </div>
          </div>
          {editable && (
            <div className="xl-toolbar">
              <button type="button" disabled={busy} onClick={() => (prompt.custom || prompt.dirty ? setConfirm("regenerate") : regenerate())}><RefreshCw size={14} aria-hidden="true" /> {changed ? "Apply and regenerate" : "Regenerate prompt"}</button>
              <small className="muted">The prompt never contains the private secret.</small>
            </div>
          )}
        </div>
      </Panel>
      {full && (
        <Modal title="Integration prompt" className="xl-full" onClose={() => setFull(false)}>
          <div className="modal-body xl-stack">
            {editorView}
            <div className="modal-actions"><CopyButton text={() => prompt.value} label="Copy prompt" done="Prompt copied" /><button type="button" className="primary" onClick={() => setFull(false)}>Done</button></div>
          </div>
        </Modal>
      )}
      {confirm && (
        <ConfirmDialog title={confirm === "reset" ? "Reset to the generated prompt?" : "Replace your version?"} confirmLabel={confirm === "reset" ? "Reset" : "Replace"} destructive busy={busy} onClose={() => setConfirm("")} onConfirm={regenerate}>
          Your edited text is replaced by a prompt generated from the current configuration. Copy it first if you want to keep it.
        </ConfirmDialog>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Testing and logs

const HEALTH = { OK: ["success", "Working"], WARNING: ["attention", "Check"], ERROR: ["critical", "Problem"], IDLE: ["info", "Ready"], OFF: ["neutral", "Off"] };
const KINDS = { SELF_TEST: ["neutral", "ERP self-test"], CONNECTION: ["info", "Website request"], PRODUCTION: ["success", "Real activity"] };

function TestingTab({ editor }) {
  const { page, capabilities: c, connection, can, checklist, health, record } = editor.data;
  const test = useSelfTest(editor);
  const [logs, setLogs] = useState({ kind: "", page: 1, refresh: 0 });
  const [busy, setBusy] = useState(false);
  const tests = [
    ["health", "Authentication", "Signs a request with the stored secret."],
    ["config", "Page configuration", "Reads what the website receives when it starts."],
    ["products", "Products", "Lists keys, prices and availability."],
    ...(c.shipping ? [["wilayas", "Shipping lists", "Lists the wilayas and delivery methods."], ["rates", "Shipping prices", "Reads the delivery fees."]] : []),
    ...(c.desks ? [["desks", "Pickup offices", "Reads the offices from the courier."]] : []),
    ...(c.orders || c.sync ? [["checkoutQuote", "Checkout calculation", "Calculates a cart with the ERP rules."]] : []),
    ...(c.orders ? [["testOrder", "Cash-on-delivery order", "Simulates a submission. No order is created.", "ORDER"]] : []),
    ...(c.sync ? [["testOrder", "Paid order", "Simulates a verified online payment. No order is created.", "PAID_ORDER"]] : []),
    ...(c.leads ? [["testOrder", "Contact request", "Simulates a submission. Nothing is created.", "LEAD"]] : []),
    ...(c.tracking ? [["trackingConfig", "Tracking configuration", "Reads the Pixel and the event owners."]] : []),
  ].map(([id, label, detail, type]) => ({ id, label, detail, type, key: type || id }));
  async function refresh() {
    await editor.reload();
    setLogs((l) => ({ ...l, refresh: l.refresh + 1 }));
  }
  async function runAll() {
    setBusy(true);
    for (const t of tests) await test.run(t.id, t.type ? { type: t.type } : {}, t.key);
    setBusy(false);
    refresh();
  }
  return (
    <div className="xl-stack">
      <Banner tone="info">Tests never create orders, customers or shipments, never notify Telegram and never send a real conversion to Meta.</Banner>
      <div className="xl-two">
        <Panel title="Tests" action={can.manage && <button type="button" disabled={!connection.hasSecret || busy || Boolean(test.running)} onClick={runAll}><Play size={14} aria-hidden="true" /> {busy ? "Running…" : "Run all tests"}</button>}>
          {!connection.hasSecret && <p className="muted" style={{ padding: "0 16px" }}>Generate the secret in Connection first.</p>}
          <ul className="xl-list">
            {tests.map((t) => {
              const r = test.results[t.key];
              return (
                <li key={t.key}>
                  <div className="grow">{t.label}<small>{r ? testMessage(r) : t.detail}</small>{r?.ok && t.id === "testOrder" && <Simulation result={r.response} currency={page.external.currency} />}</div>
                  {r && <Chip tone={r.ok ? "success" : "critical"}>{r.ok ? "Passed" : "Failed"}</Chip>}
                  {can.manage && <button type="button" disabled={!connection.hasSecret || busy || Boolean(test.running)} aria-label={`Run ${t.label}`} onClick={() => test.run(t.id, t.type ? { type: t.type } : {}, t.key)}>{test.running === t.key ? "…" : "Run"}</button>}
                </li>
              );
            })}
            {c.tracking && can.meta && record.ownProfile && <MetaTest editor={editor} />}
          </ul>
        </Panel>
        <div className="xl-stack">
          <Checklist checklist={checklist} />
          <HealthPanel health={health} />
        </div>
      </div>
      <Logs pageId={page._id} logs={logs} setLogs={setLogs} onRefresh={refresh} />
    </div>
  );
}

function Simulation({ result, currency }) {
  const w = result.wouldTrigger;
  const lines = [
    result.total != null && `Total ${amount(result.total, currency)}`,
    w.phoneConfirmation ? "waits for phone confirmation" : "goes directly to preparation",
    `Telegram: ${w.telegram.join(", ") || "nobody"}`,
    `Meta: ${w.metaEvents.join(", ") || "nothing"}${w.purchaseLater ? ", then Purchase after the call" : ""}`,
  ].filter(Boolean);
  return <><small>A real one: {lines.join(" · ")}.</small>{result.warnings?.map((x) => <small key={x}>{x}</small>)}</>;
}

function MetaTest({ editor }) {
  const { page, record } = editor.data;
  const [state, setState] = useState(null);
  async function run() {
    setState({ busy: true });
    try {
      const r = await api(`/settings/meta/${page.brandCode}/profiles/${record.profileId}/test`, { method: "POST", body: {} });
      setState({ ok: r.status === "OK", text: r.status === "OK" ? "Meta accepts the events of this connection." : r.error });
    } catch (e) {
      setState({ ok: false, text: e.message });
    }
  }
  return (
    <li>
      <div className="grow">Meta Conversions API<small>{state?.text || "Sends a test event only when the connection has a test event code. Never a real conversion."}</small></div>
      {state?.text && <Chip tone={state.ok ? "success" : "attention"}>{state.ok ? "Passed" : "Check"}</Chip>}
      <button type="button" disabled={state?.busy} aria-label="Run Meta Conversions API" onClick={run}>{state?.busy ? "…" : "Run"}</button>
    </li>
  );
}

export function Checklist({ checklist, action }) {
  const left = checklist.filter((c) => c.required && !c.done).length;
  return (
    <Panel title="Before going live" subtitle={left ? `${left} required step${left > 1 ? "s" : ""} left.` : "Every required step is done."} action={action}>
      <ul className="xl-list">
        {checklist.map((c) => (
          <li key={c.key}>
            <span className={`xl-check ${c.done ? "done" : ""}`} role="img" aria-label={c.done ? "Done" : "To do"}>{c.done && <Check size={12} aria-hidden="true" />}</span>
            <div className="grow">{c.label}{!c.done && <small>{c.required ? c.detail : `Recommended. ${c.detail}`}</small>}</div>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

export function HealthPanel({ health }) {
  return (
    <Panel title="Health">
      <ul className="xl-list">
        {health.map((h) => (
          <li key={h.key}><div className="grow">{h.label}<small>{h.detail}{h.at ? ` ${date(h.at, true)}` : ""}</small></div><Chip tone={HEALTH[h.state][0]}>{HEALTH[h.state][1]}</Chip></li>
        ))}
      </ul>
    </Panel>
  );
}

function Logs({ pageId, logs, setLogs, onRefresh }) {
  const query = new URLSearchParams({ page: logs.page, ...(logs.kind ? { kind: logs.kind } : {}), r: logs.refresh });
  const result = useApi(`/landing-pages/${pageId}/external/logs?${query}`);
  const data = result.data;
  return (
    <Panel title="Activity" subtitle={data ? `Requests of the last ${data.retentionDays} days. Customer data is never stored here.` : ""}
      action={<div className="xl-toolbar xl-nowrap">
        <select aria-label="Type of activity" value={logs.kind} onChange={(e) => setLogs({ ...logs, kind: e.target.value, page: 1 })}>
          <option value="">All activity</option>
          {Object.entries(KINDS).map(([k, [, label]]) => <option key={k} value={k}>{label}</option>)}
        </select>
        <button type="button" onClick={onRefresh}><RefreshCw size={14} aria-hidden="true" /> Refresh</button>
      </div>}>
      <ErrorBox error={result.error} />
      {data && (
        <>
          <DataTable
            rows={data.items} empty="No activity yet" emptyText="Requests from the website and tests appear here."
            columns={[
              { key: "at", label: "Time", render: (l) => date(l.at, true) },
              { key: "kind", label: "Type", render: (l) => <Chip tone={KINDS[l.kind][0]}>{KINDS[l.kind][1]}</Chip> },
              { key: "path", label: "Endpoint", render: (l) => <code>{l.method} {l.path}</code> },
              { key: "status", label: "Status", render: (l) => <Badge tone={l.status < 400 ? "success" : "critical"}>{l.status}</Badge> },
              { key: "ms", label: "Time taken", align: "end", render: (l) => `${l.ms} ms` },
              { key: "error", label: "Error", render: (l) => l.error || "—" },
              { key: "requestId", label: "Request ID", render: (l) => <code title={l.requestId}>{l.requestId?.slice(0, 8)}</code> },
            ]}
          />
          {data.total > data.limit && <Pagination page={data.page} limit={data.limit} total={data.total} onChange={(p) => setLogs({ ...logs, page: p })} />}
        </>
      )}
    </Panel>
  );
}

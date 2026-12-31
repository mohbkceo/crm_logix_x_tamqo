import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { api, useApi } from "../../../api";
import { ErrorBox, Loading, PageHeader } from "../../../components";
import { useBusiness } from "../../../app/providers/BusinessContext";
import { currentOrganization } from "../../../app/providers/OrganizationContext";
import { CommerceForm } from "./CommerceForm";
import { GeneralForm } from "./GeneralForm";
import { IntegrationCenter } from "./IntegrationCenter";
import { MetaForm } from "./MetaForm";
import { commerceProblems, emptyGeneral, generalPatch, generalProblems } from "./model";
import { Problems } from "./parts";
import { useDrafts } from "./useDrafts";

const STEPS = ["General information", "Products and fulfillment", "Meta tracking", "Integration Center"];
const LIST = { to: "/marketing/landing-pages", label: "Landing pages" };

function Steps({ current, reached, onOpen }) {
  return (
    <ol className="xl-steps" aria-label="Setup steps">
      {STEPS.map((label, i) => (
        <li key={label} className={i + 1 === current ? "current" : i + 1 <= reached ? "done" : ""}>
          <button type="button" aria-current={i + 1 === current ? "step" : undefined} disabled={i + 1 > reached || !onOpen} onClick={() => onOpen(i + 1)}>
            Step {i + 1}<strong>{label}</strong>
          </button>
        </li>
      ))}
    </ol>
  );
}

// Step 1 before the page exists. The draft stays in this browser until the
// page can be created (it needs a name and an address).
export function ConnectExternalPage() {
  const navigate = useNavigate();
  const { business } = useBusiness();
  const organization = currentOrganization();
  const storageKey = `erp.external-page.${organization?._id || "legacy"}`;
  const options = useApi("/landing-pages/options");
  const [draft, setDraft] = useState(() => {
    try {
      return { ...emptyGeneral(), ...JSON.parse(localStorage.getItem(storageKey)) };
    } catch {
      return emptyGeneral();
    }
  });
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    localStorage.setItem(storageKey, JSON.stringify(draft));
  }, [draft, storageKey]);
  const brands = options.data?.brands || [];
  const brandCode = [draft.brandCode, business].find((code) => brands.some((b) => b.code === code)) || brands[0]?.code || "";
  const problems = generalProblems(draft);
  async function create() {
    setShown(true);
    if (Object.keys(problems).length) return;
    setBusy(true);
    setError("");
    try {
      const created = await api("/landing-pages/external", { method: "POST", body: { ...generalPatch(draft), brandCode } });
      localStorage.removeItem(storageKey);
      navigate(`/marketing/landing-pages/${created.page._id}?step=2`, { replace: true });
    } catch (e) {
      if (!e.stale) setError(e.message);
      setBusy(false);
    }
  }
  if (options.loading && !options.data) return <Loading />;
  return (
    <div className="xl-narrow">
      <PageHeader title="Connect an external page" back={LIST} />
      <Steps current={1} reached={1} />
      <div className="xl-stack">
        <ErrorBox error={error || options.error} />
        <GeneralForm value={{ ...draft, brandCode }} onChange={setDraft} problems={shown ? problems : {}} disabled={busy} brands={brands} organization={organization?.name || "LogiX"} />
      </div>
      <div className="xl-nav">
        <button type="button" onClick={() => navigate(LIST.to)}>Cancel</button>
        <button type="button" className="primary" disabled={busy || !brandCode || !options.data?.can.manage} onClick={create}>{busy ? "Creating…" : "Continue"} <ArrowRight size={14} aria-hidden="true" /></button>
      </div>
    </div>
  );
}

// Steps 1 to 4 of an existing page. Leaving at any point keeps the draft;
// opening the page again resumes at the last step.
export function ExternalWizard({ editor }) {
  const { page, organization, brand, can } = editor.data;
  const [search, setSearch] = useSearchParams();
  const edits = useDrafts(editor, { auto: can.manage });
  const options = useApi(`/landing-pages/external/options?brand=${page.brandCode}`);
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const complete = Boolean(page.external.setupCompletedAt);
  const reached = complete ? 4 : Math.min(3, Math.max(2, page.external.setupStep || 2));
  const wanted = Number(search.get("step")) || reached;
  const step = Math.min(4, Math.max(1, wanted > reached && wanted === 4 ? reached : wanted));
  const { drafts, problems } = edits;
  const currency = drafts.general.currency || options.data?.organization.currency || "DZD";
  const blocking = { 1: problems.general, 2: commerceProblems(drafts.commerce, { required: true }), 3: problems.tracking, 4: [] }[step];

  function open(next) {
    setShown(false);
    setSearch((s) => {
      const params = new URLSearchParams(s);
      params.set("step", next);
      return params;
    });
    window.scrollTo({ top: 0 });
  }
  async function go(next) {
    setBusy(true);
    await edits.save();
    setBusy(false);
    open(next);
  }
  async function forward() {
    setShown(true);
    if (blocking.length) return;
    if (step === 3 && commerceProblems(drafts.commerce, { required: true }).length) return open(2);
    setBusy(true);
    const saved = await edits.save(undefined, step === 3 && !complete ? { complete: true } : { step: Math.max(step + 1, page.external.setupStep || 1) });
    setBusy(false);
    if (saved) open(step + 1);
  }
  async function reloadOptions() {
    const fresh = await api(`/landing-pages/external/options?brand=${page.brandCode}`);
    options.reload();
    return fresh;
  }
  const status = editor.error ? "Not saved" : edits.state === "saving" ? "Saving…" : edits.dirty.length ? (blocking.length ? "Complete the form to save it" : "Saving soon…") : edits.state === "saved" ? "Draft saved" : "";
  return (
    <div className="xl-narrow">
      <PageHeader title={drafts.general.name || page.name} description={page.url} back={LIST} />
      <Steps current={step} reached={reached} onOpen={(n) => n !== step && go(n)} />
      <div className="xl-stack">
        <ErrorBox error={editor.error || options.error} />
        {shown && step !== 1 && <Problems list={blocking} />}
        {step === 1 && <GeneralForm value={drafts.general} onChange={(v) => edits.change("general", v)} problems={generalProblems(drafts.general)} disabled={!can.manage} organization={organization.name} brandName={brand.name} />}
        {step === 2 && (options.data ? <CommerceForm value={drafts.commerce} onChange={(v) => edits.change("commerce", v)} options={options.data} currency={currency} objective={drafts.general.objective} disabled={!can.manage} /> : <Loading />)}
        {step === 3 && (options.data ? <MetaForm value={drafts.tracking} onChange={(v) => edits.change("tracking", v)} options={options.data} reloadOptions={reloadOptions} editor={editor} disabled={!can.manage} /> : <Loading />)}
        {step === 4 && <IntegrationCenter editor={editor} />}
      </div>
      <div className="xl-nav">
        <button type="button" disabled={busy || step === 1} onClick={() => go(step - 1)}><ArrowLeft size={14} aria-hidden="true" /> Back</button>
        <div>
          <small className="muted" role="status">{status}</small>
          {step < 4 ? (
            <button type="button" className="primary" disabled={busy || !can.manage} onClick={forward}>{step === 3 && drafts.tracking.choice === "SKIPPED" ? "Skip and continue" : "Continue"} <ArrowRight size={14} aria-hidden="true" /></button>
          ) : (
            <button type="button" onClick={() => setSearch({ tab: "overview" })}>Go to the page overview</button>
          )}
        </div>
      </div>
    </div>
  );
}

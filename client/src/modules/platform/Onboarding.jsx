import { useState } from "react";
import { ArrowLeft, ArrowRight, Building2, Check, LogOut } from "lucide-react";
import { useApi } from "../../api";
import { ErrorBox, Field, Loading } from "../../components";
import { useAction, send } from "../organization/shared";

const STEPS = ["Organization", "Business model", "Modules", "Workspace"];

// Four-step onboarding: create the organization, choose a business model,
// review the recommended modules, enter the workspace. Templates only
// recommend; everything stays editable in Settings afterwards.
export function Onboarding({ user, onDone, logout, platformAdmin, onPlatform, onCancel }) {
  const templates = useApi("/organizations/templates");
  const [step, setStep] = useState(0);
  const [form, setForm] = useState({ name: "", brandName: "", currency: "DZD", businessModel: "", modules: [] });
  const { busy, error, run } = useAction();
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  if (templates.loading) return <Loading />;
  const data = templates.data || { businessTemplates: [], modules: [] };
  const optional = data.modules.filter((m) => !m.core);
  const template = data.businessTemplates.find((t) => t.key === form.businessModel);

  async function create() {
    const created = await run(() =>
      send("/organizations", "POST", {
        name: form.name,
        businessModel: form.businessModel,
        brandName: form.brandName || undefined,
        currency: form.currency,
        modules: form.modules,
      }),
    );
    if (created) {
      setStep(3);
      onDone(created);
    }
  }

  return (
    <div className="login onboarding">
      <form
        className="panel"
        onSubmit={(e) => {
          e.preventDefault();
          if (step === 0 && form.name.trim().length >= 2) setStep(1);
          else if (step === 1 && template) setStep(2);
          else if (step === 2) create();
        }}
        aria-busy={busy}
      >
        <div className="brand-symbol">
          <Building2 />
        </div>
        <ol className="onboarding-steps" aria-label="Onboarding progress">
          {STEPS.map((label, i) => (
            <li key={label} aria-current={i === step ? "step" : undefined} className={i < step ? "done" : i === step ? "active" : ""}>
              {i < step ? <Check size={13} /> : i + 1}. {label}
            </li>
          ))}
        </ol>
        <ErrorBox error={error || templates.error} />
        {step === 0 && (
          <>
            <h1>Create your organization</h1>
            <p>Welcome, {user.name}. Name the company you are setting up.</p>
            <Field label="Organization name">
              <input required minLength={2} maxLength={150} value={form.name} onChange={(e) => set({ name: e.target.value })} autoFocus />
            </Field>
            <Field label="First brand" hint="The commercial name customers see. You can add more brands later.">
              <input maxLength={120} placeholder={form.name || "Same as organization"} value={form.brandName} onChange={(e) => set({ brandName: e.target.value })} />
            </Field>
            <Field label="Currency">
              <input required pattern="[A-Za-z]{3}" maxLength={3} value={form.currency} onChange={(e) => set({ currency: e.target.value.toUpperCase() })} />
            </Field>
          </>
        )}
        {step === 1 && (
          <>
            <h1>How does your business work?</h1>
            <p>We recommend modules, roles and workflows. You can change everything later.</p>
            <div className="template-grid" role="radiogroup" aria-label="Business model">
              {data.businessTemplates.map((t) => (
                <label key={t.key} className={`template-card${form.businessModel === t.key ? " selected" : ""}`}>
                  <input type="radio" name="businessModel" value={t.key} checked={form.businessModel === t.key} onChange={() => set({ businessModel: t.key, modules: t.modules.filter((m) => optional.some((o) => o.key === m && o.entitled)) })} />
                  <strong>{t.label}</strong>
                  <span>{t.description}</span>
                </label>
              ))}
            </div>
          </>
        )}
        {step === 2 && (
          <>
            <h1>Review recommended modules</h1>
            <p>Core modules (orders, customers, catalog, finance, team) are always on.</p>
            <div className="module-list">
              {optional.map((m) => (
                <label key={m.key} className="check-row">
                  <input
                    type="checkbox"
                    disabled={!m.entitled}
                    checked={form.modules.includes(m.key)}
                    onChange={(e) => set({ modules: e.target.checked ? [...form.modules, m.key] : form.modules.filter((k) => k !== m.key) })}
                  />
                  <span>
                    <strong>{m.label}</strong>
                    <small>{m.entitled ? m.description : "Not included in your plan."}</small>
                  </span>
                </label>
              ))}
            </div>
          </>
        )}
        {step === 3 && (
          <>
            <h1>Your workspace is ready</h1>
            <p>Next: add products and services, invite your team and connect integrations from Settings.</p>
          </>
        )}
        <div className="onboarding-actions">
          {step > 0 && step < 3 && (
            <button type="button" onClick={() => setStep(step - 1)} disabled={busy}>
              <ArrowLeft size={15} /> Back
            </button>
          )}
          {step < 3 && (
            <button className="primary" disabled={busy || (step === 1 && !template)}>
              {step === 2 ? (busy ? "Creating…" : "Create organization") : "Continue"} <ArrowRight size={15} />
            </button>
          )}
        </div>
        <div className="onboarding-foot">
          {onCancel && (
            <button type="button" onClick={onCancel}>
              Back to workspace
            </button>
          )}
          {platformAdmin && !onCancel && (
            <button type="button" onClick={onPlatform}>
              Open platform administration
            </button>
          )}
          {!onCancel && (
            <button type="button" onClick={logout}>
              <LogOut size={14} /> Sign out
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

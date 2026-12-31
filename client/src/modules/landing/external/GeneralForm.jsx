import { Field, Panel } from "../../../components";
import { LANGUAGES } from "../../../../../shared/landingStudio.js";
import { EXTERNAL_OBJECTIVES } from "../../../../../shared/externalLanding.js";
import { RadioCards } from "./parts";

// Step 1. `brands` is given only while the page does not exist yet.
export function GeneralForm({ value, onChange, problems = {}, disabled, brands, organization, brandName }) {
  const set = (patch) => onChange({ ...value, ...patch });
  return (
    <Panel title="General information">
      <div className="xl-body">
        <div className="form-grid">
          <Field label="Organization"><input readOnly value={organization || ""} /></Field>
          {brands ? (
            <Field label="Brand" hint="It cannot change later.">
              <select value={value.brandCode} disabled={disabled} onChange={(e) => set({ brandCode: e.target.value })}>
                {brands.map((b) => <option key={b.code} value={b.code}>{b.name}</option>)}
              </select>
            </Field>
          ) : (
            <Field label="Brand"><input readOnly value={brandName || ""} /></Field>
          )}
          <Field label="Landing page name" hint="For your team. Example: Annual offer." error={problems.name}>
            <input maxLength={120} disabled={disabled} value={value.name} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field label="Website address" hint="The full address of this page, including its path. Each path can be connected separately." error={problems.url}>
            <input type="url" maxLength={2048} placeholder="https://www.example.com/offer" disabled={disabled} value={value.url} onChange={(e) => set({ url: e.target.value })} />
          </Field>
          <Field label="Language">
            <select value={value.language} disabled={disabled} onChange={(e) => set({ language: e.target.value })}>
              {Object.entries(LANGUAGES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>
          </Field>
          <Field label="Currency" hint="Inherited from the organization." error={problems.currency}>
            <input maxLength={3} placeholder="DZD" disabled={disabled} value={value.currency} onChange={(e) => set({ currency: e.target.value.toUpperCase() })} />
          </Field>
          <div className="span-2">
            <Field label="Description (optional)">
              <textarea rows={2} maxLength={500} disabled={disabled} value={value.description} onChange={(e) => set({ description: e.target.value })} />
            </Field>
          </div>
        </div>
        <RadioCards legend="What does this page do?" name="objective" value={value.objective} options={EXTERNAL_OBJECTIVES} disabled={disabled} onChange={(objective) => set({ objective })} />
      </div>
    </Panel>
  );
}

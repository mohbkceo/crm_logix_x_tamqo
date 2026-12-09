import React, { useEffect, useRef, useState } from 'react'
import { ui } from '../config/copy.json'
import { deliveries, designs, getShipping, makeQuote, maxQuantity, normalizePhone } from './order.mjs'
import { track } from './analytics.mjs'
import { attribution, consent, trackingAssignment } from './tracking.mjs'

const money = amount => `${new Intl.NumberFormat('fr-DZ').format(amount)} دج`
const methodName = { home: ui.home, desk: ui.desk }
const reset = {
  product: 'plaque', design: 'standard', quantity: 1, name: '', phone: '',
  wilaya: '', commune: '', method: 'home', shop: '', notes: '',
}
const messages = {
  name: ui.nameError, phone: ui.phoneError, wilaya: ui.wilayaError, commune: ui.communeError,
  delivery: ui.deliveryError, item: ui.itemError, generic: ui.genericError, price: ui.priceError,
  long: ui.longError, unavailable: ui.unavailable,
}

async function fetchConfig() {
  const response = await fetch('api/config', { cache: 'no-store' })
  if (!response.ok) throw Error('configuration unavailable')
  return response.json()
}

function ErrorMessage({ field, errors }) {
  return errors[field] && <span className="form-error" id={`${field}-error`}>{messages[errors[field]]}</span>
}

function fieldState(field, errors) {
  return {
    'aria-invalid': errors[field] ? true : undefined,
    'aria-describedby': errors[field] ? `${field}-error` : undefined,
  }
}

function Field({ field, draft, change, errors, type = 'text', optional = false }) {
  const label = ui[field === 'shop' ? 'store' : field]
  const shared = {
    id: field, name: field, value: draft[field], className: 'form-control',
    required: !optional, onChange: event => change(field, event.target.value),
    ...fieldState(field, errors),
  }
  return (
    <label className="block min-w-0 font-semibold" htmlFor={field}>
      {label} {optional && <span className="text-sm font-normal text-slate-600">({ui.optional})</span>}
      {field === 'notes'
        ? <textarea {...shared} rows={2} maxLength={500} className="form-control resize-y font-normal" />
        : <input {...shared} type={type} maxLength={type === 'tel' ? 24 : 100}
            dir={type === 'tel' ? 'ltr' : undefined}
            autoComplete={{ name: 'name', phone: 'tel', shop: 'organization' }[field]}
            className="form-control font-normal" />}
      <ErrorMessage field={field} errors={errors} />
    </label>
  )
}

function ProductOptions({ config, draft, change, errors }) {
  const active = config.catalog[draft.product]
  return (
    <div className="form-panel">
      <h3 className="mb-4 text-xl font-semibold">{ui.productTitle}</h3>
      <fieldset {...fieldState('product', errors)}>
        <legend className="mb-2">{ui.products}</legend>
        <div className="grid grid-cols-2 gap-2 sm:gap-3">
          {Object.entries(config.catalog).map(([key, product]) => (
            <label key={key} className="option min-w-0 flex-wrap content-center">
              <input type="radio" name="product" value={key} required checked={draft.product === key}
                onChange={() => change('product', key)} />
              <img className="h-16 w-14 shrink-0 rounded-md object-contain" width="56" height="64"
                src={`landing/thumbs/${key}.webp`} alt={ui[`${key}Alt`]} loading="lazy" />
              <span className="min-w-0 basis-full text-right sm:basis-auto">
                <bdi className="block font-semibold">{product.name}</bdi>
                <bdi className="block text-sm text-slate-600">{product.size}</bdi>
              </span>
            </label>
          ))}
        </div>
        <ErrorMessage field="product" errors={errors} />
      </fieldset>
      <fieldset className="mt-5">
        <legend className="mb-2">{ui.design}</legend>
        <div className="grid grid-cols-2 gap-2 sm:gap-3">
          {designs.map(key => (
            <label key={key} className="option min-w-0">
              <input type="radio" name="design" value={key} required checked={draft.design === key}
                onChange={() => change('design', key)} />
              <span className="min-w-0 break-words">
                <bdi className="block text-sm font-semibold">{ui[key]}</bdi>
                <bdi className="block text-sm text-slate-700">{money(active.price[key])}</bdi>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
        <span id="quantity-label" className="font-semibold">{ui.quantity}</span>
        <div role="group" aria-labelledby="quantity-label" className="inline-flex items-center gap-3" dir="ltr">
          <button type="button" className="step-button" aria-label={ui.less} disabled={draft.quantity <= 1}
            onClick={() => change('quantity', draft.quantity - 1)}>−</button>
          <output className="min-w-6 text-center font-semibold tabular-nums" aria-label={ui.quantity}>{draft.quantity}</output>
          <button type="button" className="step-button" aria-label={ui.more} disabled={draft.quantity >= maxQuantity}
            onClick={() => change('quantity', draft.quantity + 1)}>+</button>
        </div>
      </div>
    </div>
  )
}

function CustomerDetails({ config, draft, change, errors }) {
  const communes = config.regions.find(([id]) => id === draft.wilaya)?.[2] ?? []
  return (
    <div className="form-panel">
      <h3 className="mb-4 text-xl font-semibold">{ui.details}</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field field="name" {...{ draft, change, errors }} />
        <Field field="phone" type="tel" {...{ draft, change, errors }} />
        <label className="block min-w-0 font-semibold" htmlFor="wilaya">
          {ui.wilaya}
          <select required className="form-control font-normal" id="wilaya" name="wilaya" value={draft.wilaya}
            autoComplete="address-level1" {...fieldState('wilaya', errors)}
            onChange={event => change('wilaya', event.target.value)}>
            <option value="">{ui.wilayaPick}</option>
            {config.regions.map(([id, name]) => <option key={id} value={id}>{name} ({id})</option>)}
          </select>
          <ErrorMessage field="wilaya" errors={errors} />
        </label>
        <label className="block min-w-0 font-semibold" htmlFor="commune">
          {ui.commune}
          <select required disabled={!draft.wilaya} className="form-control font-normal" id="commune" name="commune"
            value={draft.commune} autoComplete="address-level2" {...fieldState('commune', errors)}
            onChange={event => change('commune', event.target.value)}>
            <option value="">{ui.communePick}</option>
            {communes.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
          <ErrorMessage field="commune" errors={errors} />
        </label>
        <fieldset className="min-w-0 sm:col-span-2" {...fieldState('method', errors)}>
          <legend className="mb-2">{ui.delivery}</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {deliveries.map(key => (
              <label className="option" key={key}>
                <input type="radio" name="method" value={key} required checked={draft.method === key}
                  disabled={Boolean(draft.wilaya) && getShipping(config.delivery, draft.wilaya, key) === undefined}
                  onChange={() => change('method', key)} /> <span>{methodName[key]}</span>
              </label>
            ))}
          </div>
          <ErrorMessage field="method" errors={errors} />
        </fieldset>
        <Field field="shop" optional {...{ draft, change, errors }} />
        <Field field="notes" optional {...{ draft, change, errors }} />
      </div>
    </div>
  )
}

function Summary({ config, draft, quote, busy, error, errorRef }) {
  const product = config.catalog[draft.product]
  return (
    <aside className="form-panel self-start lg:sticky lg:top-6" aria-labelledby="summary-heading">
      <h3 id="summary-heading" className="mb-4 text-xl font-semibold">{ui.summary}</h3>
      <dl aria-live="polite" aria-atomic="true" className="space-y-3 text-sm">
        <div className="flex justify-between gap-3"><dt>{ui.item}</dt>
          <dd className="text-end"><bdi className="block font-semibold">{product.name}</bdi><bdi>{ui[draft.design]}</bdi></dd></div>
        <div className="flex justify-between gap-3"><dt>{ui.quantity}</dt><dd>{draft.quantity}</dd></div>
        <div className="flex justify-between gap-3"><dt>{ui.price}</dt><dd><bdi>{money(quote.items)}</bdi></dd></div>
        <div className="flex justify-between gap-3"><dt>{ui.shipping}</dt>
          <dd className="text-end">{quote.shipping === null
            ? (draft.wilaya ? ui.pendingRate : '—') : <bdi>{money(quote.shipping)}</bdi>}</dd></div>
        <div className="flex items-baseline justify-between gap-3 border-t border-[#e4d6ce] pt-3 font-semibold">
          <dt>{ui.total}</dt>
          <dd className="text-end"><bdi className="text-xl text-[#293cad]">{money(quote.total ?? quote.items)}</bdi>
            {quote.total === null && <span className="block text-xs text-slate-700">{ui.plusShipping}</span>}</dd>
        </div>
      </dl>
      {!draft.wilaya && <p className="mt-3 text-sm text-slate-600">{ui.chooseArea}</p>}
      <p ref={errorRef} tabIndex="-1" role="alert" className={error ? 'form-error mt-4' : 'sr-only'}>{messages[error]}</p>
      <button className="cta mt-5 w-full" type="submit" disabled={busy}>
        {busy ? ui.submitting : ui.submit}
      </button>
    </aside>
  )
}

export function Checkout({ initialConfig }) {
  const [config, setConfig] = useState(initialConfig)
  const [configFailed, setConfigFailed] = useState(false)
  const [draft, setDraft] = useState(reset)
  const [errors, setErrors] = useState({})
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [reference, setReference] = useState('')
  const inFlight = useRef(false)
  const request = useRef(null)
  const form = useRef(null)
  const errorRef = useRef(null)
  const confirmation = useRef(null)

  async function loadConfig() {
    setConfigFailed(false)
    try {
      setConfig(await fetchConfig())
    } catch {
      setConfigFailed(true)
    }
  }

  useEffect(() => { if (!initialConfig) loadConfig() }, [initialConfig])
  useEffect(() => {
    const first = Object.keys(errors).find(field => errors[field])
    if (first) form.current?.querySelector(`[name="${first}"]`)?.focus()
  }, [errors])
  useEffect(() => {
    if (reference) confirmation.current?.focus()
  }, [reference])
  useEffect(() => {
    if (error) errorRef.current?.focus()
  }, [error])

  function change(field, value) {
    if (field === 'product' || field === 'design') {
      track('logix_product_selection', { product: draft.product, design: draft.design, [field]: value })
    }
    setDraft(previous => {
      if (field !== 'wilaya') return { ...previous, [field]: value }
      const available = deliveries.filter(method => getShipping(config.delivery, value, method) !== undefined)
      const method = !value || available.includes(previous.method) ? previous.method : available[0] ?? ''
      return { ...previous, wilaya: value, commune: '', method }
    })
    setErrors(previous => {
      const next = { ...previous }
      delete next[field]
      if (field === 'wilaya') delete next.commune
      return next
    })
    setError('')
  }

  async function submit(event) {
    event.preventDefault()
    if (inFlight.current || reference) return
    const nextErrors = {}
    if (draft.name.trim().length < 2) nextErrors.name = 'name'
    if (!normalizePhone(draft.phone)) nextErrors.phone = 'phone'
    if (!draft.wilaya) nextErrors.wilaya = 'wilaya'
    if (!draft.commune) nextErrors.commune = 'commune'
    if (!draft.method) nextErrors.method = 'delivery'
    if (Object.keys(nextErrors).length) {
      setErrors(nextErrors)
      return
    }

    // The order itself decides the idempotency key; consent, attribution and
    // the ERP tracking assignment travel with it but never change the order.
    const order = JSON.stringify({ ...draft, expected: makeQuote(config, draft) })
    if (request.current?.order !== order) request.current = { order, key: globalThis.crypto.randomUUID() }
    const body = JSON.stringify({
      ...JSON.parse(order),
      consent: consent() === 'granted',
      attribution: attribution(),
      assignment: trackingAssignment(),
    })
    track('logix_checkout_initiation', { product: draft.product, design: draft.design }, request.current.key)
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      const response = await fetch('api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': request.current.key },
        body,
        signal: AbortSignal.timeout(15000),
      })
      const result = await response.json()
      if (response.ok && result.reference) {
        track('logix_order_submitted', { product: draft.product, design: draft.design, value: result.total }, result.reference)
        setReference(result.reference)
      } else if (result.code === 'price') {
        setConfig(await fetchConfig())
        setError('price')
      } else if (result.errors) {
        setErrors(result.errors)
      } else {
        setError('generic')
      }
    } catch {
      setError('generic')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  if (!config) return (
    <div role="status" className="form-panel">
      {configFailed ? ui.technical : ui.loading}
      {configFailed && <button type="button" className="cta ms-4" onClick={loadConfig}>{ui.retry}</button>}
    </div>
  )
  if (config.available === false) return (
    <div role="status" className="form-panel">{ui.technical}</div>
  )
  if (reference) return (
    <section ref={confirmation} tabIndex="-1" className="form-panel max-w-xl" aria-labelledby="saved-title">
      <h3 id="saved-title" className="text-2xl font-semibold text-[#293cad]">{ui.saved}</h3>
      <p className="mt-2">{ui.savedBody}</p>
      <p className="mt-4 font-semibold">{ui.reference} <bdi className="ms-2">{reference}</bdi></p>
      <button type="button" className="cta mt-5" onClick={() => {
        setReference('')
        setDraft(reset)
        setErrors({})
        request.current = null
        document.querySelector('#order').focus()
      }}>{ui.again}</button>
    </section>
  )

  return (
    <form ref={form} noValidate onSubmit={submit} aria-busy={busy}
      onFocus={() => track('logix_form_interaction', {}, 'form-interaction')}
      className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)]">
      <fieldset disabled={busy} className="min-w-0 space-y-4">
        <ProductOptions {...{ config, draft, change, errors }} />
        <CustomerDetails {...{ config, draft, change, errors }} />
      </fieldset>
      <Summary {...{ config, draft, quote: makeQuote(config, draft), busy, error, errorRef }} />
    </form>
  )
}

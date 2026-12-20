// Studio landing pages: checkout, consent and Meta browser events.
// Same behaviour as /lp/nfc-plaques/: nothing loads from Meta before
// consent, the browser never sends Purchase, the ERP recomputes every price
// and a stale price reloads the offer. No framework, for fast mobile loads.
const config = JSON.parse(document.querySelector('#checkout-config')?.textContent || '{}')
const ui = config.ui || {}
const order = document.querySelector('#order')
const hero = document.querySelector('[data-order-link="hero"]')
const sticky = document.querySelector('#sticky-order')
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')

// ---------------------------------------------------------------- tracking
const CONSENT_KEY = 'logix-ad-consent'
const ATTRIBUTION_KEY = 'logix-attribution'
const tracking = {
  pixelId: /^\d{1,32}$/.test(config.tracking?.pixelId || '') ? config.tracking.pixelId : null,
  events: Array.isArray(config.tracking?.events) ? config.tracking.events : [],
  assignment: typeof config.tracking?.assignment === 'string' ? config.tracking.assignment : null,
}
const fired = new Set()
const pending = []
let pixelLoaded = false
const visit = globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`

function consent() {
  try { return localStorage.getItem(CONSENT_KEY) } catch { return null }
}
function setConsent(value) {
  try { localStorage.setItem(CONSENT_KEY, value) } catch { /* private mode */ }
  if (value === 'granted') startPixel()
}
const granted = () => consent() === 'granted'

;(function captureAttribution() {
  const params = new URLSearchParams(location.search)
  const keys = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'fbclid', 'campaign_id', 'adset_id', 'ad_id', 'placement', 'lp_variant']
  const found = Object.fromEntries(keys.map(k => [k, params.get(k)]).filter(([, v]) => v))
  if (!Object.keys(found).length) return
  try { sessionStorage.setItem(ATTRIBUTION_KEY, JSON.stringify({ ...found, at: Date.now() })) } catch { /* ignore */ }
})()
const cookie = name => document.cookie.split('; ').find(c => c.startsWith(name + '='))?.slice(name.length + 1)
function attribution() {
  if (!granted()) return {}
  let stored = {}
  try { stored = JSON.parse(sessionStorage.getItem(ATTRIBUTION_KEY) || '{}') } catch { /* ignore */ }
  const fbc = cookie('_fbc') || (stored.fbclid ? `fb.1.${stored.at || Date.now()}.${stored.fbclid}` : undefined)
  const rest = { ...stored }
  delete rest.at
  return { ...rest, fbp: cookie('_fbp'), fbc, eventSourceUrl: location.origin + location.pathname }
}
function startPixel() {
  if (pixelLoaded || !tracking.pixelId || !granted() || config.preview) return
  pixelLoaded = true
  /* Meta Pixel base code (https://developers.facebook.com/docs/meta-pixel/get-started) */
  const n = window.fbq = function () { n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments) }
  if (!window._fbq) window._fbq = n
  n.push = n
  n.loaded = true
  n.version = '2.0'
  n.queue = []
  const script = document.createElement('script')
  script.async = true
  script.src = 'https://connect.facebook.net/en_US/fbevents.js'
  document.head.appendChild(script)
  window.fbq('set', 'autoConfig', false, tracking.pixelId)
  window.fbq('init', tracking.pixelId)
  for (const [name, data, id] of pending.splice(0)) send(name, data, id)
}
function send(name, data, eventID) {
  window.fbq(name === 'OrderSubmitted' ? 'trackSingleCustom' : 'trackSingle', tracking.pixelId, name, data, eventID ? { eventID } : undefined)
}
function metaEvent(name, data = {}, key = name) {
  if (name === 'Purchase' || !tracking.pixelId || !tracking.events.includes(name) || fired.has(key) || !granted()) return
  fired.add(key)
  const eventID = `logix-lp:${visit}:${key}`
  if (pixelLoaded) send(name, data, eventID)
  else pending.push([name, data, eventID])
}
function beacon(type) {
  if (config.preview) return
  try { navigator.sendBeacon?.('api/event', new Blob([JSON.stringify({ type })], { type: 'application/json' })) } catch { /* best effort */ }
}
if (granted()) startPixel()

function consentBar() {
  if (!tracking.pixelId || consent() || config.preview) return
  const bar = el('div', { className: 'consent-bar', role: 'region', 'aria-label': ui.consentLabel })
  const actions = el('div')
  for (const [value, label, primary] of [['granted', ui.consentAccept, true], ['denied', ui.consentDecline, false]]) {
    const button = el('button', { type: 'button', className: primary ? 'cta' : 'consent-secondary' }, label)
    button.addEventListener('click', () => {
      setConsent(value)
      bar.remove()
      if (value === 'granted') {
        metaEvent('PageView', {}, 'PageView:landing')
        if (order.getBoundingClientRect().top < innerHeight) metaEvent('ViewContent', { content_type: 'product' }, 'ViewContent:order')
      }
    })
    actions.append(button)
  }
  bar.append(el('p', {}, ui.consentText), actions)
  document.body.append(bar)
}

// ------------------------------------------------------------- navigation
for (const link of document.querySelectorAll('[data-order-link]')) {
  link.addEventListener('click', event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    if (location.hash !== '#order') history.pushState(null, '', '#order')
    order.focus({ preventScroll: true })
    order.scrollIntoView({ behavior: reducedMotion.matches ? 'instant' : 'smooth' })
  })
}
function updateSticky() {
  if (!hero || !sticky) return
  sticky.hidden = hero.getBoundingClientRect().bottom >= 0 || order.getBoundingClientRect().top < innerHeight + 100
}
const observer = new IntersectionObserver(updateSticky, { rootMargin: '0px 0px 100px' })
observer.observe(order)
if (hero) observer.observe(hero)
updateSticky()
const viewed = new IntersectionObserver(entries => {
  if (entries.some(entry => entry.isIntersecting)) {
    metaEvent('ViewContent', { content_type: 'product' }, 'ViewContent:order')
    viewed.disconnect()
  }
}, { threshold: 0.25 })
viewed.observe(order)
metaEvent('PageView', {}, 'PageView:landing')
consentBar()

// ---------------------------------------------------------------- helpers
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue
    if (k === 'className') node.className = v
    else if (k in node && !k.includes('-')) node[k] = v
    else node.setAttribute(k, v === true ? '' : v)
  }
  for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) node.append(child)
  return node
}
const money = (amount, currency = 'DZD') =>
  currency === 'DZD' ? `${new Intl.NumberFormat('fr-DZ').format(amount)} ${ui.currency || 'DA'}` : `${new Intl.NumberFormat().format(amount)} ${currency}`
function normalizePhone(input) {
  if (typeof input !== 'string') return null
  const digits = input.replace(/[٠-٩۰-۹]/g, d => String(d.charCodeAt(0) & 15)).replace(/[\s().-]/g, '')
  if ((config.phoneCountry || 'DZ') !== 'DZ') return /^\+?\d{6,15}$/.test(digits) ? digits : null
  const phone = digits.replace(/^(?:\+213|00213|213)/, '0')
  return /^(?:0[567][0-9]{8}|0[1234][0-9]{7})$/.test(phone) ? phone : null
}
const messages = {
  name: ui.nameError, phone: ui.phoneError, wilaya: ui.wilayaError, commune: ui.communeError, delivery: ui.deliveryError,
  item: ui.itemError, generic: ui.genericError, price: ui.priceError, long: ui.longError, unavailable: ui.unavailable,
}

// --------------------------------------------------------------- checkout
const root = document.querySelector('#checkout')
const lead = config.objective === 'LEAD'
let settings = config
let draft = { offer: config.offers?.[0]?.key || '', quantity: 1, name: '', phone: '', wilaya: '', commune: '', method: 'home', message: '' }
let request = null
let busy = false

const offerOf = () => settings.offers.find(o => o.key === draft.offer)
function shippingFor(wilaya, method) {
  if (settings.shipping !== 'FULL') return 0
  if (!wilaya) return undefined
  const blocked = settings.delivery?.unavailable?.[wilaya]
  if (blocked && blocked.includes(method)) return undefined
  return settings.delivery?.rates?.[wilaya]?.[method] ?? null
}
function quote() {
  const offer = offerOf()
  if (!offer) return null
  const items = offer.price * draft.quantity
  const shipping = shippingFor(draft.wilaya, draft.method)
  return { unit: offer.price, items, shipping: shipping ?? null, total: shipping === null || shipping === undefined ? null : items + shipping, currency: offer.currency }
}

function field(name, label, input) {
  const wrapper = el('label', { className: 'field', htmlFor: name }, el('span', {}, label), input, el('span', { className: 'form-error', id: `${name}-error`, hidden: true }))
  return wrapper
}
function setError(name, code) {
  const span = root.querySelector(`#${name}-error`)
  const control = root.querySelector(`[name="${name}"]`)
  if (span) {
    span.hidden = !code
    span.textContent = code ? messages[code] || ui.genericError : ''
  }
  if (control) {
    control.toggleAttribute('aria-invalid', Boolean(code))
    if (code) control.setAttribute('aria-describedby', `${name}-error`)
    else control.removeAttribute('aria-describedby')
  }
}

function renderForm() {
  root.replaceChildren()
  if (!settings.offers?.length || settings.available === false) {
    root.append(el('div', { className: 'form-panel', role: 'status' }, ui.technical))
    return
  }
  const form = el('form', { className: 'checkout-form', noValidate: true })
  const left = el('fieldset', { className: 'stack' })

  const offers = el('div', { className: 'form-panel' }, el('h3', {}, ui.productTitle))
  const list = el('div', { className: 'options', role: 'radiogroup', 'aria-label': ui.productTitle })
  for (const offer of settings.offers) {
    const input = el('input', { type: 'radio', name: 'offer', value: offer.key, checked: draft.offer === offer.key })
    input.addEventListener('change', () => change('offer', offer.key))
    list.append(el('label', { className: 'option' }, input,
      el('span', { className: 'option-text' }, el('bdi', { className: 'option-title' }, offer.label),
        offer.description ? el('bdi', { className: 'option-sub' }, offer.description) : null),
      el('bdi', { className: 'option-price' }, money(offer.price, offer.currency))))
  }
  offers.append(list, el('span', { className: 'form-error', id: 'offer-error', hidden: true }))
  if (!lead) {
    const less = el('button', { type: 'button', className: 'step-button', 'aria-label': ui.less }, '−')
    const more = el('button', { type: 'button', className: 'step-button', 'aria-label': ui.more }, '+')
    const output = el('output', { className: 'quantity', id: 'quantity-value' }, String(draft.quantity))
    less.addEventListener('click', () => change('quantity', Math.max(1, draft.quantity - 1)))
    more.addEventListener('click', () => change('quantity', Math.min(100, draft.quantity + 1)))
    offers.append(el('div', { className: 'quantity-row' }, el('span', { id: 'quantity-label' }, ui.quantity),
      el('div', { role: 'group', 'aria-labelledby': 'quantity-label', className: 'stepper', dir: 'ltr' }, less, output, more)))
  }
  left.append(offers)

  const details = el('div', { className: 'form-panel' }, el('h3', {}, ui.details))
  const grid = el('div', { className: 'grid-2' })
  const text = (name, type, label, extra = {}) => {
    const input = el('input', { id: name, name, type, value: draft[name], required: true, className: 'form-control', maxLength: type === 'tel' ? 24 : 100, dir: type === 'tel' ? 'ltr' : undefined, ...extra })
    input.addEventListener('input', () => change(name, input.value, true))
    return field(name, label, input)
  }
  grid.append(text('name', 'text', ui.name, { autocomplete: 'name' }), text('phone', 'tel', ui.phone, { autocomplete: 'tel' }))
  if (settings.shipping !== 'NONE') {
    const wilaya = el('select', { id: 'wilaya', name: 'wilaya', required: true, className: 'form-control', autocomplete: 'address-level1' },
      el('option', { value: '' }, ui.wilayaPick), ...settings.regions.map(([id, name]) => el('option', { value: id, selected: draft.wilaya === id }, `${name} (${id})`)))
    wilaya.addEventListener('change', () => change('wilaya', wilaya.value))
    const communes = settings.regions.find(([id]) => id === draft.wilaya)?.[2] || []
    const commune = el('select', { id: 'commune', name: 'commune', required: true, disabled: !draft.wilaya, className: 'form-control', autocomplete: 'address-level2' },
      el('option', { value: '' }, ui.communePick), ...communes.map(([id, name]) => el('option', { value: id, selected: draft.commune === id }, name)))
    commune.addEventListener('change', () => change('commune', commune.value, true))
    grid.append(field('wilaya', ui.wilaya, wilaya), field('commune', ui.commune, commune))
  }
  if (settings.shipping === 'FULL') {
    const methods = el('fieldset', { className: 'span-2' }, el('legend', {}, ui.delivery))
    const options = el('div', { className: 'grid-2' })
    for (const key of ['home', 'desk']) {
      const input = el('input', { type: 'radio', name: 'method', value: key, checked: draft.method === key, disabled: Boolean(draft.wilaya) && shippingFor(draft.wilaya, key) === undefined })
      input.addEventListener('change', () => change('method', key))
      options.append(el('label', { className: 'option' }, input, el('span', {}, ui[key])))
    }
    methods.append(options, el('span', { className: 'form-error', id: 'method-error', hidden: true }))
    grid.append(methods)
  }
  if (lead) {
    const message = el('textarea', { id: 'message', name: 'message', rows: 3, maxLength: 500, className: 'form-control' })
    message.value = draft.message
    message.addEventListener('input', () => change('message', message.value, true))
    grid.append(el('div', { className: 'span-2' }, field('message', ui.message, message)))
  }
  details.append(grid)
  left.append(details)

  const summary = el('aside', { className: 'form-panel summary', 'aria-labelledby': 'summary-heading' },
    el('h3', { id: 'summary-heading' }, ui.summary), el('dl', { id: 'summary', 'aria-live': 'polite', 'aria-atomic': 'true' }),
    el('p', { id: 'checkout-error', className: 'sr-only', role: 'alert', tabIndex: -1 }),
    el('button', { className: 'cta submit', type: 'submit', disabled: config.preview }, lead ? ui.leadSubmit : ui.submit),
    config.preview ? el('p', { className: 'hint' }, ui.previewNotice) : null)
  form.append(left, summary)
  form.addEventListener('submit', submit)
  form.addEventListener('focusin', () => { if (!fired.has('form')) fired.add('form') }, { once: true })
  root.append(form)
  renderSummary()
}

function renderSummary() {
  const dl = root.querySelector('#summary')
  if (!dl) return
  const q = quote()
  const offer = offerOf()
  if (!q || !offer) return dl.replaceChildren()
  const row = (term, value, strong) => el('div', { className: strong ? 'row total' : 'row' }, el('dt', {}, term), el('dd', {}, value))
  const shipping = settings.shipping !== 'FULL' ? null
    : q.shipping === null ? (draft.wilaya ? ui.pendingRate : '—') : el('bdi', {}, money(q.shipping, q.currency))
  dl.replaceChildren(
    row(ui.item, el('bdi', {}, offer.label)),
    lead ? null : row(ui.quantity, String(draft.quantity)),
    row(ui.price, el('bdi', {}, money(q.items, q.currency))),
    shipping === null ? null : row(ui.shipping, shipping),
    row(ui.total, el('span', {}, el('bdi', { className: 'amount' }, money(q.total ?? q.items, q.currency)),
      settings.shipping === 'FULL' && q.total === null ? el('small', {}, ui.plusShipping) : null), true),
  )
  const quantity = root.querySelector('#quantity-value')
  if (quantity) quantity.textContent = String(draft.quantity)
}

// Once per visit: the first contact detail entered, or a valid submission.
const checkoutStarted = () => metaEvent('InitiateCheckout', { content_ids: [draft.offer], content_type: 'product' }, 'InitiateCheckout:start')

function change(name, value, silent) {
  if (name === 'name' || name === 'phone') checkoutStarted()
  const previous = draft
  draft = { ...draft, [name]: value }
  if (name === 'wilaya') {
    const available = ['home', 'desk'].filter(m => shippingFor(value, m) !== undefined)
    draft.commune = ''
    draft.method = !value || available.includes(previous.method) ? previous.method : available[0] || ''
  }
  setError(name === 'offer' ? 'offer' : name, '')
  if (silent) return renderSummary()
  if (['wilaya'].includes(name)) return renderForm()
  if (name === 'offer' || name === 'method') {
    for (const input of root.querySelectorAll(`[name="${name}"]`)) input.checked = input.value === value
  }
  renderSummary()
}

function showError(code) {
  const p = root.querySelector('#checkout-error')
  if (!p) return
  p.textContent = code ? messages[code] || ui.genericError : ''
  p.className = code ? 'form-error' : 'sr-only'
  if (code) p.focus()
}

async function loadConfig() {
  const response = await fetch('api/config', { cache: 'no-store' })
  if (!response.ok) throw Error('configuration unavailable')
  settings = await response.json()
}

async function submit(event) {
  event.preventDefault()
  if (busy || config.preview) return
  const errors = {}
  if (draft.name.trim().length < 2) errors.name = 'name'
  if (!normalizePhone(draft.phone)) errors.phone = 'phone'
  if (settings.shipping !== 'NONE') {
    if (!draft.wilaya) errors.wilaya = 'wilaya'
    if (!draft.commune) errors.commune = 'commune'
  }
  if (settings.shipping === 'FULL' && !draft.method) errors.method = 'delivery'
  if (!offerOf()) errors.offer = 'item'
  for (const name of ['name', 'phone', 'wilaya', 'commune', 'method', 'offer']) setError(name, errors[name])
  const first = Object.keys(errors)[0]
  if (first) return root.querySelector(`[name="${first}"]`)?.focus()

  const q = quote()
  const orderBody = JSON.stringify({ offer: draft.offer, quantity: lead ? 1 : draft.quantity, name: draft.name, phone: draft.phone, wilaya: draft.wilaya, commune: draft.commune, method: draft.method, message: draft.message, expected: { items: q.items } })
  if (request?.order !== orderBody) {
    request = { order: orderBody, key: globalThis.crypto.randomUUID() }
    beacon('checkout_start')
  }
  checkoutStarted()
  busy = true
  const button = root.querySelector('.submit')
  button.disabled = true
  button.textContent = ui.submitting
  showError('')
  try {
    const response = await fetch('api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': request.key },
      body: JSON.stringify({ ...JSON.parse(orderBody), consent: consent() === 'granted', attribution: attribution(), assignment: tracking.assignment }),
      signal: AbortSignal.timeout(15000),
    })
    const result = await response.json().catch(() => ({}))
    if (response.ok && result.reference) {
      for (const name of ['Lead', 'OrderSubmitted']) metaEvent(name, { content_ids: [draft.offer], content_type: 'product', currency: 'DZD', ...(Number.isFinite(result.total) ? { value: result.total } : {}) }, `${name}:${result.reference}`)
      return confirmation(result.reference)
    }
    if (result.code === 'price') {
      await loadConfig()
      renderForm()
      return showError('price')
    }
    if (result.errors) {
      for (const [name, code] of Object.entries(result.errors)) setError(name, code)
      return root.querySelector(`[name="${Object.keys(result.errors)[0]}"]`)?.focus()
    }
    showError('generic')
  } catch {
    showError('generic')
  } finally {
    busy = false
    const again = root.querySelector('.submit')
    if (again) {
      again.disabled = false
      again.textContent = lead ? ui.leadSubmit : ui.submit
    }
  }
}

function confirmation(reference) {
  const section = el('section', { className: 'form-panel done', tabIndex: -1, 'aria-labelledby': 'saved-title' },
    el('h3', { id: 'saved-title' }, lead ? ui.leadSaved : ui.saved),
    el('p', {}, ui.savedBody),
    el('p', { className: 'reference' }, ui.reference, ' ', el('bdi', {}, reference)))
  const again = el('button', { type: 'button', className: 'cta' }, ui.again)
  again.addEventListener('click', () => {
    draft = { ...draft, name: '', phone: '', message: '', quantity: 1 }
    request = null
    renderForm()
    order.focus()
  })
  section.append(again)
  root.replaceChildren(section)
  section.focus()
}

renderForm()

import { metaEvent } from './tracking.mjs'

const seen = new Set()

// Page analytics events and the Meta browser events they correspond to.
// Meta events are sent only if enabled in the ERP and after consent.
const META = {
  logix_landing_view: () => ['PageView'],
  logix_order_view: () => ['ViewContent', { content_type: 'product' }],
  // Starting to enter contact details and a valid submission are one checkout.
  logix_checkout_started: p => ['InitiateCheckout', { content_ids: [`${p.product}:${p.design}`], content_type: 'product' }, 'InitiateCheckout:start'],
  logix_checkout_initiation: p => ['InitiateCheckout', { content_ids: [`${p.product}:${p.design}`], content_type: 'product' }, 'InitiateCheckout:start'],
  logix_order_submitted: p => [['Lead', 'OrderSubmitted'], { content_ids: [`${p.product}:${p.design}`], content_type: 'product', currency: 'DZD', ...(Number.isFinite(p.value) ? { value: p.value } : {}) }],
}

// Use an existing tag-manager installation if the deployment supplies one.
export function track(event, properties = {}, once) {
  // metaEvent keeps its own once-only record, set only when consent allows
  // sending, so an event retried after consent is not lost.
  const meta = META[event]?.(properties)
  if (meta) for (const name of [meta[0]].flat()) metaEvent(name, meta[1], meta[2] || (once ? `${name}:${once}` : name))
  if (once && seen.has(event + ':' + once)) return
  if (once) seen.add(event + ':' + once)
  // Anonymous checkout-start counter for the ERP (no identifiers, no cookies).
  if (event === 'logix_checkout_initiation') {
    try {
      navigator.sendBeacon?.('api/event', new Blob([JSON.stringify({ type: 'checkout_start' })], { type: 'application/json' }))
    } catch { /* counting is best effort */ }
  }
  if (Array.isArray(globalThis.dataLayer)) globalThis.dataLayer.push({ event, ...properties })
}

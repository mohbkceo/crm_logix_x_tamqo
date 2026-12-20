// Meta tracking for this page, configured by the LogiX ERP at render time:
// one assigned Pixel (or none), the browser events the administrator enabled,
// and a signed assignment that pins this visit's dataset for the checkout.
// Nothing loads before the visitor accepts advertising cookies, and the
// browser never sends Purchase: that is sent by the ERP after a genuine
// telephone confirmation.
const CONSENT_KEY = 'logix-ad-consent'
const ATTRIBUTION_KEY = 'logix-attribution'
const fired = new Set()
let config = { pixelId: null, events: [], assignment: null }
let loaded = false

export function configureTracking(tracking) {
  config = {
    pixelId: /^\d{1,32}$/.test(tracking?.pixelId || '') ? tracking.pixelId : null,
    events: Array.isArray(tracking?.events) ? tracking.events : [],
    assignment: typeof tracking?.assignment === 'string' ? tracking.assignment : null,
  }
  captureAttribution()
}

export const trackingAssignment = () => config.assignment
export const trackingAvailable = () => Boolean(config.pixelId)

export function consent() {
  try {
    return localStorage.getItem(CONSENT_KEY)
  } catch {
    return null
  }
}
export function setConsent(value) {
  try {
    localStorage.setItem(CONSENT_KEY, value)
  } catch { /* private mode: decision lasts for this visit */ }
  if (value === 'granted') startPixel()
}
const granted = () => consent() === 'granted'

// UTM and click identifiers from the landing URL, kept for this tab only.
function captureAttribution() {
  const params = new URLSearchParams(location.search)
  const keys = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'fbclid', 'campaign_id', 'adset_id', 'ad_id', 'placement', 'lp_variant']
  const found = Object.fromEntries(keys.map(k => [k, params.get(k)]).filter(([, v]) => v))
  if (!Object.keys(found).length) return
  try {
    sessionStorage.setItem(ATTRIBUTION_KEY, JSON.stringify({ ...found, at: Date.now() }))
  } catch { /* ignore */ }
}

const cookie = name => document.cookie.split('; ').find(c => c.startsWith(name + '='))?.slice(name.length + 1)

// Attribution sent with the order. Only with consent; the ERP drops it otherwise.
export function attribution() {
  if (!granted()) return {}
  let stored = {}
  try {
    stored = JSON.parse(sessionStorage.getItem(ATTRIBUTION_KEY) || '{}')
  } catch { /* ignore */ }
  const fbclid = stored.fbclid
  const fbc = cookie('_fbc') || (fbclid ? `fb.1.${stored.at || Date.now()}.${fbclid}` : undefined)
  const rest = { ...stored }
  delete rest.at
  return { ...rest, fbp: cookie('_fbp'), fbc, eventSourceUrl: location.origin + location.pathname }
}

function startPixel() {
  if (loaded || !config.pixelId || !granted()) return
  loaded = true
  /* Meta Pixel base code (https://developers.facebook.com/docs/meta-pixel/get-started) */
  const n = window.fbq = function () {
    n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments)
  }
  if (!window._fbq) window._fbq = n
  n.push = n
  n.loaded = true
  n.version = '2.0'
  n.queue = []
  const script = document.createElement('script')
  script.async = true
  script.src = 'https://connect.facebook.net/en_US/fbevents.js'
  document.head.appendChild(script)
  // Only the events chosen in the ERP: no automatic button/form detection.
  window.fbq('set', 'autoConfig', false, config.pixelId)
  window.fbq('init', config.pixelId)
  for (const [name, data, id] of pending.splice(0)) send(name, data, id)
}

const pending = []
function send(name, data, eventID) {
  window.fbq(name === 'OrderSubmitted' ? 'trackSingleCustom' : 'trackSingle', config.pixelId, name, data, eventID ? { eventID } : undefined)
}

// One id per page load, so event IDs never collide between visitors.
const visit = globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`

// Fires one enabled browser event once per page load (or per key).
export function metaEvent(name, data = {}, key = name) {
  if (name === 'Purchase' || !config.pixelId || !config.events.includes(name) || fired.has(key)) return
  if (!granted()) return
  fired.add(key)
  const eventID = `logix-lp:${visit}:${key}`
  if (loaded) send(name, data, eventID)
  else pending.push([name, data, eventID])
}

export function initTracking(tracking) {
  configureTracking(tracking)
  if (granted()) startPixel()
}

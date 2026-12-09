import React from 'react'
import { createRoot } from 'react-dom/client'
import { Checkout } from './Checkout.jsx'
import { track } from './analytics.mjs'
import { consent, initTracking, setConsent, trackingAvailable } from './tracking.mjs'
import { ui } from '../config/copy.json'
import './style.css'

const order = document.querySelector('#order')
const hero = document.querySelector('[data-order-link="hero"]')
const sticky = document.querySelector('#sticky-order')
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')

for (const link of document.querySelectorAll('[data-order-link]')) {
  link.addEventListener('click', event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    if (link.dataset.orderLink !== 'skip') {
      track('logix_cta_click', { placement: link.dataset.orderLink })
    }
    if (location.hash !== '#order') history.pushState(null, '', '#order')
    order.focus({ preventScroll: true })
    order.scrollIntoView({ behavior: reducedMotion.matches ? 'instant' : 'smooth' })
  })
}

function updateSticky() {
  const orderRect = order.getBoundingClientRect()
  sticky.hidden = hero.getBoundingClientRect().bottom >= 0 || orderRect.top < innerHeight + 100
}

const observer = new IntersectionObserver(updateSticky, { rootMargin: '0px 0px 100px' })
observer.observe(order)
observer.observe(hero)
updateSticky()

// The offer becomes visible: ViewContent (if enabled in the ERP).
const viewed = new IntersectionObserver(entries => {
  if (entries.some(entry => entry.isIntersecting)) {
    track('logix_order_view', {}, 'order-view')
    viewed.disconnect()
  }
}, { threshold: 0.25 })
viewed.observe(order)

const embedded = document.querySelector('#checkout-config')?.textContent
const initialConfig = embedded ? JSON.parse(embedded) : null
initTracking(initialConfig?.tracking)

// Advertising consent, asked only when the ERP assigned a Pixel to this page.
function consentBar() {
  if (!trackingAvailable() || consent()) return
  const bar = document.createElement('div')
  bar.className = 'consent-bar'
  bar.setAttribute('role', 'region')
  bar.setAttribute('aria-label', ui.consentLabel)
  const text = document.createElement('p')
  text.textContent = ui.consentText
  const actions = document.createElement('div')
  for (const [value, label, primary] of [['granted', ui.consentAccept, true], ['denied', ui.consentDecline, false]]) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = primary ? 'cta' : 'consent-secondary'
    button.textContent = label
    button.addEventListener('click', () => {
      setConsent(value)
      bar.remove()
      if (value === 'granted') {
        track('logix_landing_view', {}, 'landing')
        if (order.getBoundingClientRect().top < innerHeight) track('logix_order_view', {}, 'order-view')
      }
    })
    actions.append(button)
  }
  bar.append(text, actions)
  document.body.append(bar)
}
consentBar()

track('logix_landing_view', {}, 'landing')
createRoot(document.querySelector('#checkout')).render(
  <Checkout initialConfig={initialConfig} />,
)

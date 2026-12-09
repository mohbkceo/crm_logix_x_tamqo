export const deliveries = ['home', 'desk']
export const designs = ['standard', 'custom']
export const maxQuantity = 100

export function normalizePhone(input) {
  if (typeof input !== 'string') return null
  const phone = input
    .replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) & 15))
    .replace(/[\s().-]/g, '')
    .replace(/^(?:\+213|00213|213)/, '0')
  return /^(?:0[567][0-9]{8}|0[1234][0-9]{7})$/.test(phone) ? phone : null
}

export function getShipping(delivery, wilaya, method) {
  if (!wilaya || !deliveries.includes(method)) return undefined
  const unavailable = Object.hasOwn(delivery.unavailable, wilaya) && delivery.unavailable[wilaya]
  if (unavailable && unavailable.includes(method)) return undefined
  return Object.hasOwn(delivery.rates, wilaya) ? delivery.rates[wilaya][method] ?? null : null
}

export function makeQuote({ catalog, delivery }, { product, design, quantity, wilaya, method }) {
  if (typeof product !== 'string' || typeof wilaya !== 'string') return null
  if (!Object.hasOwn(catalog, product) || !designs.includes(design)) return null
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > maxQuantity) return null
  const unit = catalog[product].price[design]
  const items = unit * quantity
  const shipping = getShipping(delivery, wilaya, method) ?? null
  return { unit, items, shipping, total: shipping === null ? null : items + shipping }
}


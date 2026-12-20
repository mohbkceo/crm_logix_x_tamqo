// Acquisition/confirmation state of an automatically received order. It is
// independent of the commercial Order.status and of the production stage:
// only CONFIRMED (a genuine telephone confirmation) releases the order to the
// operational workflow. Shared by the API, the CRM client and Telegram.
export const CONFIRMATION_STATUSES = [
  'NEW',
  'NO_ANSWER',
  'CALLBACK',
  'UNREACHABLE',
  'WRONG_NUMBER',
  'CONFIRMED',
  'CANCELLED',
  'DUPLICATE',
  'SELF_CONFIRMATION',
  'SELF_CONFIRMED',
];

export const CONFIRMATION_LABELS = Object.freeze({
  NEW: 'New',
  NO_ANSWER: 'No answer',
  CALLBACK: 'Callback',
  UNREACHABLE: 'Unreachable',
  WRONG_NUMBER: 'Wrong number',
  CONFIRMED: 'Confirmed',
  CANCELLED: 'Cancelled',
  DUPLICATE: 'Duplicate',
  SELF_CONFIRMATION: 'Self confirmation',
  SELF_CONFIRMED: 'Self confirmed',
});

// Contact outcomes an employee may record. They never touch production,
// shipping, payment or Meta.
export const CONTACT_OUTCOMES = ['NO_ANSWER', 'CALLBACK', 'UNREACHABLE', 'WRONG_NUMBER'];
// Final outcomes. A final order leaves the pending queue.
export const FINAL_CONFIRMATION = ['CONFIRMED', 'CANCELLED', 'DUPLICATE'];
// Prepared for a future verified customer self-confirmation flow. No such
// verification exists yet, so employees cannot select these values.
export const SELF_CONFIRMATION = ['SELF_CONFIRMATION', 'SELF_CONFIRMED'];
export const PENDING_CONFIRMATION = ['NEW', ...CONTACT_OUTCOMES, 'SELF_CONFIRMATION'];

// Browser events a landing page may send after consent. OrderSubmitted is a
// Meta custom event: a submitted cash-on-delivery request, never a Purchase.
export const BROWSER_EVENTS = ['PageView', 'ViewContent', 'InitiateCheckout', 'Lead', 'OrderSubmitted'];

// Server-side conversion milestones an administrator may map to Meta events.
export const CONVERSION_MILESTONES = Object.freeze({
  PHONE_CONFIRMED: { label: 'Confirmed by phone', events: ['Purchase', 'OrderConfirmed'] },
  DELIVERED: { label: 'Delivered by courier', events: ['OrderDelivered'] },
  RETURNED: { label: 'Returned to sender', events: ['OrderReturned'] },
});
export const DEFAULT_CONVERSION_RULES = [
  { milestone: 'PHONE_CONFIRMED', eventName: 'Purchase', enabled: true },
  { milestone: 'DELIVERED', eventName: 'OrderDelivered', enabled: true },
  { milestone: 'RETURNED', eventName: 'OrderReturned', enabled: true },
];
// Order submission, failed contact attempts and rejected orders can never be
// reported as a purchase: Purchase is only valid on PHONE_CONFIRMED.
export function validateConversionRules(rules) {
  const seen = new Set();
  let purchases = 0;
  for (const rule of rules) {
    const milestone = CONVERSION_MILESTONES[rule.milestone];
    if (!milestone || !milestone.events.includes(rule.eventName))
      return `${rule.eventName} cannot be sent for ${rule.milestone}.`;
    const key = rule.milestone + ':' + rule.eventName;
    if (seen.has(key)) return `${rule.eventName} is configured twice for ${rule.milestone}.`;
    seen.add(key);
    if (rule.eventName === 'Purchase' && rule.enabled) purchases++;
  }
  return purchases > 1 ? 'Only one Purchase milestone is allowed per transaction.' : null;
}

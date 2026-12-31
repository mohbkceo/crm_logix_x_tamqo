// External landing pages: definitions shared by the API and the ERP client.
//
// An external landing page is designed and hosted anywhere. Its server talks
// to the ERP through the signed intake API (/api/intake/v1). These constants
// describe what an administrator can configure for one page.

export const EXTERNAL_OBJECTIVES = Object.freeze({
  PHYSICAL: { label: "Physical product orders", hint: "Products shipped to the customer." },
  DIGITAL: { label: "Digital products", hint: "Files, licences or online access." },
  SUBSCRIPTION: { label: "Subscriptions", hint: "Plans with a duration." },
  SERVICE: { label: "Service requests", hint: "Work your team performs." },
  LEAD: { label: "Lead generation", hint: "Contact requests, followed up by phone." },
  MIXED: { label: "Mixed products", hint: "Several of the above." },
});

export const CHECKOUT_OWNERS = Object.freeze({
  ERP: {
    label: "ERP managed",
    hint: "The page sends every order to the ERP. Your team confirms it by phone and collects on delivery.",
  },
  EXTERNAL: {
    label: "External managed",
    hint: "Your website runs checkout and online payment, then sends verified paid orders to the ERP.",
  },
  HYBRID: {
    label: "Hybrid",
    hint: "Online payment on your website, plus cash on delivery handled by the ERP.",
  },
});

// Who decides the price of an order. The browser never does.
export const PRICING_OWNERS = Object.freeze({
  ERP: {
    label: "ERP managed",
    hint: "The ERP price is always used.",
    authority: "The ERP price is authoritative. Prices sent by the website are only compared with it.",
  },
  EXTERNAL: {
    label: "External managed",
    hint: "Your website's server sends the price of each item.",
    authority: "The price sent by the website's server in the signed request is authoritative. The ERP price is kept as a reference and any difference is written on the order.",
  },
  SYNCED: {
    label: "Synchronized",
    hint: "Both must agree. A different price is refused.",
    authority: "The ERP price is authoritative and the website must send the same price for each item. A difference is refused, so the two systems cannot drift apart.",
  },
});

export const TRACKING_OWNERS = Object.freeze({
  ERP: { label: "ERP managed", hint: "The ERP decides the Pixel events and sends server conversions." },
  EXTERNAL: { label: "External managed", hint: "Your website keeps its own tracking. The ERP sends nothing to Meta." },
  HYBRID: { label: "Hybrid", hint: "Choose the responsible system for each event." },
});

// channel BROWSER: fired by the website's Pixel. SERVER: sent by the ERP
// through the Conversions API at the milestone. BOTH: the browser Pixel and
// the ERP send the same event ID, and Meta counts it once.
export const TRACKING_EVENTS = Object.freeze({
  PageView: { label: "Page view", channel: "BROWSER", when: "The page is opened." },
  ViewContent: { label: "Product view", channel: "BROWSER", when: "A product or offer is viewed." },
  InitiateCheckout: { label: "Checkout started", channel: "BROWSER", when: "The visitor starts the order form." },
  Lead: { label: "Lead", channel: "BOTH", milestone: "SUBMITTED", when: "An order or a contact request is submitted." },
  OrderSubmitted: { label: "Order submitted", channel: "BOTH", milestone: "SUBMITTED", when: "A cash-on-delivery order is submitted (custom event)." },
  Purchase: { label: "Purchase", channel: "SERVER", when: "Once per order: at phone confirmation (cash on delivery) or at verified payment (online)." },
  OrderDelivered: { label: "Order delivered", channel: "SERVER", milestone: "DELIVERED", when: "The courier delivers the parcel." },
  OrderReturned: { label: "Order returned", channel: "SERVER", milestone: "RETURNED", when: "The parcel is returned." },
  SubscriptionActivated: { label: "Subscription activated", channel: "SERVER", milestone: "SUBSCRIPTION_ACTIVATED", when: "Your website reports the activation.", subscriptionOnly: true },
});
export const TRACKING_EVENT_NAMES = Object.freeze(Object.keys(TRACKING_EVENTS));
export const DEFAULT_TRACKING_EVENTS = Object.freeze(["PageView", "ViewContent", "InitiateCheckout", "Lead", "Purchase", "OrderDelivered", "OrderReturned"]);

// The system responsible for an event.
export const eventOwner = (tracking, name) =>
  tracking?.ownership === "HYBRID"
    ? tracking.events?.find((e) => e.name === name)?.owner || "ERP"
    : tracking?.ownership || "ERP";
export const enabledEvents = (tracking) =>
  (tracking?.events || []).filter((e) => e.enabled !== false && TRACKING_EVENTS[e.name]).map((e) => e.name);
export const eventsOwnedBy = (tracking, owner) => enabledEvents(tracking).filter((name) => eventOwner(tracking, name) === owner);

// Conversion rules frozen on an order of an external page. Submission can
// only produce Lead or OrderSubmitted; Purchase is produced by a telephone
// confirmation or by a verified online payment, never by both (one event ID).
export function externalConversionRules(tracking) {
  const rules = [];
  for (const name of eventsOwnedBy(tracking, "ERP")) {
    if (name === "Purchase")
      rules.push({ milestone: "PHONE_CONFIRMED", eventName: name, enabled: true }, { milestone: "PAYMENT_VERIFIED", eventName: name, enabled: true });
    else if (TRACKING_EVENTS[name].milestone) rules.push({ milestone: TRACKING_EVENTS[name].milestone, eventName: name, enabled: true });
  }
  return rules;
}

export const FIELD_MODES = Object.freeze({ HIDDEN: "Not collected", OPTIONAL: "Optional", REQUIRED: "Required" });
// Customer fields that can be collected besides name and phone.
export const CUSTOMER_FIELDS = Object.freeze({
  shop: { label: "Shop or company", path: "customer.shop" },
  email: { label: "Email", path: "customer.email" },
  address: { label: "Street address", path: "shipping.address" },
  notes: { label: "Order note", path: "notes" },
});
export const CUSTOM_FIELD_TYPES = Object.freeze({ TEXT: "Text", NUMBER: "Number", SELECT: "Choice", BOOLEAN: "Yes / no" });

export const FREE_SHIPPING_MODES = Object.freeze({
  NONE: "No free shipping",
  ALWAYS: "Always free",
  MIN_SUBTOTAL: "Free above an amount",
});
export const UNKNOWN_FEE_MODES = Object.freeze({
  CONFIRM: "Accept the order and confirm the fee by phone",
  BLOCK: "Do not offer delivery there",
});
// State of a delivery method in one wilaya. Three different situations that
// must never be displayed as the same thing.
export const DELIVERY_STATES = Object.freeze({
  AVAILABLE: "Available at the returned fee.",
  FREE: "Available and genuinely free. The fee is 0.",
  UNKNOWN: "Available, but the fee is not known yet (fee is null). It is confirmed by phone.",
  UNAVAILABLE: "Not offered in this wilaya. Do not let the customer choose it.",
});

export const TARGET_TECHNOLOGIES = Object.freeze({
  AUTO: "Automatic detection",
  REACT_VITE: "React / Vite",
  NEXTJS: "Next.js",
  NODE_EXPRESS: "Node.js / Express",
  VANILLA: "Vanilla HTML / JavaScript",
  PHP: "PHP",
  SERVERLESS: "Serverless functions",
  OTHER: "Other",
});

export const CONNECTION_STATUSES = Object.freeze({
  DRAFT: { label: "Draft", tone: "attention", hint: "The setup is not finished." },
  AWAITING: { label: "Awaiting connection", tone: "attention", hint: "No signed request received from the website yet." },
  TESTING: { label: "Testing", tone: "info", hint: "The website is connected. Orders are not accepted yet." },
  ACTIVE: { label: "Active", tone: "success", hint: "Orders are accepted." },
  PAUSED: { label: "Paused", tone: "neutral", hint: "Connected, but new orders are refused." },
  ERROR: { label: "Error", tone: "critical", hint: "The last requests of the website failed." },
  ARCHIVED: { label: "Archived", tone: "neutral", hint: "Disconnected. History is kept." },
});

// Integration states are derived from recorded facts, never stored, so they
// cannot contradict the integration record.
export function connectionStatus({ page, record }) {
  if (page.status === "ARCHIVED") return "ARCHIVED";
  const health = record?.health || {};
  const time = (d) => (d ? new Date(d).getTime() : 0);
  const seen = Math.max(time(health.lastRequestAt), time(health.lastConfigAt), time(health.lastOrderAt));
  const failing = time(health.lastErrorAt) > seen && Date.now() - time(health.lastErrorAt) < 86400000;
  if (record?.intakeEnabled) return failing ? "ERROR" : "ACTIVE";
  if (page.external?.pausedAt) return "PAUSED";
  if (!page.external?.setupCompletedAt) return "DRAFT";
  if (failing) return "ERROR";
  return seen ? "TESTING" : "AWAITING";
}

// Readable, stable integration key made from a product name.
export function integrationKey(value, taken = []) {
  const base =
    String(value || "")
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48)
      .replace(/-+$/g, "") || "product";
  let key = base;
  for (let i = 2; taken.includes(key); i++) key = `${base}-${i}`;
  return key;
}
export const INTEGRATION_KEY = /^[\w:-]{1,80}$/;

// One landing page address: scheme, host and path. Query and fragment are
// visitor data (campaign parameters), not part of the page identity.
export function normalizePageUrl(value) {
  let url;
  try {
    url = new URL(String(value || "").trim());
  } catch {
    return { error: "Enter a full address such as https://www.example.com/offer." };
  }
  const local = ["localhost", "127.0.0.1"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return { error: "Enter an address starting with https://." };
  if (url.username || url.password) return { error: "Remove the user name and password from the address." };
  if (!local && !/^(?=.{1,253}$)([a-z0-9-]{1,63}\.)+[a-z0-9-]{2,63}$/i.test(url.hostname)) return { error: "Enter a public website address." };
  const path = url.pathname.replace(/\/+$/, "");
  return { url: url.origin + path, key: url.host.toLowerCase() + (path || "/"), origin: url.origin };
}

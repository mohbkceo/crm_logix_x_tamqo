import { z } from "zod";
import { CUSTOMER_FIELDS } from "../../../../shared/externalLanding.js";

// Contract of the intake API (/api/intake/v1). This registry is the only
// description of the endpoints: the router, the Integration Center, the
// OpenAPI and Postman exports and the AI prompt are all generated from it,
// so the documentation cannot describe something the API does not do.
export const API_VERSION = "v1";
export const API_PATH = "/api/intake/v1";
export const SIGNATURE_WINDOW_S = 300;

const KEY = z.string().trim().min(1).max(80);
const money = z.number().finite().min(0).max(1e9);
const short = (max) => z.string().trim().max(max).optional().catch(undefined);
const digits = z.string().regex(/^\d{1,32}$/).optional().catch(undefined);
const wilayaCode = z.string().trim().regex(/^\d{1,2}$/).describe("Wilaya code, 01 to 58.");
const externalOrderId = z.string().trim().regex(/^[\w.:#-]{1,100}$/).describe("Stable order identifier of your website. It never changes and is never reused.");
const isoDate = z.iso.datetime({ offset: true });

const orderItems = z
  .array(
    z.object({
      key: KEY.describe("Product integration key."),
      quantity: z.number().int().min(1).max(10000).describe("Number of units."),
      unitPrice: money.optional().describe("Unit price known by your server. Its role depends on the pricing mode of this page."),
    }),
  )
  .min(1)
  .max(10)
  .describe("Ordered products.");
const customer = z.object({
  name: z.string().trim().min(2).max(100).describe("Full name."),
  phone: z.string().trim().min(6).max(30).describe("Phone number of the customer."),
  shop: z.string().trim().max(100).optional().default("").describe("Shop or company."),
  email: z.union([z.literal(""), z.email().max(200)]).optional().describe("Email address."),
});
const shipping = z.object({
  wilayaCode,
  commune: z.string().trim().min(1).max(150).describe("Commune name, from the communes endpoint."),
  method: z.enum(["home", "desk"]).optional().default("home").describe("home: delivered to the address. desk: collected at a courier office."),
  address: z.string().trim().max(300).optional().describe("Street address."),
  deskId: z.string().trim().max(60).optional().describe("Courier office, from the desks endpoint."),
  fee: money.optional().describe("Delivery fee charged by your website. Used only when prices are managed by the website."),
});
const notes = z.string().trim().max(500).optional().default("").describe("Note of the customer.");
const fields = z
  .record(z.string().max(40), z.union([z.string().trim().max(500), z.number(), z.boolean()]))
  .refine((v) => Object.keys(v).length <= 20, "Send at most 20 fields.")
  .optional()
  .describe("Additional fields configured for this page.");
const attribution = z
  .object({
    utm_source: short(250), utm_medium: short(250), utm_campaign: short(250), utm_content: short(250), utm_term: short(250),
    fbclid: short(500), campaign_id: digits, adset_id: digits, ad_id: digits,
    placement: short(100), lp_variant: short(50),
    fbp: short(200), fbc: short(600), eventSourceUrl: short(2048),
  })
  .optional()
  .default({})
  .describe("Campaign parameters of the visit. Stored only with consent.");
const client = z
  .object({ ip: short(45), userAgent: short(500) })
  .optional()
  .default({})
  .describe("Visitor IP address and browser. Stored only with consent.");
const consent = z.boolean().optional().describe("The visitor accepted marketing cookies.");
const expected = z
  .object({
    items: money.optional().describe("Items total displayed to the customer."),
    shipping: money.nullable().optional().describe("Delivery fee displayed (null when it was shown as unknown)."),
    total: money.optional().describe("Total displayed to the customer."),
  })
  .optional()
  .describe("Amounts displayed to the customer. A difference returns 409 with the current amounts.");

export const intakeBody = z.object({
  items: orderItems, customer,
  // Optional when no ordered item is shipped (digital, services, plans).
  shipping: shipping.optional().describe("Delivery. Required when a product is shipped."),
  notes, fields, expected, consent, attribution, client,
  landingVersion: short(50).describe("Version of your page, for your own reports."),
});
export const leadBody = z.object({
  product: KEY.optional().describe("Product or service the lead is about. Default: the first active product."),
  quantity: z.number().int().min(1).max(10000).optional().default(1).describe("Requested quantity."),
  customer,
  shipping: shipping.optional().describe("Address, when it is already known."),
  notes, fields, consent, attribution, client,
  landingVersion: short(50).describe("Version of your page."),
});
export const syncBody = z.object({
  externalOrderId,
  items: orderItems.optional().describe("Ordered products. Required the first time an order is sent."),
  customer: customer.optional().describe("Customer. Required the first time an order is sent."),
  shipping: shipping.optional().describe("Delivery. Required the first time when a product is shipped."),
  notes, fields,
  quote: z.string().max(4000).optional().describe("quote value returned by checkout/quote. Keeps the prices the customer paid if they changed since (valid 24 hours)."),
  payment: z
    .object({
      status: z.enum(["PAID", "PARTIALLY_REFUNDED", "REFUNDED", "PENDING", "FAILED"]).describe("Verified status at your payment provider. An order is created only with PAID."),
      amount: money.optional().describe("Amount received. Must equal the calculated total."),
      currency: z.string().trim().toUpperCase().length(3).optional().describe("Currency of the payment."),
      method: z.string().trim().max(40).optional().describe("Payment method, for example CIB or EDAHABIA."),
      reference: z.string().trim().max(120).optional().describe("Transaction reference of the payment provider."),
      paidAt: isoDate.optional().describe("When the payment was received."),
      refundedAmount: money.optional().describe("Total refunded so far. Required with PARTIALLY_REFUNDED."),
    })
    .optional()
    .describe("Payment verified by your server with the payment provider."),
  status: z.enum(["CANCELLED"]).optional().describe("Send CANCELLED when your website cancels the order."),
  fulfillment: z
    .object({
      status: z.enum(["DELIVERED"]).describe("The customer received a digital product or service."),
      at: isoDate.optional().describe("When it was delivered."),
    })
    .optional()
    .describe("Only for orders without shipping. Couriers report shipped orders."),
  consent, attribution, client,
  landingVersion: short(50).describe("Version of your page."),
});
export const quoteBody = z.object({
  items: orderItems,
  shipping: z
    .object({ wilayaCode, method: shipping.shape.method, fee: shipping.shape.fee })
    .optional()
    .describe("Delivery. Required when a product is shipped."),
  expected,
});
export const shippingQuoteBody = z.object({
  wilayaCode,
  items: orderItems.optional().describe("Cart, to apply free shipping above an amount."),
});
export const testOrderBody = z
  .object({
    type: z.enum(["ORDER", "LEAD", "PAID_ORDER"]).optional().describe("What to simulate. Default: the first type this page accepts."),
  })
  .catchall(z.unknown());
export const STATISTIC_EVENTS = Object.freeze({ PageView: "visits", ViewContent: "productViews", InitiateCheckout: "checkoutStarts" });
export const eventsBody = z.object({
  events: z
    .array(
      z.object({
        name: z.string().max(40).describe(`One of ${Object.keys(STATISTIC_EVENTS).join(", ")}.`),
        newSession: z.boolean().optional().describe("true on the first page view of a visit."),
      }),
    )
    .min(1)
    .max(20)
    .describe("Anonymous page events since the last call."),
  userAgent: short(500).describe("Browser of the visitor. Crawlers are not counted. It is not stored."),
});
export const subscriptionBody = z.object({
  externalOrderId: externalOrderId.optional(),
  reference: z.string().trim().max(40).optional().describe("ERP order reference returned by the orders endpoint."),
  subscriptionId: z.string().trim().max(120).optional().describe("Subscription identifier of your website."),
  activatedAt: isoDate.optional().describe("Activation time. Default: now."),
  expiresAt: isoDate.optional().describe("End of the subscription."),
}).refine((v) => v.externalOrderId || v.reference, { message: "Send externalOrderId or reference.", path: ["externalOrderId"] });

export const ERRORS = Object.freeze({
  INTAKE_UNAUTHORIZED: [401, "The signature, page identifier or timestamp is not valid.", "Check the secret, the signed path and the server clock (5 minutes maximum)."],
  INTAKE_DISABLED: [403, "The page does not accept new orders now.", "Activate or resume the page in the ERP."],
  INTAKE_ARCHIVED: [403, "The integration is archived.", "Restore it in the ERP."],
  MODULE_DISABLED: [403, "Landing pages are not enabled for this organization.", "Ask the organization administrator."],
  NOT_AVAILABLE: [403, "This endpoint is not enabled by the configuration of this page.", "Change the page configuration in the ERP, or do not call it."],
  INTAKE_INVALID: [422, "One or more fields are missing or not valid.", "Show the messages in details next to the matching fields."],
  INTAKE_KEY_MISSING: [400, "The Idempotency-Key header is missing or is not a UUID.", "Create one UUID per checkout attempt and send it again when you retry."],
  INTAKE_KEY_REUSED: [409, "The Idempotency-Key was already used for a different order.", "Create a new UUID when the customer changes the order."],
  INTAKE_PRICE: [409, "A price or the delivery fee changed.", "Show the amounts returned in quote and ask the customer to confirm."],
  PAYMENT_NOT_VERIFIED: [409, "The order is not paid.", "Send the order after your payment provider confirms the payment."],
  PAYMENT_MISMATCH: [409, "The amount paid is not the calculated total.", "Compare payment.amount with the total returned in quote."],
  EXTERNAL_ORDER_CHANGED: [409, "This externalOrderId was already sent with different products.", "Never reuse an order identifier."],
  INVALID_TRANSITION: [409, "The order cannot move to this state.", "Read the message. Do not retry the same request."],
  ORDER_NOT_FOUND: [404, "No order of this page has this identifier.", "Send the order first."],
  PRODUCT_NOT_FOUND: [404, "No active product of this page has this key.", "Use a key returned by the products endpoint."],
  WILAYA_NOT_FOUND: [404, "This wilaya is not served.", "Use a code returned by the wilayas endpoint."],
  EVENT_NOT_ALLOWED: [403, "This event cannot be reported here.", "Report orders, payments and activations through their own endpoints."],
  DESKS_UNAVAILABLE: [503, "The courier did not answer.", "Let the customer continue without choosing an office."],
  RATE_LIMITED: [429, "Too many requests.", "Wait for the time in the Retry-After header. Cache configuration and shipping lists."],
  INTAKE_ERROR: [503, "The ERP could not process the request.", "Retry later with the same Idempotency-Key or externalOrderId."],
});
const AUTH = ["INTAKE_UNAUTHORIZED", "INTAKE_ARCHIVED", "MODULE_DISABLED", "RATE_LIMITED"];

const wilayaParam = (name) => ({ name, description: "Wilaya code, 01 to 58.", example: "16" });
const methodQuery = { name: "method", description: "home (default) or desk.", required: false, example: "home" };

// live: refused while the page does not accept orders.
// changes: the request records data (never run by the ERP's own tests).
export const ENDPOINTS = Object.freeze([
  {
    id: "health", group: "Configuration", method: "GET", path: "/health", title: "Check the connection",
    purpose: "Verifies the credentials and tells whether the page accepts orders. Call it first.",
    available: () => true,
  },
  {
    id: "config", group: "Configuration", method: "GET", path: "/config", title: "Page configuration",
    purpose: "Everything the page needs to start: products, prices, form fields, delivery rules and tracking. Cache it for 1 to 5 minutes on your server.",
    available: () => true,
  },
  {
    id: "products", group: "Configuration", method: "GET", path: "/products", title: "List products",
    purpose: "Active products of this page with their current prices.",
    available: () => true,
  },
  {
    id: "product", group: "Configuration", method: "GET", path: "/products/:key", title: "Get one product",
    purpose: "One product by its integration key.",
    params: [{ name: "key", description: "Product integration key.", example: "KEY" }],
    errors: ["PRODUCT_NOT_FOUND"], available: () => true,
  },
  {
    id: "wilayas", group: "Shipping", method: "GET", path: "/shipping/wilayas", title: "List wilayas",
    purpose: "Wilayas this page delivers to, with the state and fee of each delivery method.",
    available: (c) => c.shipping,
  },
  {
    id: "communes", group: "Shipping", method: "GET", path: "/shipping/wilayas/:code/communes", title: "List communes",
    purpose: "Communes of a wilaya. Send the chosen name back as shipping.commune.",
    params: [wilayaParam("code")], query: [methodQuery], errors: ["WILAYA_NOT_FOUND"], available: (c) => c.shipping,
  },
  {
    id: "rates", group: "Shipping", method: "GET", path: "/shipping/rates", title: "List delivery fees",
    purpose: "Fee table of every served wilaya. An unavailable method, an unknown fee and free delivery are three different states.",
    available: (c) => c.shipping,
  },
  {
    id: "rate", group: "Shipping", method: "GET", path: "/shipping/rates/:wilayaCode", title: "Get the fees of a wilaya",
    purpose: "Home and desk delivery in one wilaya.",
    params: [wilayaParam("wilayaCode")], errors: ["WILAYA_NOT_FOUND"], available: (c) => c.shipping,
  },
  {
    id: "desks", group: "Shipping", method: "GET", path: "/shipping/desks/:wilayaCode", title: "List pickup offices",
    purpose: "Courier offices where the customer can collect the parcel, read from the courier.",
    params: [wilayaParam("wilayaCode")],
    query: [{ name: "commune", description: "Commune name, from the communes endpoint with method=desk.", required: true, example: "Alger Centre" }],
    errors: ["WILAYA_NOT_FOUND", "INTAKE_INVALID", "DESKS_UNAVAILABLE"], available: (c) => c.desks,
  },
  {
    id: "shippingQuote", group: "Shipping", method: "POST", path: "/shipping/quote", title: "Calculate delivery",
    purpose: "Delivery options for a wilaya and, optionally, a cart (free shipping rules).",
    body: shippingQuoteBody, errors: ["INTAKE_INVALID", "WILAYA_NOT_FOUND"], available: (c) => c.shipping,
  },
  {
    id: "checkoutQuote", group: "Checkout and orders", method: "POST", path: "/checkout/quote", title: "Calculate the checkout",
    purpose: "Unit prices, discount, delivery fee and final total. Call it when the cart or the address changes, and before an online payment.",
    body: quoteBody, errors: ["INTAKE_INVALID", "INTAKE_PRICE"], available: (c) => c.orders || c.sync,
  },
  {
    id: "validateOrder", group: "Checkout and orders", method: "POST", path: "/orders/validate", title: "Validate an order",
    purpose: "Runs every check of an order without creating it.",
    body: intakeBody, errors: ["INTAKE_INVALID", "INTAKE_PRICE"], available: (c) => c.orders,
  },
  {
    id: "createOrder", group: "Checkout and orders", method: "POST", path: "/orders", title: "Create a cash-on-delivery order",
    purpose: "Creates the order in the ERP. The team confirms it by phone before preparing it. This is not a purchase yet.",
    body: intakeBody, idempotency: true, live: true, changes: true, successStatus: 201,
    errors: ["INTAKE_DISABLED", "INTAKE_KEY_MISSING", "INTAKE_KEY_REUSED", "INTAKE_INVALID", "INTAKE_PRICE"], available: (c) => c.orders,
  },
  {
    id: "createLead", group: "Checkout and orders", method: "POST", path: "/leads", title: "Send a lead",
    purpose: "Creates a contact request. The team calls the customer back.",
    body: leadBody, idempotency: true, live: true, changes: true, successStatus: 201,
    errors: ["INTAKE_DISABLED", "INTAKE_KEY_MISSING", "INTAKE_KEY_REUSED", "INTAKE_INVALID"], available: (c) => c.leads,
  },
  {
    id: "syncOrder", group: "Checkout and orders", method: "POST", path: "/orders/sync", title: "Synchronize a paid order",
    purpose: "Records an order paid on your website, then its refunds, cancellation or digital delivery. It never enters the phone confirmation queue. Safe to repeat with the same externalOrderId.",
    body: syncBody, live: "NEW_ORDERS", changes: true, successStatus: 201,
    errors: ["INTAKE_DISABLED", "INTAKE_INVALID", "INTAKE_PRICE", "PAYMENT_NOT_VERIFIED", "PAYMENT_MISMATCH", "EXTERNAL_ORDER_CHANGED", "INVALID_TRANSITION", "ORDER_NOT_FOUND"],
    available: (c) => c.sync,
  },
  {
    id: "testOrder", group: "Checkout and orders", method: "POST", path: "/test/orders", title: "Simulate an order",
    purpose: "Runs the complete order validation and returns what would happen. Nothing is created, notified, shipped or sent to Meta. Works before activation.",
    body: testOrderBody, errors: ["INTAKE_INVALID", "INTAKE_PRICE", "PAYMENT_NOT_VERIFIED", "PAYMENT_MISMATCH"], available: () => true,
  },
  {
    id: "trackingConfig", group: "Tracking", method: "GET", path: "/tracking/config", title: "Tracking configuration",
    purpose: "Meta Pixel to load, the events your page sends and the events the ERP sends.",
    available: (c) => c.tracking,
  },
  {
    id: "events", group: "Tracking", method: "POST", path: "/events", title: "Report page statistics",
    purpose: "Anonymous visit counters for the ERP reports. They are never sent to Meta and never change an order.",
    body: eventsBody, live: true, changes: true, successStatus: 202,
    errors: ["INTAKE_DISABLED", "INTAKE_INVALID", "EVENT_NOT_ALLOWED"], available: () => true,
  },
  {
    id: "subscriptionActivated", group: "Tracking", method: "POST", path: "/subscriptions/activated", title: "Report a subscription activation",
    purpose: "Records that your website activated the subscription of an order. Payment, confirmation and delivery are not changed.",
    body: subscriptionBody, changes: true,
    errors: ["INTAKE_INVALID", "ORDER_NOT_FOUND", "INVALID_TRANSITION"], available: (c) => c.subscriptions,
  },
].map((e) => Object.freeze({ params: [], query: [], successStatus: 200, ...e, errors: [...AUTH, ...(e.errors || []), "INTAKE_ERROR"] })));

export const endpointById = Object.freeze(Object.fromEntries(ENDPOINTS.map((e) => [e.id, e])));
export const applicableEndpoints = (capabilities) => ENDPOINTS.filter((e) => e.available(capabilities));

// Field codes of the historical contract (public checkout pages use them).
export const FIELD_CODES = Object.freeze({
  "customer.name": ["name", "name"], "customer.phone": ["phone", "phone"], "customer.shop": ["shop", "long"], "customer.email": ["email", "email"],
  "shipping.wilayaCode": ["wilaya", "wilaya"], "shipping.commune": ["commune", "commune"],
  "shipping.method": ["method", "delivery"], "shipping.address": ["address", "long"], notes: ["notes", "long"],
});
// Turns a schema error into the documented 422 answer.
export function schemaProblems(error) {
  return (error.issues || []).map((issue) => {
    const path = issue.path.join(".");
    const [field, code] = FIELD_CODES[issue.path.slice(0, 2).join(".")] || (issue.path[0] === "items" ? ["product", "item"] : [String(issue.path[0] || "request"), "generic"]);
    return { field, code, message: issue.message, path };
  });
}
// Path of a configurable customer field in the request.
export const fieldPath = (name) => CUSTOMER_FIELDS[name]?.path;

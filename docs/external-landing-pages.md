# External landing pages

An external landing page is designed and hosted anywhere (React, Next.js, PHP,
a site builder…) and uses the ERP as its commercial backend: products, prices,
delivery, orders, confirmation and statistics. Each connected address has its
own identity, secret, configuration, attribution and performance, so
`/lp/annual` and `/lp/students` of one website are two pages.

```
Visitor's browser → website's server or serverless function → signed ERP API → ERP services
```

The secret stays on the website's server. A static site needs one serverless
function; the generated prompt contains it.

## Connect a page

**Marketing → Landing pages → Create new → Connect externally.**

1. **General information**: brand, name, address, purpose, language, currency.
   The same address cannot be connected twice for a brand.
2. **Products and fulfillment**: products and their integration keys, who runs
   the checkout, who decides the price, delivery, checkout form, order routing.
   A key never changes when a product is renamed.
3. **Meta tracking**: optional. It can be added or changed later.
4. **Integration Center**: generate the secret (shown once), copy the
   environment variables and the AI prompt.

Then paste the prompt into a coding assistant that can open the website's
repository, set the three variables on the website's server, run **Testing and
logs → Run all tests**, wait for the website's first signed request, and choose
**Activate**. Orders are refused until the page is active; every other endpoint
works before that.

Changes are saved automatically in the wizard. Leaving and returning resumes at
the last step.

## Shipping a subscription card

In **Products and shipping**, choose **Ship an activation card** under the
subscription. Leave **Ship the products of this page** on, choose home or
stop desk delivery, and check the brand’s agency and rates. The form and
generated prompt will include wilaya, commune, delivery method and quotes.
A free shipment still needs an address. Test the website with a simulated
order before activating it. Regenerate any saved custom prompt after
reviewing your edits.

This choice applies to that offer only. **Digital only** excludes delivery
even if the catalog normally ships the plan. **Catalog default** uses
**Products & services → Ship a physical item with this subscription**.
Existing plans remain digital unless you opt in. A shipped subscription
keeps its duration and activation endpoint. Shipping and activation are
separate operations.

## Who decides what

| Setting | ERP managed | External managed | Hybrid / Synchronized |
| --- | --- | --- | --- |
| Checkout | Cash-on-delivery orders through `POST /orders` | Paid orders through `POST /orders/sync` | Both |
| Price | The ERP price is used. A different `expected` amount returns 409 | The website's **server** sends `unitPrice` | Both must agree, else 409 |
| Meta events | The ERP decides the Pixel events and sends server conversions | The website sends everything, the ERP nothing | Each event has one sender |

Prices posted by a visitor's browser are never used. Totals are always
calculated by the ERP with the same function as `checkout/quote`.

**Delivery** follows the organization's agency. The page can disable a method,
limit the wilayas, replace a fee or waive it. It can never open a method the
agency does not offer. The API returns one of four states:

| `state` | Meaning |
| --- | --- |
| `AVAILABLE` | Delivered for `fee` |
| `FREE` | Really free (`fee` is 0) |
| `UNKNOWN` | Delivered, fee not known (`fee` is null). It is agreed by phone, or refused if the page is set to refuse it |
| `UNAVAILABLE` | Not delivered this way |

Pickup offices are offered only when the page's courier provides a list.

## API

Base address: `<ERP origin>/api/intake/v1`. The Integration Center shows only
the endpoints that apply to the page, with its real keys and examples.

| Endpoint | Purpose | Available |
| --- | --- | --- |
| `GET /health` | Check the signature and the page status | Always |
| `GET /config` | Everything needed to start the page | Always |
| `GET /products`, `GET /products/:key` | Products and prices | Always |
| `GET /shipping/wilayas`, `/shipping/wilayas/:code/communes` | Address lists | Shipped products |
| `GET /shipping/rates`, `/shipping/rates/:wilayaCode` | Fees and states | Shipped products |
| `GET /shipping/desks/:wilayaCode` | Pickup offices | Courier with an office list |
| `POST /shipping/quote`, `POST /checkout/quote` | Calculations | Shipped products · orders |
| `POST /orders/validate` | Check an order without creating it | Cash on delivery |
| `POST /orders` | Create a cash-on-delivery order | Cash on delivery, active page |
| `POST /leads` | Create a contact request | Leads, active page |
| `POST /orders/sync` | Paid order, refund, cancellation, digital delivery | Online payment. New orders need an active page |
| `POST /test/orders` | Simulate an order, a lead or a paid order | Always |
| `GET /tracking/config` | Pixel and event owners | Meta connected |
| `POST /events` | Anonymous page statistics | Always |
| `POST /subscriptions/activated` | Activation of a sold subscription | Subscription products |

### Signature

Four headers: `X-Logix-Page`, `X-Logix-Timestamp` (Unix seconds, valid five
minutes), `X-Logix-Signature`, and `Content-Type` when there is a body. The
signature is HMAC-SHA256, in hexadecimal, of:

```
<timestamp>.<METHOD>.<path without query>.<SHA-256 of the raw body, in hexadecimal>
```

```js
import { createHash, createHmac } from "node:crypto";

const path = "/api/intake/v1/health", timestamp = Math.floor(Date.now() / 1000);
const hash = createHash("sha256").update("").digest("hex"); // the exact body sent, "" for GET
const signature = createHmac("sha256", process.env.LOGIX_ERP_PAGE_SECRET)
  .update(`${timestamp}.GET.${path}.${hash}`).digest("hex");
const response = await fetch(process.env.LOGIX_ERP_URL + path, {
  headers: { "X-Logix-Page": process.env.LOGIX_ERP_PAGE_ID, "X-Logix-Timestamp": String(timestamp), "X-Logix-Signature": signature },
});
```

### Orders

- `POST /orders` and `POST /leads` need an `Idempotency-Key` containing a UUID.
  Create one per checkout attempt and reuse it to retry: the same order is
  returned. The same key with another order returns 409.
- `POST /orders/sync` is identified by `externalOrderId`. Send the order as
  `PAID` once the website has verified the payment with its provider; the amount
  must equal the ERP total. Send the same identifier later for a refund, a
  cancellation or a digital delivery. Retries are safe.
- The `quote` returned by `checkout/quote` (signed, 24 hours) keeps the price
  the customer paid when a price changes between checkout and payment.
- Errors have a `code`, a `message` and, for invalid fields, `details`.

A cash-on-delivery order waits in **Orders → Confirmation** like every landing
page order ([Orders (auto)](orders-auto.md)). A paid order skips the call: it
is recorded as confirmed with its payment, so it is never called, collected or
counted twice. Payment, confirmation, delivery and activation are separate
fields. Page events can never change any of them.

## Meta

- Cash on delivery: submission is a **Lead** (or OrderSubmitted). **Purchase**
  is sent once, after the phone confirmation.
- Online payment: **Purchase** is sent once, when the verified payment is
  synchronized, only if the ERP owns that event.
- Cancelled and duplicate orders never produce a Purchase.
- Nothing is sent without the visitor's consent when the page requires it.
- If the website already sends Purchase, choose *External managed*, or
  *Hybrid* with Purchase assigned to the website.

## AI integration prompt

It is generated from the page's configuration and the API contract, without AI
credits, and never contains the secret. Choose the website's technology, add
the repository and your own instructions, or edit the text and save it. If the
configuration changes afterwards, the prompt is marked as outdated and your
text is kept until you regenerate it. Names, descriptions and addresses are
placed in data blocks so they are not read as instructions.

## Tests, status and activity

Self-tests run the real API code with the page's stored secret. They create no
order, customer, stock movement or shipment, notify nobody and send no real
conversion.

| Status | Meaning |
| --- | --- |
| Draft | Setup not finished |
| Awaiting connection | No signed request from the website yet |
| Testing | The website is connected, orders are off |
| Active | Orders are accepted |
| Paused | New orders are refused. Refunds and cancellations of existing orders still work |
| Error | The website's last request failed |
| Archived | Every request is refused. Orders and reports are kept |

Activity distinguishes *ERP self-test*, *Website request* (changes nothing) and
*Real activity*. It holds no request body or customer data and is deleted after
14 days.

**Performance** shows “—” when a value cannot be measured. Visits exist only
once the website calls `POST /events`.

## Pages connected before this feature

Integrations created in the Meta settings appear in the same list after
`npm run migrate` (also run at start-up). Their identifier, secret, product
keys, orders and the exact response of `/config` and `/orders` are unchanged.
They move to the new contract only when someone saves a change on them in
Landing pages.

## For developers

- `server/src/services/intake/intakeContract.js` is the single definition of
  the endpoints: router, documentation, OpenAPI, Postman and prompt read it.
  To add an endpoint, add it there and add its handler in
  `server/src/modules/landing/external/api.js`; a test compares the two.
- `intakePricing.js` holds the only price and delivery calculation.
- `shared/externalLanding.js` holds the options shared by server and client.
- The integration record (`MetaWorkspace.pages`) still owns the products,
  tracking profile, routing and secret. `LandingPage.external` owns the rest.
- Optional variable: `INTAKE_PUBLIC_ORIGIN`, when the API is published on
  another origin than `CLIENT_URL`.
- Tests: `server/test/externalLanding.test.js` (API and ERP),
  `server/test/externalLandingClient.test.js` (forms) and
  `npm run test:external-landing-browser` (full journey with a sample website
  in a separate process; needs `npm run build -w client`).

## Limits

- The original workspace (LogiX and Tamqo) only accepts those two brands, and
  its LogiX orders always need a delivery address. Another business, such as a
  subscription platform, connects its pages from its own organization.
- Shopify copies are limited to the original workspace, whose Shopify
  connection is defined by environment variables.
- Partial refunds change the amounts of the order, not its products.
- Orders are recorded in the page's currency. Rates of the agency and ERP
  reports are in DZD.

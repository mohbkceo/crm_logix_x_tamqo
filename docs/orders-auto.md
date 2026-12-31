# Orders (auto)

**Commercial → Orders (auto)** is the confirmation queue for orders that arrive from connected landing pages. The existing **Orders** section is unchanged and never shows an order until a person has confirmed it by phone.

## Lifecycle

1. The built-in landing page posts its checkout to `POST /lp/nfc-plaques/api/orders` (served by the ERP, same intake service). An [external landing page](external-landing-pages.md) sends a signed request to `POST /api/intake/v1/orders`. Orders already paid online (`/orders/sync`) never enter this queue. The ERP recalculates the price from its own catalog, then creates **one** canonical order with the next normal order number. The order is held (`confirmationHold`) with confirmation status **New**.
2. Telegram posts the order to the page's confirmation group, or to the business routing when no group is selected. The message buttons are Confirm, No answer, Callback and Cancel. Confirm and Cancel ask a second time before acting.
3. When Shopify is enabled for the page, the worker registers the order once in Shopify as a cash-on-delivery order with payment pending. It looks for the tag `logix-erp-<order number>` first, so a timeout never creates a second Shopify order. If Shopify fails, the ERP order stays and the failure is shown with a retry button.
4. Employees record contact outcomes: No answer, Callback, Unreachable and Wrong number. These change only the confirmation status, the attempt count and the history. They never touch stock, finance, Shopify or Meta.
5. **Confirm by phone** requires the employee to attest that they spoke to the customer. One transaction records the evidence, releases the hold, initializes production and moves the order to Confirmed in the operational **Orders** section, with the same reference. It also queues exactly one Meta event for the *Phone confirmed* milestone. By default that is **Purchase**, with `action_source=phone_call`, sent through the Conversions API. Repeating the action, including from two devices at once, returns the existing result.
6. **Cancelled** and **Duplicate** close the order without a Purchase. A duplicate keeps a link to the original order number.
7. Delivered and Returned in the normal shipment flow queue **OrderDelivered** and **OrderReturned** as separate events if the page's conversion rules enable them. They never send a second Purchase.

Self-confirmation statuses exist in the shared list, but they are disabled in the UI. No customer-side confirmation channel has been built.

## Permissions

| Permission | Allows |
| --- | --- |
| `autoOrders.view` | See the queue, statistics and details for the businesses the user can access |
| `autoOrders.outcome` | Record contact outcomes |
| `autoOrders.confirm` | Confirm by phone, cancel or mark as duplicate |
| `autoOrders.assign` | Assign an order to a confirmation employee |
| `meta.view` / `meta.manage` / `meta.rules` / `meta.events` | Meta Tracking areas, conversion rules and the event monitor. Meta delivery status and matching data appear in order details only with these permissions |
| `landingPages.manage` | Landing pages, intake secrets and Shopify retry |

LOGIX and TAMQO stay isolated: every query is restricted to the user's business access.

## Statistics

The figures use the selected period and filters. Each order is counted once.

- **Received**: landing orders created in the period. **Today** is always shown separately.
- **Confirmation rate**: confirmed ÷ (received − duplicates).
- **Cancelled**: cancelled before confirmation, plus confirmed orders cancelled later.
- **Delivery success**: delivered ÷ (delivered + returned). **Failed delivery** is measured over orders that were shipped.
- **Delivered in period** uses the date of the Delivered status, not the order date.
- **Confirmed value** is the sum of verified order values at confirmation.
- **Ad spend and ROAS** come from the Meta Marketing API for the profile's ad account in the same period. The card shows Not connected, No ad account, Unavailable or Currency mismatch instead of a number when it cannot be computed. ROAS uses confirmed value, not Meta-attributed value.

## Event delivery

Events are written to an outbox inside the same transaction as the confirmation, with a deterministic `event_id` (`logix-erp:<order id>:<event>`) and a unique index. The worker sends them with retries and backoff. The Event Monitor shows four stages: generated, queued, transmitted and accepted by Meta. Acceptance means Meta received the event. It does not mean an ad was credited.

The worker suppresses an event, and records the reason, in these cases:

- The visitor did not consent.
- The page had no tracking profile when the order arrived.
- The event is more than 6.5 days old, which keeps it inside Meta's 7-day window.
- The page has been moved to another dataset.

A suppressed event is never sent later. Historical orders are never replayed automatically. Hashed matching data (phone, name, IP, user agent, `fbp`, `fbc`) is kept for 30 days, then purged.

## Configuration

| Variable | Purpose |
| --- | --- |
| `DELIVERY_CREDENTIALS_ENCRYPTION_KEY` | Existing key. It also encrypts Conversions API tokens, intake secrets and the Marketing token |
| `SHOPIFY_STORE_DOMAIN`, `SHOPIFY_ADMIN_ACCESS_TOKEN` | Optional. Without them, the Shopify status shows *Not configured* and nothing is sent |
| `SHOPIFY_API_VERSION` | Default `2026-10` |
| `SHOPIFY_WEBHOOK_SECRET` | Verifies `POST /api/webhooks/shopify` (orders/updated, orders/paid, orders/cancelled). Payment and cancellation are recorded on the order. The ERP never writes back to Shopify from a webhook |
| `META_GRAPH_VERSION` | Default `v27.0`. Each profile can override it |

Run `npm run migrate` once after deploying, to create the new indexes.

## Rollout boundary

Before production, check the following:

- **Shopify's own Meta channel.** The Facebook & Instagram app in Shopify may send its own Purchase for orders created by the ERP. Check this in Events Manager with a development store. If it does, turn off that channel's Purchase for these orders, or use a dataset it does not send to.
- **Other Purchase producers.** The nfclogix funnel for logixdz.com Shopify checkouts is unchanged and separate. Do not point the same dataset at both funnels without deduplication.
- **Shopify API.** `draftOrderComplete(paymentPending: true)` is deprecated. Validate it on a development store with API `2026-10` before you enable Shopify for a live page.
- **Test mode first.** Profiles start in Test mode with a Test Event Code. Confirm a test order end to end in Events Manager → Test Events, then switch the profile to Production.

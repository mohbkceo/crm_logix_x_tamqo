import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { currentIsLegacy, withOrganization } from "../../core/tenancy/context.js";
import { LEGACY_ORGANIZATION_ID } from "../../core/tenancy/legacy.js";
import { Order, OrderEvent } from "../../models/index.js";

// Shopify Admin GraphQL. Configuration is server-side only.
export const shopifyConfig = () => ({
  domain: process.env.SHOPIFY_STORE_DOMAIN || "",
  token: process.env.SHOPIFY_ADMIN_ACCESS_TOKEN || "",
  version: process.env.SHOPIFY_API_VERSION || "2026-10",
  webhookSecret: process.env.SHOPIFY_WEBHOOK_SECRET || "",
});
export const shopifyConfigured = () => {
  const c = shopifyConfig();
  return /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(c.domain) && Boolean(c.token);
};
// The configured store belongs to the legacy workspace: the worker copies only
// its orders, so no other organization may queue one.
export const shopifyAvailable = () => shopifyConfigured() && currentIsLegacy();

const LOCK_MS = 2 * 60000;
const MAX_ATTEMPTS = 10;
export const erpTag = (order) => `logix-erp-${order.orderNumber}`;
const sanitize = (text) =>
  String(text || "")
    .replace(/shpat_[a-f0-9]+/gi, "[redacted]")
    .slice(0, 500);

export async function shopifyGraphql(query, variables) {
  const c = shopifyConfig();
  let response, payload;
  try {
    response = await fetch(`https://${c.domain}/admin/api/${c.version}/graphql.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": c.token },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(20000),
      redirect: "error",
    });
    payload = await response.json().catch(() => ({}));
  } catch (error) {
    // A timeout is ambiguous: the mutation may have been applied.
    throw Object.assign(new Error("Shopify could not be reached."), { transient: true, ambiguous: true, cause: error?.name });
  }
  if (!response.ok || payload.errors?.length) {
    throw Object.assign(
      new Error(sanitize(payload.errors?.[0]?.message || `Shopify returned HTTP ${response.status}`)),
      { transient: response.status === 429 || response.status >= 500 || /throttled/i.test(JSON.stringify(payload.errors || "")) },
    );
  }
  return payload.data;
}

const ORDER_FIELDS = "id name displayFinancialStatus cancelledAt currentTotalPriceSet { shopMoney { amount currencyCode } }";

// Finds an order or draft already created for this ERP order (by its unique
// tag) before any creation attempt, so an ambiguous timeout never results in
// a second Shopify order.
async function findExisting(order, gql) {
  const tag = erpTag(order);
  const data = await gql(
    `query Existing($q: String!) {
      orders(first: 2, query: $q) { nodes { ${ORDER_FIELDS} } }
      draftOrders(first: 2, query: $q) { nodes { id status order { ${ORDER_FIELDS} } } }
    }`,
    { q: `tag:'${tag}'` },
  );
  return {
    order: data.orders?.nodes?.[0] || data.draftOrders?.nodes?.find((d) => d.order)?.order || null,
    draft: data.draftOrders?.nodes?.find((d) => !d.order) || null,
  };
}

function draftInput(order, variants) {
  const [firstName, ...rest] = String(order.customer.name || "").trim().split(/\s+/);
  const attributes = [
    ["erp_order", order.orderNumber],
    ["landing_page", order.acquisition?.landingPageName],
    ...["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid"].map((key) => [
      key,
      order.acquisition?.consent ? order.acquisition?.attribution?.[key] : undefined,
    ]),
  ].filter(([, value]) => typeof value === "string" && value && value.length <= 250);
  return {
    lineItems: variants.map(({ variantId, quantity }) => ({
      variantId: `gid://shopify/ProductVariant/${variantId}`,
      quantity,
    })),
    tags: ["COD", "logix-erp", erpTag(order)],
    note: `ERP order ${order.orderNumber}. Cash on delivery, awaiting telephone confirmation in LogiX ERP.`,
    customAttributes: attributes.map(([key, value]) => ({ key, value })),
    shippingAddress: {
      firstName: firstName || "Client",
      lastName: rest.join(" ") || ".",
      address1: order.location.address,
      city: order.location.commune,
      province: order.location.wilayaName,
      countryCode: "DZ",
      phone: order.customer.normalizedPhone,
    },
    ...(order.deliveryCharged > 0
      ? {
          shippingLine: {
            title: order.delivery.type === "HOME" ? "Home delivery" : "Stop desk",
            priceWithCurrency: { amount: String(order.deliveryCharged), currencyCode: "DZD" },
          },
        }
      : {}),
  };
}

function linked(remote) {
  const money = remote.currentTotalPriceSet?.shopMoney;
  return {
    orderId: String(remote.id).replace("gid://shopify/Order/", ""),
    orderName: remote.name,
    financialStatus: remote.displayFinancialStatus,
    cancelledAt: remote.cancelledAt ? new Date(remote.cancelledAt) : undefined,
    totalPrice: money ? Number(money.amount) : undefined,
    currency: money?.currencyCode,
  };
}

// Creates the Shopify COD order for one ERP order: reconcile, create draft,
// complete it with payment pending. Never marks it paid, never fulfills it.
export async function syncOrderToShopify(order, { gql = shopifyGraphql } = {}) {
  const variants = order.shopify?.variantIds?.length
    ? order.items.map((item, index) => ({ variantId: order.shopify.variantIds[index], quantity: item.quantity }))
    : [];
  if (!variants.length || variants.some((v) => !/^\d{1,20}$/.test(v.variantId || "")))
    return { status: "NOT_MAPPED", lastError: "A Shopify variant is not mapped for every product." };
  const existing = await findExisting(order, gql);
  if (existing.order) return { status: "SYNCED", ...linked(existing.order) };
  let draftId = existing.draft?.id;
  if (!draftId) {
    const created = await gql(
      `mutation Create($input: DraftOrderInput!) {
        draftOrderCreate(input: $input) { draftOrder { id } userErrors { field message } }
      }`,
      { input: draftInput(order, variants) },
    );
    const errors = created.draftOrderCreate?.userErrors || [];
    if (errors.length) throw Object.assign(new Error(sanitize(errors[0].message)), { transient: false });
    draftId = created.draftOrderCreate?.draftOrder?.id;
  }
  // paymentPending keeps the COD order unpaid (financial status PENDING).
  const completed = await gql(
    `mutation Complete($id: ID!) {
      draftOrderComplete(id: $id, paymentPending: true) {
        draftOrder { id order { ${ORDER_FIELDS} } }
        userErrors { field message }
      }
    }`,
    { id: draftId },
  );
  const errors = completed.draftOrderComplete?.userErrors || [];
  if (errors.length) throw Object.assign(new Error(sanitize(errors[0].message)), { transient: true });
  const remote = completed.draftOrderComplete?.draftOrder?.order;
  if (!remote) throw Object.assign(new Error("Shopify did not return the completed order."), { transient: true, ambiguous: true });
  // COD must stay unpaid. Anything else is linked (never recreated) but flagged.
  if (remote.displayFinancialStatus !== "PENDING")
    return { status: "SYNCED", draftOrderId: draftId, ...linked(remote), lastError: `Unexpected Shopify financial status ${remote.displayFinancialStatus}.` };
  return { status: "SYNCED", draftOrderId: draftId, ...linked(remote) };
}

export async function claimShopifyOrder(now = new Date()) {
  const lockToken = randomUUID();
  return Order.findOneAndUpdate(
    {
      "shopify.status": { $in: ["PENDING", "IN_PROGRESS"] },
      "shopify.nextAttemptAt": { $lte: now },
      $or: [{ "shopify.lockUntil": null }, { "shopify.lockUntil": { $lte: now } }],
      deletedAt: { $exists: false },
    },
    {
      $set: { "shopify.status": "IN_PROGRESS", "shopify.lockUntil": new Date(+now + LOCK_MS), "shopify.lockToken": lockToken },
      $inc: { "shopify.attempts": 1 },
    },
    { new: true, sort: { "shopify.nextAttemptAt": 1 } },
  );
}

const backoff = (attempts) => new Date(Date.now() + Math.min(3600000, 30000 * 2 ** Math.max(0, attempts - 1)));

export async function processShopifyOrder(order, options = {}) {
  const fence = { _id: order._id, "shopify.lockToken": order.shopify.lockToken };
  let values;
  try {
    values = await syncOrderToShopify(order, options);
  } catch (error) {
    const retry = error.transient !== false && order.shopify.attempts < MAX_ATTEMPTS;
    values = {
      status: retry ? "PENDING" : "FAILED",
      nextAttemptAt: backoff(order.shopify.attempts),
      lastError: sanitize(error.message),
    };
  }
  const $set = Object.fromEntries(
    Object.entries({ ...values, ...(values.status === "SYNCED" ? { lastSyncedAt: new Date() } : {}) })
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => [`shopify.${k}`, v]),
  );
  if (values.status === "SYNCED" && !values.lastError) $set["shopify.lastError"] = "";
  const result = await Order.updateOne(fence, { $set, $unset: { "shopify.lockUntil": 1, "shopify.lockToken": 1 } });
  if (result.matchedCount && ["SYNCED", "FAILED", "NOT_MAPPED"].includes(values.status))
    await OrderEvent.create({
      orderId: order._id,
      kind: "INTEGRATION",
      type: `SHOPIFY_${values.status}`,
      actor: { name: "Shopify sync" },
      source: "SHOPIFY",
      message: values.status === "SYNCED" ? `Shopify order ${values.orderName} linked` : `Shopify synchronization: ${values.lastError}`,
    }).catch(() => {});
  return values;
}

// The Shopify store configured through environment variables is the legacy
// workspace's connection: only that workspace's orders are ever claimed, so
// no other organization's order can be created in its store.
export async function runShopifyBatch({ limit = 5 } = {}) {
  return withOrganization(LEGACY_ORGANIZATION_ID, () => runLegacyShopifyBatch({ limit }));
}

async function runLegacyShopifyBatch({ limit }) {
  if (!shopifyConfigured()) return 0;
  let processed = 0;
  for (; processed < limit; processed++) {
    const order = await claimShopifyOrder();
    if (!order) break;
    await processShopifyOrder(order);
  }
  return processed;
}

export async function retryShopify(orderId) {
  return Order.findOneAndUpdate(
    { _id: orderId, "shopify.status": { $in: ["FAILED", "NOT_MAPPED", "NOT_CONFIGURED"] } },
    { $set: { "shopify.status": "PENDING", "shopify.nextAttemptAt": new Date(), "shopify.attempts": 0, "shopify.lastError": "" } },
    { new: true },
  );
}

// Webhook authentication: HMAC-SHA256 of the raw body with the app secret.
export function verifyShopifyWebhook(raw, header, secret = shopifyConfig().webhookSecret) {
  if (!secret || !header || !Buffer.isBuffer(raw)) return false;
  const expected = createHmac("sha256", secret).update(raw).digest();
  const given = Buffer.from(String(header), "base64");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

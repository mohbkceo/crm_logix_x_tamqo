import { before, after, beforeEach, test, mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import supertest from "supertest";
import { MongoMemoryReplSet } from "mongodb-memory-server";

process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY = "cd".repeat(32);
process.env.SHOPIFY_STORE_DOMAIN = "logix-test.myshopify.com";
process.env.SHOPIFY_ADMIN_ACCESS_TOKEN = "shpat_" + "0".repeat(32);
process.env.SHOPIFY_WEBHOOK_SECRET = "shopify-webhook-secret";

const { app } = await import("../src/app.js");
const { seed } = await import("../src/seed.js");
const { Order, OrderEvent, LogixProduct, OrderSource, Wilaya, Shipment } = await import("../src/models/index.js");
const { DeliveryAgency, DeliveryRate } = await import("../src/models/delivery.js");
const { MetaEvent, MetaWorkspace, MetaSecret, ShopifyWebhookDelivery } = await import("../src/models/meta.js");
const { NotificationOutbox, TelegramSetting } = await import("../src/models/telegram.js");
const { User } = await import("../src/models/security.js");
const { P } = await import("../src/authorization.js");
const { signIntake } = await import("../src/services/intake/intakeService.js");
const { transition } = await import("../src/services/orderService.js");
const { runMetaBatch } = await import("../src/services/meta/metaEvents.js");
const { runShopifyBatch } = await import("../src/services/shopify/shopifySync.js");
const { executeAction } = await import("../src/services/notifications/telegram/telegramOrderActions.js");
const { validateConversionRules } = await import("../../shared/confirmation.js");
const { createHmac } = await import("node:crypto");

let replica, admin, agent, caller, viewer, product, page, secret, workspaceBase;

async function employee(name, permissions, extra = {}) {
  const password = "auto-orders-test-password";
  const user = await User.create({
    name,
    email: `${name}@auto.invalid`,
    passwordHash: await bcrypt.hash(password, 4),
    permissions,
    businessAccess: ["LOGIX"],
    ...extra,
  });
  const api = supertest.agent(app);
  assert.equal((await api.post("/api/auth/login").send({ email: user.email, password })).status, 200);
  return { user, api };
}

const PATH = "/api/intake/v1";
function signed(method, path, body, { key = secret, pageId = page._id, timestamp = Math.floor(Date.now() / 1000) } = {}) {
  const raw = body === undefined ? "" : JSON.stringify(body);
  const req = supertest(app)[method.toLowerCase()](PATH + path)
    .set("X-Logix-Page", String(pageId))
    .set("X-Logix-Timestamp", String(timestamp))
    .set("X-Logix-Signature", signIntake(key, { timestamp, method, path: PATH + path, body: raw }));
  return body === undefined ? req : req.set("Content-Type", "application/json").send(raw);
}
const submission = (overrides = {}) => ({
  items: [{ key: "plaque:standard", quantity: 2 }],
  customer: { name: "Hind Chemirik", phone: "0550 12 34 56", shop: "Café Test" },
  shipping: { wilayaCode: "16", commune: "Alger Centre", method: "home" },
  notes: "",
  expected: { items: 5800 },
  consent: true,
  attribution: { utm_source: "facebook", utm_campaign: "plaques-dec", fbclid: "IwAR123", fbp: "fb.1.1700000000000.123456", campaign_id: "120200000001" },
  client: { ip: "41.100.1.2", userAgent: "Mozilla/5.0 test" },
  ...overrides,
});
const submit = (body = submission(), key = randomUUID()) =>
  signed("POST", "/orders", body).set("Idempotency-Key", key);

before(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  await mongoose.connect(replica.getUri("auto_orders_tests"));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  await seed();
  const wilaya = await Wilaya.findOne({ agencyId: "16" });
  [product] = await LogixProduct.create([{ name: "Plaque NFC", price: 2900 }]);
  await OrderSource.create({ name: "Landing page", isDefault: true });
  const agency = await DeliveryAgency.create({
    name: "ABEX (manual in tests)", code: "ABEX", businesses: ["LOGIX"], integrationType: "MANUAL", apiProvider: "MANUAL",
  });
  await DeliveryRate.create({ agencyId: agency._id, wilayaId: wilaya._id, homePrice: 600, deskPrice: 400 });
  admin = await employee("admin", [], { role: "SUPER_ADMIN", businessAccess: ["LOGIX", "TAMQO"] });
  agent = await employee("agent", [P.autoOrders.view, P.autoOrders.outcome, P.autoOrders.confirm, P.orders.viewAll]);
  caller = await employee("caller", [P.autoOrders.view, P.autoOrders.outcome]);
  viewer = await employee("viewer", [P.orders.viewAll, P.orders.confirm, P.orders.createShipment]);
  await TelegramSetting.create({
    _id: "telegram", enabled: true,
    destinations: [{ name: "Confirmation team", chatId: "-100123", businessTypes: ["LOGIX_ONLY"] }],
  });

  workspaceBase = "/api/settings/meta/LOGIX";
  let state = (await admin.api.get(workspaceBase).expect(200)).body;
  state = (await admin.api.put(workspaceBase + "/profiles/new").send({
    revision: state.revision, name: "Plaques dataset", pixelId: "111222333", serverEnabled: true, mode: "TEST", testEventCode: "TEST123",
  }).expect(200)).body;
  const profileId = state.profiles[0]._id;
  state = (await admin.api.put(`${workspaceBase}/profiles/${profileId}/token`).send({ revision: state.revision, token: "EAAtesttoken" + "x".repeat(30) }).expect(200)).body;
  assert(!JSON.stringify(state).includes("EAAtesttoken"));
  state = (await admin.api.put(workspaceBase + "/pages/new").send({
    revision: state.revision, name: "LogiX NFC", url: "https://nfc.example.test/", enabled: true, events: ["PageView", "Lead"], profileId,
    intakeEnabled: true, landingVersion: "v1", shopifyEnabled: true,
    products: [
      { key: "plaque:standard", label: "Plaque NFC · Standard", catalogItemId: String(product._id), unitPrice: 2900, shopifyVariantId: "4455" },
      { key: "plaque:custom", label: "Plaque NFC · Custom", catalogItemId: String(product._id), unitPrice: 3200, shopifyVariantId: "" },
    ],
  }).expect(200)).body;
  const issued = (await admin.api.post(`${workspaceBase}/pages/${state.pages[0]._id}/secret`).send({ revision: state.revision }).expect(200)).body;
  page = issued.pages[0];
  secret = issued.issued.secret;
  assert(!JSON.stringify(await MetaSecret.find().lean()).includes(secret));
}, { timeout: 300000 });

after(async () => {
  mock.restoreAll();
  await mongoose.disconnect();
  await replica?.stop();
});

beforeEach(async () => {
  mock.restoreAll();
  for (const Model of [Order, OrderEvent, MetaEvent, NotificationOutbox, Shipment, ShopifyWebhookDelivery]) await Model.deleteMany({});
});

test("intake authenticates the page server, never a browser", async () => {
  await supertest(app).post(PATH + "/orders").set("Content-Type", "application/json").send(submission()).expect(401);
  await signed("POST", "/orders", submission(), { key: "lpk_wrong" }).set("Idempotency-Key", randomUUID()).expect(401);
  await signed("POST", "/orders", submission(), { timestamp: Math.floor(Date.now() / 1000) - 3600 }).set("Idempotency-Key", randomUUID()).expect(401);
  const config = (await signed("GET", "/config").expect(200)).body;
  assert.deepEqual(config.pixel, { pixelId: "111222333", events: ["PageView", "Lead"], consentRequired: true });
  assert(!JSON.stringify(config).includes("EAAtesttoken"));
  await supertest(app).get("/api/auto-orders").expect(401);
  await viewer.api.get("/api/auto-orders").expect(403);
});

test("one submission creates one held canonical order, zero Purchase events and one Telegram job", async () => {
  const key = randomUUID();
  const first = await submit(submission(), key).expect(201);
  assert.match(first.body.reference, /^ORD-\d{4}-\d{6}$/);
  assert.equal(first.body.total, 5800 + 600);
  const replay = await submit(submission(), key).expect(200);
  assert.equal(replay.body.reference, first.body.reference);
  await submit(submission({ notes: "changed" }), key).expect(409);
  assert.equal(await Order.countDocuments(), 1);

  const order = await Order.findOne().lean();
  assert.equal(order.status, "NEW");
  assert.equal(order.confirmationHold, true);
  assert.equal(order.confirmation.status, "NEW");
  assert.equal(order.tracking, undefined, "no production stage before confirmation");
  assert.equal(await Shipment.countDocuments(), 0, "no courier parcel before confirmation");
  assert.equal(order.payment.method, "COD");
  assert.equal(order.acquisition.tracking.datasetId, "111222333");
  assert.equal(order.acquisition.attribution.utm_campaign, "plaques-dec");
  assert.match(order.acquisition.matching.ph, /^[a-f0-9]{64}$/);
  assert(!JSON.stringify(order.acquisition).includes("0550"), "raw phone is not stored in the conversion snapshot");
  assert.equal(order.shopify.status, "PENDING");
  assert.equal(await MetaEvent.countDocuments(), 0);
  assert.equal(await NotificationOutbox.countDocuments({ eventType: "AUTO_ORDER_RECEIVED" }), 1);

  // Not in the operational Orders section, visible in Orders (auto).
  assert.equal((await viewer.api.get("/api/orders").expect(200)).body.total, 0);
  const auto = (await agent.api.get("/api/auto-orders").expect(200)).body;
  assert.equal(auto.total, 1);
  assert.equal(auto.items[0].orderNumber, first.body.reference);
});

test("intake validates prices, products and phones on the server", async () => {
  const price = await submit(submission({ expected: { items: 100 } })).expect(409);
  assert.equal(price.body.code, "INTAKE_PRICE");
  assert.equal(price.body.quote.items, 5800);
  await submit(submission({ items: [{ key: "unknown", quantity: 1 }] })).expect(422);
  const phone = await submit(submission({ customer: { name: "Test", phone: "123" } })).expect(422);
  assert.equal(phone.body.errors.phone, "phone");
  assert.equal(await Order.countDocuments(), 0);
});

test("contact outcomes never trigger production, courier, payment or Purchase", async () => {
  await submit().expect(201);
  let order = await Order.findOne();
  for (const status of ["NO_ANSWER", "CALLBACK", "UNREACHABLE", "WRONG_NUMBER"]) {
    const body = { status, revision: order.revision, ...(status === "CALLBACK" ? { callbackAt: new Date(Date.now() + 3600000).toISOString() } : {}) };
    await caller.api.post(`/api/auto-orders/${order._id}/outcome`).send(body).expect(200);
    order = await Order.findById(order._id);
    assert.equal(order.confirmation.status, status);
    assert.equal(order.status, "NEW");
    assert.equal(order.confirmationHold, true);
    assert.equal(order.tracking, undefined);
  }
  assert.equal(order.confirmation.attempts, 4);
  assert.equal(await MetaEvent.countDocuments(), 0);
  // Stale revision is rejected; caller cannot confirm or cancel.
  await caller.api.post(`/api/auto-orders/${order._id}/outcome`).send({ status: "NO_ANSWER", revision: 0 }).expect(409);
  await caller.api.post(`/api/auto-orders/${order._id}/confirm`).send({ attested: true }).expect(403);
  // The generic CONFIRMED status and courier actions are refused while held.
  await viewer.api.post(`/api/orders/${order._id}/confirm`).expect(409);
  await viewer.api.post(`/api/orders/${order._id}/shipment`).expect(409);
  assert.equal(await Shipment.countDocuments(), 0);
});

test("telephone confirmation releases the same order and queues exactly one Purchase", async () => {
  const created = (await submit().expect(201)).body;
  const order = await Order.findOne();
  await agent.api.post(`/api/auto-orders/${order._id}/confirm`).send({ revision: order.revision }).expect(400);
  const result = (await agent.api.post(`/api/auto-orders/${order._id}/confirm`)
    .send({ attested: true, note: "Customer confirmed", revision: order.revision }).expect(200)).body;
  assert.equal(result.alreadyConfirmed, false);
  const confirmed = await Order.findById(order._id).lean();
  assert.equal(confirmed.orderNumber, created.reference);
  assert.equal(confirmed.status, "CONFIRMED");
  assert.equal(confirmed.confirmationHold, false);
  assert.equal(confirmed.confirmation.method, "PHONE");
  assert.equal(confirmed.confirmation.confirmedBy.name, "agent");
  assert.equal(confirmed.confirmation.verifiedValue, 6400);
  assert.equal(confirmed.tracking.stage, "PREPARING");
  assert.equal(confirmed.payment.amountCollected, 0, "confirmation is not payment");
  assert.equal(await Order.countDocuments(), 1);

  const events = await MetaEvent.find().lean();
  assert.equal(events.length, 1);
  assert.equal(events[0].eventName, "Purchase");
  assert.equal(events[0].payload.action_source, "phone_call");
  assert.equal(events[0].payload.custom_data.value, 6400);
  assert.equal(events[0].payload.custom_data.currency, "DZD");
  assert.equal(events[0].datasetId, "111222333");
  assert.equal(events[0].payload.event_time, Math.floor(new Date(confirmed.confirmation.confirmedAt) / 1000));

  // Now in the operational Orders section; still in Orders (auto) history.
  const operational = (await viewer.api.get("/api/orders").expect(200)).body;
  assert.equal(operational.items[0].orderNumber, created.reference);
  assert.equal((await agent.api.get("/api/auto-orders?queue=pending").expect(200)).body.total, 0);
  assert.equal((await agent.api.get("/api/auto-orders?queue=closed").expect(200)).body.total, 1);

  const again = (await agent.api.post(`/api/auto-orders/${order._id}/confirm`).send({ attested: true }).expect(200)).body;
  assert.equal(again.alreadyConfirmed, true);
  assert.equal(await MetaEvent.countDocuments(), 1);
  // No second notification when it enters the operational section.
  assert.equal(await NotificationOutbox.countDocuments(), 1);
});

test("concurrent confirmations produce one confirmation and one Purchase", async () => {
  await submit().expect(201);
  const order = await Order.findOne();
  const responses = await Promise.all(
    Array.from({ length: 5 }, () => agent.api.post(`/api/auto-orders/${order._id}/confirm`).send({ attested: true })),
  );
  assert(responses.every((r) => r.status === 200), JSON.stringify(responses.map((r) => r.body)));
  assert.equal(responses.filter((r) => r.body.alreadyConfirmed === false).length, 1);
  const saved = await Order.findById(order._id).lean();
  assert.equal(saved.statusHistory.filter((h) => h.status === "CONFIRMED").length, 1);
  assert.equal(saved.confirmation.history.filter((h) => h.status === "CONFIRMED").length, 1);
  assert.equal(await MetaEvent.countDocuments({ eventName: "Purchase" }), 1);
});

test("cancelled and duplicate orders never produce Purchase or enter operations", async () => {
  await submit().expect(201);
  await submit(submission({ customer: { name: "Moh Bk", phone: "0661000000" } })).expect(201);
  const [first, second] = await Order.find().sort({ createdAt: 1 });
  await caller.api.post(`/api/auto-orders/${first._id}/outcome`).send({ status: "CANCELLED" }).expect(403);
  await agent.api.post(`/api/auto-orders/${first._id}/outcome`).send({ status: "CANCELLED", note: "Changed mind" }).expect(200);
  await agent.api.post(`/api/auto-orders/${second._id}/outcome`).send({ status: "DUPLICATE", duplicateOf: first.orderNumber }).expect(200);
  const [a, b] = await Promise.all([Order.findById(first._id).lean(), Order.findById(second._id).lean()]);
  assert.equal(a.confirmation.status, "CANCELLED");
  assert.equal(a.status, "CANCELLED");
  assert.equal(b.confirmation.status, "DUPLICATE");
  assert.equal(b.confirmation.duplicateOfNumber, first.orderNumber);
  assert(a.confirmationHold && b.confirmationHold);
  await agent.api.post(`/api/auto-orders/${first._id}/confirm`).send({ attested: true }).expect(409);
  assert.equal(await MetaEvent.countDocuments(), 0);
  assert.equal((await viewer.api.get("/api/orders").expect(200)).body.total, 0);
});

test("consent denial keeps checkout working but suppresses tracking data and events", async () => {
  await submit(submission({ consent: false })).expect(201);
  const order = await Order.findOne().lean();
  assert.equal(order.acquisition.consent, false);
  assert.equal(order.acquisition.matching, undefined);
  assert.equal(Object.keys(order.acquisition.attribution || {}).length, 0);
  await agent.api.post(`/api/auto-orders/${order._id}/confirm`).send({ attested: true }).expect(200);
  const [event] = await MetaEvent.find().lean();
  assert.equal(event.state, "SUPPRESSED");
  assert.equal(event.suppressedReason, "NO_MARKETING_CONSENT");
  assert.equal(event.payload, undefined);
});

test("CAPI delivery: accepted with test code; Meta failure never blocks the order", async () => {
  await submit().expect(201);
  const order = await Order.findOne();
  await agent.api.post(`/api/auto-orders/${order._id}/confirm`).send({ attested: true }).expect(200);
  const posted = [];
  mock.method(globalThis, "fetch", async (url, options) => {
    posted.push({ url: String(url), body: new URLSearchParams(options.body) });
    return posted.length === 1
      ? Response.json({ error: { message: "Service unavailable access_token=EAAsecret" } }, { status: 503 })
      : Response.json({ events_received: 1, fbtrace_id: "trace" });
  });
  await runMetaBatch();
  let event = await MetaEvent.findOne().lean();
  assert.equal(event.state, "PENDING");
  assert(!event.lastError.includes("EAAsecret"), "token redacted from errors");
  assert.equal((await Order.findById(order._id)).status, "CONFIRMED");
  await MetaEvent.updateOne({ _id: event._id }, { $set: { nextAttemptAt: new Date(0) } });
  await runMetaBatch();
  event = await MetaEvent.findOne().lean();
  assert.equal(event.state, "ACCEPTED");
  assert.equal(posted.length, 2);
  assert.match(posted[1].url, /graph\.facebook\.com\/v27\.0\/111222333\/events$/);
  assert.equal(posted[1].body.get("test_event_code"), "TEST123");
  const sentEvent = JSON.parse(posted[1].body.get("data"))[0];
  assert.equal(sentEvent.event_name, "Purchase");
  assert.equal(sentEvent.event_id, event.eventId);
  // Accepted events are never retried by an administrator.
  await admin.api.post(`${workspaceBase}/events/${event._id}/retry`).expect(409);
  const monitor = (await admin.api.get(workspaceBase + "/events?state=ACCEPTED").expect(200)).body;
  assert.equal(monitor.total, 1);
  assert.equal(monitor.items[0].payload?.user_data, undefined, "matching data hidden from the monitor");
});

test("delivery and return are independent events and never another Purchase; manual orders emit nothing", async () => {
  await submit().expect(201);
  const order = await Order.findOne();
  await agent.api.post(`/api/auto-orders/${order._id}/confirm`).send({ attested: true }).expect(200);
  await transition(order._id, "DELIVERED", "courier");
  const names = (await MetaEvent.find().lean()).map((e) => e.eventName).sort();
  assert.deepEqual(names, ["OrderDelivered", "Purchase"]);
  await transition(order._id, "DELIVERED", "courier");
  assert.equal(await MetaEvent.countDocuments(), 2);

  // A manual order passing through the same transitions emits no event.
  const wilaya = await Wilaya.findOne({ agencyId: "16" });
  const manual = await admin.api.post("/api/orders").send({
    customer: { name: "Manual Client", phoneA: "0770000000" },
    location: { wilayaId: String(wilaya._id), commune: "Bab Ezzouar", address: "Rue 1" },
    items: [{ business: "LOGIX", catalogItemId: String(product._id), quantity: 1 }],
    delivery: { type: "HOME" },
    payment: { method: "COD" },
  }).expect(201);
  await admin.api.post(`/api/orders/${manual.body._id}/confirm`).expect(200);
  await transition(manual.body._id, "DELIVERED", "courier");
  assert.equal(await MetaEvent.countDocuments(), 2);
});

test("statistics count each order once, by documented rules", async () => {
  for (let i = 0; i < 4; i++) await submit(submission({ customer: { name: `Client ${i}`, phone: `066100000${i}` } })).expect(201);
  const orders = await Order.find().sort({ createdAt: 1 });
  await agent.api.post(`/api/auto-orders/${orders[0]._id}/confirm`).send({ attested: true }).expect(200);
  await agent.api.post(`/api/auto-orders/${orders[1]._id}/confirm`).send({ attested: true }).expect(200);
  await agent.api.post(`/api/auto-orders/${orders[2]._id}/outcome`).send({ status: "DUPLICATE" }).expect(200);
  await transition(orders[0]._id, "DELIVERED", "courier");
  const stats = (await agent.api.get("/api/auto-orders/stats?period=today").expect(200)).body;
  assert.equal(stats.received, 4);
  assert.equal(stats.today, 4);
  assert.equal(stats.confirmed, 2);
  assert.equal(stats.confirmationRate, 66.7); // 2 of 3 non-duplicates
  assert.equal(stats.duplicates, 1);
  assert.equal(stats.pending, 1);
  assert.equal(stats.shippedCohort, 1);
  assert.equal(stats.deliverySuccessRate, 100);
  assert.equal(stats.deliveredInPeriod, 1);
  assert.equal(stats.confirmedValue, 2 * 6400);
  assert.equal(stats.meta.state, "HIDDEN");
  const adminStats = (await admin.api.get("/api/auto-orders/stats?period=all").expect(200)).body;
  assert.equal(adminStats.meta.state, "NOT_CONNECTED", "no fake ROAS without ad-spend access");
});

test("Shopify COD order is created once, reconciled after an ambiguous timeout, and untouched by confirmation", async () => {
  await submit().expect(201);
  const order = await Order.findOne();
  const calls = [];
  let completeAttempts = 0;
  const remote = { id: "gid://shopify/Order/9001", name: "#1303", displayFinancialStatus: "PENDING", cancelledAt: null,
    currentTotalPriceSet: { shopMoney: { amount: "6400.0", currencyCode: "DZD" } } };
  let created = false;
  mock.method(globalThis, "fetch", async (url, options) => {
    const { query, variables } = JSON.parse(options.body);
    const op = /query Existing/.test(query) ? "existing" : /draftOrderCreate/.test(query) ? "create" : "complete";
    calls.push(op);
    assert.equal(options.headers["X-Shopify-Access-Token"], process.env.SHOPIFY_ADMIN_ACCESS_TOKEN);
    assert.match(String(url), /\/admin\/api\/2026-10\/graphql\.json$/);
    if (op === "existing")
      return Response.json({ data: {
        orders: { nodes: created && completeAttempts > 0 ? [remote] : [] },
        draftOrders: { nodes: created && !completeAttempts ? [{ id: "gid://shopify/DraftOrder/1", status: "OPEN", order: null }] : [] },
      } });
    if (op === "create") {
      created = true;
      assert(variables.input.tags.includes(`logix-erp-${order.orderNumber}`));
      assert.equal(variables.input.lineItems[0].variantId, "gid://shopify/ProductVariant/4455");
      return Response.json({ data: { draftOrderCreate: { draftOrder: { id: "gid://shopify/DraftOrder/1" }, userErrors: [] } } });
    }
    completeAttempts++;
    assert.match(query, /paymentPending: true/);
    throw new TypeError("socket hang up"); // ambiguous: Shopify completed it
  });
  await runShopifyBatch();
  let saved = await Order.findById(order._id).lean();
  assert.equal(saved.shopify.status, "PENDING");
  await Order.updateOne({ _id: order._id }, { $set: { "shopify.nextAttemptAt": new Date(0) } });
  await runShopifyBatch();
  saved = await Order.findById(order._id).lean();
  assert.equal(saved.shopify.status, "SYNCED");
  assert.equal(saved.shopify.orderId, "9001");
  assert.equal(saved.shopify.financialStatus, "PENDING");
  assert.deepEqual(calls, ["existing", "create", "complete", "existing"], "reconciled instead of recreating");

  await agent.api.post(`/api/auto-orders/${order._id}/confirm`).send({ attested: true }).expect(200);
  await runShopifyBatch();
  assert.equal(calls.length, 4, "confirmation never writes to Shopify");

  // Webhooks: authenticated, idempotent, no write-back.
  const body = JSON.stringify({ id: 9001, financial_status: "pending", cancelled_at: null });
  const hmac = createHmac("sha256", process.env.SHOPIFY_WEBHOOK_SECRET).update(body).digest("base64");
  const hook = (sig) => supertest(app).post("/api/webhooks/shopify").set("Content-Type", "application/json")
    .set("X-Shopify-Topic", "orders/updated").set("X-Shopify-Webhook-Id", "wh-1").set("X-Shopify-Hmac-SHA256", sig).send(body);
  await hook("invalid").expect(401);
  await hook(hmac).expect(200);
  assert.equal((await hook(hmac).expect(200)).body.duplicate, true);
  assert.equal(calls.length, 4);
});

test("Shopify unavailability keeps the ERP order; unmapped variants are reported", async () => {
  mock.method(globalThis, "fetch", async () => Response.json({ errors: [{ message: "Internal" }] }, { status: 500 }));
  await submit().expect(201);
  await submit(submission({ items: [{ key: "plaque:custom", quantity: 1 }], expected: { items: 3200 } })).expect(201);
  await runShopifyBatch();
  const [mapped, unmapped] = await Order.find().sort({ createdAt: 1 }).lean();
  assert.equal(mapped.shopify.status, "PENDING");
  assert.match(mapped.shopify.lastError, /Internal/);
  assert.equal(unmapped.shopify.status, "NOT_MAPPED");
  assert.equal(await Order.countDocuments(), 2);
});

test("Telegram actions call the same confirmation service with the linked employee", async () => {
  await submit().expect(201);
  const order = await Order.findOne();
  await assert.rejects(executeAction(caller.user, String(order._id), order.revision, "AY"), /not available/);
  await executeAction(caller.user, String(order._id), order.revision, "AN");
  const after = await Order.findById(order._id);
  assert.equal(after.confirmation.status, "NO_ANSWER");
  assert.equal(after.confirmation.history.at(-1).via, "TELEGRAM");
  await executeAction(agent.user, String(order._id), after.revision, "AY");
  const confirmed = await Order.findById(order._id).lean();
  assert.equal(confirmed.confirmation.confirmedVia, "TELEGRAM");
  assert.equal(await MetaEvent.countDocuments({ eventName: "Purchase" }), 1);
});

test("conversion rules keep Purchase on telephone confirmation only", async () => {
  assert.match(validateConversionRules([{ milestone: "DELIVERED", eventName: "Purchase", enabled: true }]), /cannot be sent/);
  assert.equal(validateConversionRules([{ milestone: "PHONE_CONFIRMED", eventName: "Purchase", enabled: true }]), null);
  const state = (await admin.api.get(workspaceBase).expect(200)).body;
  await admin.api.put(`${workspaceBase}/pages/${page._id}/rules`).send({
    revision: state.revision, rules: [{ milestone: "RETURNED", eventName: "Purchase", enabled: true }],
  }).expect(400);
  // A rule change never reroutes or rewrites an order already received.
  await submit().expect(201);
  await admin.api.put(`${workspaceBase}/pages/${page._id}/rules`).send({
    revision: state.revision, rules: [{ milestone: "PHONE_CONFIRMED", eventName: "Purchase", enabled: false }],
  }).expect(200);
  const order = await Order.findOne();
  await agent.api.post(`/api/auto-orders/${order._id}/confirm`).send({ attested: true }).expect(200);
  assert.equal(await MetaEvent.countDocuments({ eventName: "Purchase" }), 1);
  const restored = (await admin.api.get(workspaceBase).expect(200)).body;
  await admin.api.put(`${workspaceBase}/pages/${page._id}/rules`).send({
    revision: restored.revision, rules: [{ milestone: "PHONE_CONFIRMED", eventName: "Purchase", enabled: true }],
  }).expect(200);
  assert(await MetaWorkspace.exists({ "pages._id": page._id }));
});

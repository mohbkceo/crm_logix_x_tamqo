import { before, after, beforeEach, test, mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import supertest from "supertest";
import { MongoMemoryReplSet } from "mongodb-memory-server";

process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY = "ef".repeat(32);
process.env.LANDING_PUBLIC_ORIGIN = "https://shop.logix.test";
delete process.env.SHOPIFY_STORE_DOMAIN;

const { app } = await import("../src/app.js");
const { seed } = await import("../src/seed.js");
const { Order, LogixProduct, OrderSource, Wilaya } = await import("../src/models/index.js");
const { DeliveryAgency, DeliveryRate } = await import("../src/models/delivery.js");
const { MetaEvent, MetaWorkspace } = await import("../src/models/meta.js");
const { NotificationOutbox, TelegramSetting } = await import("../src/models/telegram.js");
const { User } = await import("../src/models/security.js");
const { P } = await import("../src/authorization.js");
const { ensureBuiltinPages, signAssignment, verifyAssignment } = await import("../src/services/landing/builtinPages.js");
const { runMetaBatch } = await import("../src/services/meta/metaEvents.js");

const LP = "/lp/nfc-plaques";
const base = "/api/settings/meta/LOGIX";
let replica, admin, agent, standard, custom, stand, profileA, profileB, pageId;

async function employee(name, permissions, extra = {}) {
  const password = "landing-test-password";
  const user = await User.create({
    name, email: `${name}@landing.invalid`, passwordHash: await bcrypt.hash(password, 4),
    permissions, businessAccess: ["LOGIX"], ...extra,
  });
  const api = supertest.agent(app);
  assert.equal((await api.post("/api/auth/login").send({ email: user.email, password })).status, 200);
  return { user, api };
}
const state = async () => (await admin.api.get(base).expect(200)).body;
const builtin = (s) => s.pages.find((p) => p.builtinKey === "nfc-plaques");
// savePage(changes).expect(status), like a supertest request.
function savePage(changes) {
  return {
    async expect(status) {
      const s = await state();
      const page = builtin(s);
      const fields = ["name", "url", "profileId", "events", "enabled", "intakeEnabled", "landingVersion", "sourceId", "products", "telegramDestinationIds", "shopifyEnabled"];
      return admin.api.put(`${base}/pages/${page._id}`)
        .send({ ...Object.fromEntries(fields.map((f) => [f, page[f] ?? null])), landingVersion: page.landingVersion || "", ...changes, revision: s.revision })
        .expect(status);
    },
  };
}
const checkout = (overrides = {}) => ({
  product: "plaque", design: "standard", quantity: 2, name: "Amine Test", phone: "0550 12 34 56",
  wilaya: "16", commune: "", method: "home", shop: "Café Test", notes: "",
  expected: { unit: 2900, items: 5800, shipping: 600, total: 6400 },
  consent: true,
  attribution: { utm_source: "facebook", utm_campaign: "plaques", fbp: "fb.1.1700000000000.123456" },
  ...overrides,
});
let algiersCommune;
const order = (body = checkout(), key = randomUUID()) =>
  supertest(app).post(`${LP}/api/orders`).set("Idempotency-Key", key).send({ ...body, commune: body.commune || algiersCommune });

before(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  await mongoose.connect(replica.getUri("landing_tests"));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  await seed();
  await ensureBuiltinPages();
  [standard, custom, stand] = await LogixProduct.create([
    { name: "Plaque 20 STANDARD", price: 2900 }, { name: "Plaque 20 custom", price: 3500 }, { name: "Stand standard", price: 3500 },
  ]);
  await OrderSource.create({ name: "Landing page", isDefault: true });
  const agency = await DeliveryAgency.create({ name: "ABEX", code: "ABEX", businesses: ["LOGIX"], integrationType: "MANUAL", apiProvider: "MANUAL" });
  await DeliveryRate.create({ agencyId: agency._id, wilayaId: (await Wilaya.findOne({ agencyId: "16" }))._id, homePrice: 600, deskPrice: 400 });
  await TelegramSetting.create({ _id: "telegram", enabled: true, destinations: [{ name: "Logix Orders", chatId: "-100", businessTypes: ["LOGIX_ONLY"] }] });
  admin = await employee("admin", [], { role: "SUPER_ADMIN", businessAccess: ["LOGIX", "TAMQO"] });
  agent = await employee("agent", [P.autoOrders.view, P.autoOrders.outcome, P.autoOrders.confirm]);
  for (const [name, pixelId] of [["LogiX Testing", "2541504853009874"], ["Logixdz", "1392306036433177"]]) {
    const s = await state();
    await admin.api.put(`${base}/profiles/new`).send({ revision: s.revision, name, pixelId, accountId: "3131637757149483", serverEnabled: true, mode: "TEST", testEventCode: "TEST12345" }).expect(200);
  }
  [profileA, profileB] = (await state()).profiles.map((p) => p._id);
  for (const id of [profileA, profileB]) {
    const s = await state();
    await admin.api.put(`${base}/profiles/${id}/token`).send({ revision: s.revision, token: "EAAlandingtest" + "y".repeat(30) }).expect(200);
  }
  pageId = builtin(await state())._id;
  const cfg = await supertest(app).get(`${LP}/api/config`);
  const regions = cfg.body.regions;
  algiersCommune = regions.find(([code]) => code === "16")[2][0][0];
}, { timeout: 300000 });

after(async () => {
  mock.restoreAll();
  await mongoose.disconnect();
  await replica?.stop();
});
beforeEach(async () => {
  mock.restoreAll();
  for (const Model of [Order, MetaEvent, NotificationOutbox]) await Model.deleteMany({});
});

test("the built-in page registers once under a stable key, follows the deployment URL and cannot be removed", async () => {
  await ensureBuiltinPages();
  await ensureBuiltinPages();
  const s = await state();
  const pages = s.pages.filter((p) => p.builtinKey === "nfc-plaques");
  assert.equal(pages.length, 1);
  assert.equal(pages[0].url, "https://shop.logix.test/lp/nfc-plaques/");
  assert.equal(s.options.builtin["nfc-plaques"].url, pages[0].url);
  await admin.api.delete(`${base}/pages/${pages[0]._id}`).send({ revision: s.revision }).expect(409);
  await savePage({ url: "https://evil.example/" }).expect(200);
  assert.equal(builtin(await state()).url, "https://shop.logix.test/lp/nfc-plaques/");
  // Settings survive a restart.
  await savePage({ name: "LogiX NFC plaques" }).expect(200);
  await ensureBuiltinPages();
  assert.equal(builtin(await state()).name, "LogiX NFC plaques");
});

test("public config: one assigned Pixel only after assignment, ERP prices and ERP delivery fees", async () => {
  let config = (await supertest(app).get(`${LP}/api/config`).expect(200)).body;
  assert.equal(config.tracking.pixelId, null);
  assert.equal(config.tracking.assignment, null);
  assert.equal(config.available, false);
  await savePage({
    profileId: profileA, enabled: true, events: ["PageView", "Lead"], intakeEnabled: true,
    products: [
      { key: "plaque:standard", label: "Plaque · Standard", catalogItemId: String(standard._id), unitPrice: null },
      { key: "plaque:custom", label: "Plaque · Custom", catalogItemId: String(custom._id), unitPrice: 3200 },
      { key: "stand:standard", label: "Stand · Standard", catalogItemId: String(stand._id), unitPrice: null },
      { key: "stand:custom", label: "Stand · Custom", catalogItemId: String(stand._id), unitPrice: 4500 },
    ],
  }).expect(200);
  config = (await supertest(app).get(`${LP}/api/config`).expect(200)).body;
  assert.equal(config.available, true);
  assert.equal(config.tracking.pixelId, "2541504853009874");
  assert.deepEqual(config.tracking.events, ["PageView", "Lead"]);
  assert.ok(verifyAssignment(config.tracking.assignment, { pageId }));
  assert.deepEqual(config.catalog.plaque.price, { standard: 2900, custom: 3200 });
  assert.deepEqual(config.catalog.stand.price, { standard: 3500, custom: 4500 });
  assert.deepEqual(config.delivery.rates["16"], { home: 600, desk: 400 });
  assert.equal(config.delivery.wilayaScheme, 58);
  assert.ok(config.regions.length > 0 && config.regions.every(([code]) => /^\d{2}$/.test(code)));
  assert(!JSON.stringify(config).includes("EAAlandingtest"), "no token reaches the browser");
  // Switching the profile changes the Pixel for new visits only.
  await savePage({ profileId: profileB }).expect(200);
  config = (await supertest(app).get(`${LP}/api/config`).expect(200)).body;
  assert.equal(config.tracking.pixelId, "1392306036433177");
  // Browser Pixel paused: no Pixel, but the assignment still pins server events.
  await savePage({ enabled: false }).expect(200);
  config = (await supertest(app).get(`${LP}/api/config`).expect(200)).body;
  assert.equal(config.tracking.pixelId, null);
  assert.ok(config.tracking.assignment);
  await savePage({ enabled: true, profileId: profileA }).expect(200);
});

test("checkout creates one held ERP order in Orders (auto), no Purchase, idempotent replay", async () => {
  const key = randomUUID();
  const first = (await order(checkout(), key).expect(201)).body;
  assert.match(first.reference, /\w/);
  assert.equal(first.total, 6400);
  assert.equal((await order(checkout(), key).expect(200)).body.reference, first.reference);
  const saved = await Order.find().lean();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].confirmationHold, true);
  assert.equal(saved[0].confirmation.status, "NEW");
  assert.equal(saved[0].acquisition.channel, "LANDING_PAGE");
  assert.equal(saved[0].acquisition.productKeys[0], "plaque:standard");
  assert.equal(saved[0].deliveryCharged, 600);
  assert.equal(saved[0].acquisition.attribution.utm_campaign, "plaques");
  assert.ok(saved[0].acquisition.matching.ph, "hashed phone kept with consent");
  assert.equal(saved[0].tracking, undefined, "no production stage before confirmation");
  assert.equal(await MetaEvent.countDocuments(), 0, "submission is never a Purchase");
  assert.equal(await NotificationOutbox.countDocuments(), 1, "one Telegram notification");
  const pending = (await agent.api.get("/api/auto-orders?queue=pending").expect(200)).body;
  assert.equal(pending.total, 1);
  // Same key, different order: rejected, never a second order.
  await order(checkout({ quantity: 3, expected: { items: 8700 } }), key).expect(409);
  assert.equal(await Order.countDocuments(), 1);
});

test("checkout validation: Algerian phone, product, commune, price and consent", async () => {
  const phone = await order(checkout({ phone: "12345" })).expect(422);
  assert.deepEqual(phone.body.errors, { phone: "phone" });
  const product = await order(checkout({ product: "mug" })).expect(422);
  assert.equal(product.body.errors.product, "item");
  await order(checkout({ commune: "999999" })).expect(422);
  const price = await order(checkout({ expected: { items: 100 } })).expect(409);
  assert.equal(price.body.code, "price");
  await order(checkout(), "not-a-uuid").expect(400);
  await order(checkout({ consent: false, phone: "0661 22 33 44" })).expect(201);
  const noConsent = await Order.findOne({ "customer.phoneA": "+213661223344" }).lean();
  assert.equal(noConsent.acquisition.consent, false);
  assert.equal(noConsent.acquisition.matching, undefined);
  assert.equal(Object.keys(noConsent.acquisition.attribution || {}).length, 0);
});

test("a profile switch never moves an open checkout or earlier orders to another dataset", async () => {
  const visitA = (await supertest(app).get(`${LP}/api/config`).expect(200)).body.tracking.assignment;
  await savePage({ profileId: profileB }).expect(200);
  // Visitor who opened the page before the switch keeps dataset A.
  await order(checkout({ assignment: visitA })).expect(201);
  // New visit after the switch, and a tampered assignment, use dataset B.
  const visitB = (await supertest(app).get(`${LP}/api/config`).expect(200)).body.tracking.assignment;
  await order(checkout({ assignment: visitB, phone: "0770 11 22 33" })).expect(201);
  await order(checkout({ assignment: visitA.replace(/.$/, (c) => (c === "A" ? "B" : "A")), phone: "0770 11 22 44" })).expect(201);
  // An expired assignment is ignored.
  const old = signAssignment({ pageId, profileId: profileA, datasetId: "2541504853009874", issuedAt: Date.now() - 49 * 3600000 });
  await order(checkout({ assignment: old, phone: "0770 11 22 55" })).expect(201);
  const datasets = Object.fromEntries((await Order.find().lean()).map((o) => [o.customer.phoneA, o.acquisition.tracking.datasetId]));
  assert.deepEqual(datasets, {
    "+213550123456": "2541504853009874",
    "+213770112233": "1392306036433177",
    "+213770112244": "1392306036433177",
    "+213770112255": "1392306036433177",
  });

  // Telephone confirmation queues exactly one Purchase to the order's own dataset.
  const pinned = await Order.findOne({ "customer.phoneA": "+213550123456" });
  await agent.api.post(`/api/auto-orders/${pinned._id}/confirm`).send({ attested: true, revision: pinned.revision }).expect(200);
  await agent.api.post(`/api/auto-orders/${pinned._id}/confirm`).send({ attested: true }).expect(200);
  const events = await MetaEvent.find().lean();
  assert.equal(events.length, 1);
  assert.equal(events[0].eventName, "Purchase");
  assert.equal(events[0].datasetId, "2541504853009874");
  assert.equal(events[0].payload.action_source, "phone_call");
  // Delivered by the original profile; the page now points elsewhere.
  const posted = [];
  mock.method(globalThis, "fetch", async (url, init) => {
    posted.push(String(url));
    assert.match(String(init.body), /test_event_code=TEST12345/);
    return Response.json({ events_received: 1, fbtrace_id: "trace-1" });
  });
  await runMetaBatch();
  assert.deepEqual(posted, ["https://graph.facebook.com/v27.0/2541504853009874/events"]);
  assert.equal((await MetaEvent.findOne().lean()).state, "ACCEPTED");
  await savePage({ profileId: profileA }).expect(200);
});

test("intake off: the page keeps rendering safely and the checkout refuses orders", async () => {
  await savePage({ profileId: profileA, enabled: true }).expect(200);
  await savePage({ intakeEnabled: false }).expect(200);
  await order().expect(503);
  assert.equal(await Order.countDocuments(), 0);
  assert.equal((await supertest(app).get(`${LP}/api/config`).expect(200)).body.available, false);
  await savePage({ intakeEnabled: true }).expect(200);
  // Trailing slash for relative assets; public route has its own CSP and no CRM session.
  const redirect = await supertest(app).get(LP + "?utm_source=fb").expect(301);
  assert.equal(redirect.headers.location, LP + "/?utm_source=fb");
  const page = await supertest(app).get(LP + "/");
  assert.match(page.headers["content-security-policy"], /connect\.facebook\.net/);
  if (page.status === 200) {
    assert.match(page.text, /id="checkout-config"/);
    assert.match(page.text, /2541504853009874/);
    assert(!page.text.includes("EAAlandingtest"));
  }
});

test("an ERP setup error (no default order source) is recorded on the page, not blamed on the visitor", async () => {
  await savePage({ profileId: profileA, enabled: true, intakeEnabled: true, sourceId: null }).expect(200);
  await OrderSource.updateMany({}, { $set: { isDefault: false } });
  try {
    await order().expect(503);
    assert.equal(await Order.countDocuments(), 0);
    const page = builtin(await state());
    assert.match(page.health.lastError, /Checkout rejected by the ERP: Select an active source/);
  } finally {
    await OrderSource.updateOne({ name: "Landing page" }, { $set: { isDefault: true } });
  }
  await order().expect(201);
});

test("CAPI verification never reads the dataset with the CAPI token; Marketing API health is separate", async () => {
  const calls = [];
  mock.method(globalThis, "fetch", async (url, init = {}) => {
    calls.push([init.method || "GET", new URL(String(url)).pathname]);
    if (init.method === "POST") return Response.json({ events_received: 1, fbtrace_id: "trace-ok" });
    return Response.json({ error: { message: "(#100) Missing Permission", type: "OAuthException", code: 100, fbtrace_id: "trace-x" } }, { status: 400 });
  });
  const result = (await admin.api.post(`${base}/profiles/${profileA}/test`).expect(200)).body;
  assert.equal(result.status, "OK");
  assert.equal(result.method, "TEST_EVENT");
  assert.deepEqual(calls, [["POST", "/v27.0/2541504853009874/events"]], "no Graph GET with the CAPI token");
  const s = await state();
  assert.equal(s.diagnostics[profileA].capi.status, "OK");
  assert.equal(s.diagnostics[profileA].marketing.status, "NOT_CONNECTED");
  assert.equal(s.diagnostics[profileA].insights.status, "UNAVAILABLE");
  assert.equal(s.diagnostics[profileA].dataset.status, "OK");

  // Invalid token: the real Meta error and code are recorded.
  mock.restoreAll();
  mock.method(globalThis, "fetch", async () =>
    Response.json({ error: { message: "Invalid OAuth access token.", code: 190, fbtrace_id: "trace-190" } }, { status: 400 }));
  const bad = (await admin.api.post(`${base}/profiles/${profileB}/test`).expect(200)).body;
  assert.equal(bad.status, "ERROR");
  assert.equal(bad.code, 190);
  assert.equal(bad.fbtraceId, "trace-190");

  // Marketing token lacking ads_read: Marketing errors, CAPI stays OK.
  mock.restoreAll();
  mock.method(globalThis, "fetch", async (url) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("me/adaccounts")) return Response.json({ data: [] });
    return Response.json({ error: { message: "(#200) Ad account owner has NOT grant ads_management or ads_read permission", code: 200, fbtrace_id: "trace-200" } }, { status: 403 });
  });
  let s2 = await state();
  await admin.api.put(`${base}/connection`).send({ token: "marketing-token", revision: s2.revision }).expect(200);
  const health = (await admin.api.post(`${base}/connection/test`).expect(200)).body;
  assert.equal(health.checks.find((c) => c.key === "adaccounts").status, "OK");
  const insights = health.checks.find((c) => c.key === "insights:3131637757149483");
  assert.equal(insights.status, "ERROR");
  assert.equal(insights.code, 200);
  assert.match(insights.hint, /ads_read/);
  s2 = await state();
  assert.equal(s2.diagnostics[profileA].marketing.status, "ERROR");
  assert.equal(s2.diagnostics[profileA].insights.status, "ERROR");
  assert.equal(s2.diagnostics[profileA].capi.status, "OK", "ROAS failure never marks tracking broken");
  await admin.api.put(`${base}/connection`).send({ token: null, revision: s2.revision }).expect(200);
});

test("OrderSubmitted can be enabled, and placement and variant persist with the order", async () => {
  const before = builtin(await state()).events;
  await savePage({ events: ["PageView", "ViewContent", "InitiateCheckout", "OrderSubmitted"] }).expect(200);
  const config = (await supertest(app).get(`${LP}/api/config`).expect(200)).body;
  assert.deepEqual(config.tracking.events, ["PageView", "ViewContent", "InitiateCheckout", "OrderSubmitted"]);
  await savePage({ events: ["PageView", "Purchase"] }).expect(400);
  await order(checkout({ attribution: { utm_source: "ig", campaign_id: "11", adset_id: "22", ad_id: "33", placement: "Instagram_Reels", lp_variant: "B" } })).expect(201);
  const { attribution } = (await Order.findOne().lean()).acquisition;
  assert.deepEqual([attribution.campaign_id, attribution.adset_id, attribution.ad_id, attribution.placement, attribution.lp_variant], ["11", "22", "33", "Instagram_Reels", "B"]);
  assert.equal(await MetaEvent.countDocuments(), 0, "submission is never a Purchase");
  await savePage({ events: before }).expect(200);
});

test("a wilaya without a stop-desk service never offers it for free", async () => {
  const agency = await DeliveryAgency.findOne({ code: "ABEX" });
  const wilaya = await Wilaya.findOne({ agencyId: "38" });
  await DeliveryRate.create({ agencyId: agency._id, wilayaId: wilaya._id, homePrice: 900, deskPrice: 0 });
  await savePage({ name: "LogiX NFC plaques (rates)" }).expect(200); // new revision: fresh configuration
  const { delivery, regions } = (await supertest(app).get(`${LP}/api/config`).expect(200)).body;
  assert.deepEqual(delivery.unavailable, { 38: ["desk"] });
  const commune = regions.find(([code]) => code === "38")[2][0][0];
  const desk = await order(checkout({ wilaya: "38", commune, method: "desk" })).expect(422);
  assert.deepEqual(desk.body.errors, { method: "delivery" });
  assert.equal(await Order.countDocuments(), 0);
  await order(checkout({ wilaya: "38", commune, method: "home" })).expect(201);
  assert.equal((await Order.findOne().lean()).deliveryCharged, 900);
});

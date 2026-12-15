// Public order tracking and advertisements: how recorded ERP state becomes a
// customer journey, private links, masking, isolation, and the independent
// advertisement module. No external service is called.
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import sharp from "sharp";
import supertest from "supertest";
import { MongoMemoryReplSet } from "mongodb-memory-server";

process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY = "cd".repeat(32);
process.env.TRACKING_PUBLIC_ORIGIN = "https://track.example.test";
process.env.LANDING_ASSET_DIR = mkdtempSync(path.join(tmpdir(), "tracking-assets-"));
for (const k of ["CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"]) delete process.env[k];

const { app } = await import("../src/app.js");
const { seed } = await import("../src/seed.js");
const { migrate } = await import("../src/migrate.js");
const { User } = await import("../src/models/security.js");
const { Order, Shipment, LogixProduct, TamqoPlan, OrderSource, Wilaya } = await import("../src/models/index.js");
const { TrackingEvent } = await import("../src/models/tracking.js");
const { DeliveryAgency, DeliveryRate } = await import("../src/models/delivery.js");
const { PlatformSetting } = await import("../src/platform/models.js");
const { buildJourney, workflowStages } = await import("../src/modules/customerTracking/journey.js");
const { tall, wide } = await import("../src/modules/customerTracking/world/layout.js");
const { CustomerTrackingLink, BrandTrackingProfile } = await import("../src/modules/customerTracking/models.js");
const { Advertisement, AdvertisementDaily } = await import("../src/modules/advertisements/models.js");
const { adsForPage } = await import("../src/modules/advertisements/service.js");
const { workflowTemplate } = await import("../../shared/workflows.js");
const { withOrganization } = await import("../src/core/tenancy/context.js");
const { LEGACY_ORGANIZATION_ID } = await import("../src/core/tenancy/legacy.js");

const password = "tracking-test-password";
const PHONE = { "User-Agent": "Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile" };
let replica, owner, seller, producer, outsider, plaque, wilaya, agency, source;
const ok = (res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.body).slice(0, 500) || res.text?.slice(0, 300));
  return res.body;
};
async function login(email) {
  const agent = supertest.agent(app);
  ok(await agent.post("/api/auth/login").send({ email, password }));
  return agent;
}
const guest = () => supertest(app);
const open = (url, headers = {}) => guest().get(new URL(url, "http://x").pathname + new URL(url, "http://x").search).set({ ...PHONE, ...headers });
const picture = (w, h) => sharp({ create: { width: w, height: h, channels: 3, background: "#cc5533" } }).png().toBuffer();

async function createOrder(agent = owner, over = {}) {
  return ok(
    await agent.post("/api/orders").send({
      customer: { name: "Yacine Bensaid Amrane", phoneA: "0661234567", phoneB: "0770112233" },
      location: { wilayaId: String(wilaya._id), commune: "Bab Ezzouar", address: "Cité secrète, bâtiment 12" },
      note: "INTERNAL-NOTE never show",
      sourceId: String(source._id),
      items: [{ business: "LOGIX", catalogItemId: String(plaque._id), quantity: 2, specifications: "Logo bleu" }],
      delivery: { agencyId: String(agency._id), type: "HOME" },
      payment: { method: "MIXED", amountPaidOnline: 1000 },
      ...over,
    }),
    201,
  );
}
const link = async (agent, order) => ok(await agent.post(`/api/customer-tracking/orders/${order._id}/link`));

before(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  await mongoose.connect(replica.getUri("customer_tracking_tests"));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  await seed();
  plaque = await LogixProduct.create({ name: "Plaque NFC", price: 2900 });
  await TamqoPlan.create({ name: "Sizan 3 mois", price: 4000, durationDays: 90 });
  source = await OrderSource.create({ name: "Direct", isDefault: true });
  agency = await DeliveryAgency.create({ name: "ABEX", code: "ABEX", businesses: ["LOGIX", "TAMQO"], integrationType: "MANUAL", apiProvider: "MANUAL" });
  wilaya = await Wilaya.findOne({ agencyId: "16" });
  await DeliveryRate.create({ agencyId: agency._id, wilayaId: wilaya._id, homePrice: 600, deskPrice: 400 });
  const passwordHash = await bcrypt.hash(password, 4);
  const user = (name, over) => User.create({ name, email: `${name}@tracking.test`, passwordHash, role: "EMPLOYEE", businessAccess: ["LOGIX"], permissions: [], ...over });
  await user("owner", { role: "SUPER_ADMIN", businessAccess: ["LOGIX", "TAMQO"] });
  await user("seller", { permissions: ["orders.viewOwn", "orders.create", "orders.updateOwn"] });
  await user("producer", { permissions: ["tracking.view", "tracking.viewAll"], operationalRoles: ["PRODUCTION"] });
  await migrate();
  await PlatformSetting.updateOne({ _id: "platform" }, { $set: { publicSignupEnabled: true } }, { upsert: true });
  [owner, seller, producer] = [await login("owner@tracking.test"), await login("seller@tracking.test"), await login("producer@tracking.test")];
  outsider = supertest.agent(app);
  ok(await outsider.post("/api/auth/signup").send({ name: "Other Shop", email: "shop@other.test", password }));
  ok(await outsider.post("/api/organizations").send({ name: "Other Shop", businessModel: (await outsider.get("/api/organizations/templates")).body.businessTemplates[0].key }), 201);
}, { timeout: 300000 });
after(async () => {
  await mongoose.disconnect();
  await replica?.stop();
});

// ---------------------------------------------------------------------------
// Journey rules

const T = (h) => new Date(Date.UTC(2026, 5, 1, h));
const logix = (over = {}) => ({
  createdAt: T(0), status: "NEW", statusHistory: [{ status: "NEW", at: T(0) }],
  items: [{ business: "LOGIX", type: "PRODUCT" }], tracking: { stage: "PREPARING", stageEnteredAt: T(0) }, ...over,
});
const states = (j) => Object.fromEntries(j.steps.map((s) => [s.key, s.state]));

test("a new personalized order is received, not prepared, although production opens its file at creation", () => {
  const j = buildJourney(logix());
  assert.equal(j.kind, "CUSTOM");
  assert.equal(j.stage, "RECEIVED");
  assert.deepEqual(j.steps.map((s) => s.key), ["RECEIVED", "CONFIRMED", "PREPARING", "PRODUCTION", "READY", "SHIPPED", "OUT_FOR_DELIVERY", "DELIVERED"]);
  assert.deepEqual(j.steps.slice(1).map((s) => s.at), Array(7).fill(null));
});

test("the production stage leads when it is ahead of the commercial status, with recorded times only", () => {
  const j = buildJourney(logix({ status: "CONFIRMED", statusHistory: [{ status: "NEW", at: T(0) }, { status: "CONFIRMED", at: T(1) }], tracking: { stage: "AT_PRODUCTION" } }), {
    events: [{ previousStage: "PREPARING", newStage: "AT_PRODUCTION", at: T(5) }],
  });
  assert.equal(j.stage, "PRODUCTION");
  assert.equal(+j.steps.find((s) => s.key === "PRODUCTION").at, +T(5));
  // Passed, but the ERP recorded no time for it.
  assert.deepEqual(j.steps.find((s) => s.key === "PREPARING"), { key: "PREPARING", state: "done", at: null });
});

test("production that was never recorded is not shown as completed", () => {
  const shipped = logix({ status: "SHIPPED", statusHistory: [{ status: "NEW", at: T(0) }, { status: "SHIPPED", at: T(9) }], tracking: { stage: "PREPARING", courierOwned: true } });
  assert.ok(!("PRODUCTION" in states(buildJourney(shipped))));
  assert.ok("PRODUCTION" in states(buildJourney(shipped, { events: [{ previousStage: "PREPARING", newStage: "AT_PRODUCTION", at: T(3) }] })));
  assert.ok(!("PRODUCTION" in states(buildJourney({ ...shipped, tracking: undefined }))));
});

test("failed, returning, returned and cancelled orders have their own endings", () => {
  const history = ["NEW", "CONFIRMED", "PREPARING", "READY_TO_SHIP", "SHIPPED"].map((status, i) => ({ status, at: T(i) }));
  const failed = buildJourney(logix({ status: "FAILED_DELIVERY", statusHistory: [...history, { status: "FAILED_DELIVERY", at: T(8) }] }));
  assert.equal(failed.exception, "FAILED_DELIVERY");
  assert.equal(states(failed).OUT_FOR_DELIVERY, "current");
  assert.equal(states(failed).DELIVERED, "upcoming");
  const returned = buildJourney(logix({ status: "RETURNED", statusHistory: [...history, { status: "RETURNED", at: T(8) }] }));
  assert.deepEqual(returned.steps.at(-1), { key: "RETURN", state: "current", at: T(8) });
  assert.ok(!("DELIVERED" in states(returned)) && !("OUT_FOR_DELIVERY" in states(returned)));
  const cancelled = buildJourney(logix({ status: "CANCELLED", statusHistory: [...history.slice(0, 2), { status: "CANCELLED", at: T(8) }] }));
  assert.deepEqual(cancelled.steps.map((s) => s.key), ["RECEIVED", "CONFIRMED", "CANCELLED"]);
  for (const j of [failed, returned, cancelled]) assert.ok(j.sensitive && !j.complete);
});

test("subscriptions and services never show production or shipping", () => {
  const tamqo = (over) => ({ createdAt: T(0), statusHistory: [], items: [{ business: "TAMQO", type: "PLAN" }], ...over });
  const delivered = buildJourney(tamqo({ status: "DELIVERED" }));
  assert.deepEqual(delivered.steps.map((s) => s.key), ["RECEIVED", "CONFIRMED", "PREPARING", "ACTIVE"]);
  // Delivered commercially, but not activated yet: still being set up.
  assert.equal(delivered.stage, "PREPARING");
  const active = buildJourney(tamqo({ status: "CONFIRMED", tamqoActivatedAt: T(4) }));
  assert.ok(active.complete);
  assert.equal(+active.steps.at(-1).at, +T(4));
  // A plan that really travels with a courier is shown travelling.
  assert.ok(buildJourney(tamqo({ status: "SHIPPED" }), { shipment: { tracking: "X1" } }).ships);
});

test("configurable workflows map to customer stages without exposing their names", () => {
  const custom = workflowStages(workflowTemplate("customized_physical"), { ships: true, produces: true });
  assert.deepEqual(custom.stages, ["RECEIVED", "CONFIRMED", "PREPARING", "PRODUCTION", "READY", "SHIPPED", "OUT_FOR_DELIVERY", "DELIVERED"]);
  const services = workflowTemplate("services");
  const order = { createdAt: T(0), status: "PREPARING", statusHistory: [], requiresShipping: false, items: [{ business: "X", type: "PRODUCT" }], workflow: { workflowId: 1, stage: "client_approval", history: [{ to: "client_approval", at: T(3) }] } };
  const j = buildJourney(order, { workflow: services });
  assert.deepEqual(j.steps.map((s) => s.key), ["RECEIVED", "CONFIRMED", "PREPARING", "REVIEW", "COMPLETED"]);
  assert.equal(j.stage, "REVIEW");
  // Activated is commercially "delivered" but the workflow is not finished.
  const digital = buildJourney({ ...order, status: "DELIVERED", items: [{ business: "X", type: "PLAN" }], workflow: { workflowId: 1, stage: "activation", history: [] } }, { workflow: workflowTemplate("digital_subscription") });
  assert.equal(digital.stage, "ACTIVE");
  assert.equal(digital.complete, false);
});

test("the road keeps its stops in order for every number of stages and both directions", () => {
  for (const layout of [tall, wide])
    for (const rtl of [false, true])
      for (let n = 2; n <= 9; n++) {
        const l = layout(n, rtl);
        const shares = l.stops.map((s) => s.share);
        assert.deepEqual(shares, [...shares].sort((a, b) => a - b), `${layout.name} ${n} ${rtl}`);
        assert.ok(shares[0] > 0 && shares.at(-1) < 1);
        assert.ok(l.stages.every((s) => s.x > 0 && s.x < l.w && s.y > 0 && s.y < l.h));
      }
});

// ---------------------------------------------------------------------------
// Links and the public page

test("employees share a link only for orders they may open; changing access needs edit rights", async () => {
  const order = await createOrder();
  const first = await link(owner, order);
  assert.match(first.url, /^https:\/\/track\.example\.test\/t\/[A-Za-z0-9_-]{24}$/);
  assert.ok(!first.url.includes(order.orderNumber) && !first.url.includes(order._id));
  assert.equal((await link(owner, order)).url, first.url, "opening it again returns the same link");
  assert.match(decodeURIComponent(first.whatsappUrl), /^https:\/\/wa\.me\/213661234567\?text=.*track\.example\.test/s);

  assert.equal((await seller.post(`/api/customer-tracking/orders/${order._id}/link`)).status, 403);
  const shared = await link(producer, order);
  assert.equal(shared.url, first.url);
  assert.equal(shared.canManage, false);
  assert.equal((await producer.post(`/api/customer-tracking/orders/${order._id}/revoke`)).status, 403);
  assert.equal((await guest().post(`/api/customer-tracking/orders/${order._id}/link`)).status, 401);
  assert.equal((await outsider.post(`/api/customer-tracking/orders/${order._id}/link`)).status, 404);

  const own = await createOrder(seller);
  assert.equal((await link(seller, own)).canManage, true);
  // Reading an order's link state never creates one.
  const untouched = await createOrder();
  assert.equal(ok(await owner.get(`/api/customer-tracking/orders/${untouched._id}`)).active, false);
  assert.equal(await CustomerTrackingLink.countDocuments({ orderId: untouched._id }), 0);
});

test("the page masks personal details, hides internal data and cannot be indexed, framed or leaked", async () => {
  const order = await createOrder();
  await Shipment.create({ orderId: order._id, agencyId: agency._id, tracking: "PARCEL-778899", providerStatus: "INTERNAL-PROVIDER", lastError: "INTERNAL-ERROR" });
  const { url } = await link(owner, order);
  const res = await open(url + "?lang=fr");
  assert.equal(res.status, 200);
  const html = res.text;
  assert.ok(html.includes(order.orderNumber) && html.includes("Plaque NFC") && html.includes("Logo bleu"));
  assert.ok(html.includes("Yacine B. A.") && html.includes("0661 ••"));
  for (const secret of ["Bensaid", "0661234567", "234567", "0770112233", "Cité secrète", "PARCEL-778899", "INTERNAL", "owner@", String(order._id), "ABEX-DZ", "createdBy"])
    assert.ok(!html.includes(secret), `must not contain ${secret}`);
  assert.match(res.headers["x-robots-tag"], /noindex/);
  assert.equal(res.headers["referrer-policy"], "no-referrer");
  assert.match(res.headers["cache-control"], /no-store/);
  assert.match(res.headers["content-security-policy"], /default-src 'none'.*script-src 'self';/);
  assert.match(html, /<html lang="fr" dir="ltr">/);
  assert.match((await open(url)).text, /<html lang="ar" dir="rtl">/);
  // Money: total 6400, 1000 paid, 5400 left.
  assert.match(html.replace(/\u00a0/g, " "), /Reste à payer<\/dt><dd><bdi>5 400 DA/);
});

test("the last four phone digits unmask the page; five mistakes lock it; the order is never written", async () => {
  const order = await createOrder();
  const { url } = await link(owner, order);
  const { pathname } = new URL(url);
  const before = await Order.findById(order._id).lean();
  const attempt = (digits) => guest().post(`${pathname}/verify?lang=fr`).set(PHONE).type("form").send({ digits });
  const wrong = await attempt("0000");
  assert.equal(wrong.status, 303);
  assert.match(wrong.headers.location, /verify=failed/);
  assert.ok(!wrong.headers["set-cookie"]);

  const right = await attempt("٤٥٦٧");
  assert.match(right.headers["set-cookie"][0], new RegExp(`Path=${pathname};.*HttpOnly`));
  const cookie = right.headers["set-cookie"][0].split(";")[0];
  const html = (await open(url + "?lang=fr", { Cookie: cookie })).text;
  assert.ok(html.includes("Yacine Bensaid Amrane") && html.includes("0661234567") && html.includes("Cité secrète"));
  // The cookie of one order opens no other order.
  const other = await link(owner, await createOrder());
  assert.ok(!(await open(other.url, { Cookie: cookie })).text.includes("Bensaid"));

  for (let i = 0; i < 5; i++) await attempt("1111");
  assert.match((await attempt("4567")).headers.location, /verify=locked/);
  assert.deepEqual(await Order.findById(order._id).lean(), before);
});

test("revoked, replaced, deleted, disabled and unknown links all answer the same way", async () => {
  const order = await createOrder();
  const first = await link(owner, order);
  const unknown = await open("/t/" + "A".repeat(24));
  assert.equal(unknown.status, 404);
  const next = ok(await owner.post(`/api/customer-tracking/orders/${order._id}/regenerate`));
  assert.notEqual(next.url, first.url);
  const replaced = await open(first.url);
  assert.deepEqual([replaced.status, replaced.text], [404, unknown.text]);
  assert.equal((await open(next.url)).status, 200);
  const off = ok(await owner.post(`/api/customer-tracking/orders/${order._id}/revoke`));
  assert.deepEqual([off.active, off.url], [false, null]);
  assert.equal((await open(next.url)).text, unknown.text);
  assert.equal((await link(owner, order)).active, false, "opening the dialog does not turn a revoked link back on");
  const again = ok(await owner.post(`/api/customer-tracking/orders/${order._id}/regenerate`));
  assert.equal((await open(again.url)).status, 200);

  ok(await owner.put("/api/customer-tracking/pages/LOGIX").send({ enabled: false }));
  assert.equal((await open(again.url)).text, unknown.text);
  ok(await owner.put("/api/customer-tracking/pages/LOGIX").send({ enabled: true }));
  await Order.updateOne({ _id: order._id }, { $set: { deletedAt: new Date() } });
  assert.equal((await open(again.url)).text, unknown.text);
  for (const bad of ["/t/short", "/t/" + order._id, `/t/${order.orderNumber}`, "/t/%24ne"]) assert.equal((await open(bad)).status, 404);
});

test("the page follows the order without anyone maintaining it, and its version changes only then", async () => {
  const order = await createOrder();
  const { url } = await link(owner, order);
  const version = async () => ok(await open(url + "/version")).version;
  const initial = await version();
  assert.equal(await version(), initial);
  assert.match((await open(url + "?lang=en")).text, /id="situation">Order received</);
  ok(await owner.post(`/api/orders/${order._id}/confirm`));
  assert.notEqual(await version(), initial);
  assert.match((await open(url + "?lang=en")).text, /id="situation">Order confirmed</);
  await Order.updateOne({ _id: order._id }, { $set: { "tracking.stage": "AT_PRODUCTION" } });
  await TrackingEvent.create({ orderId: order._id, kind: "TRACKING_STAGE_CHANGED", previousStage: "PREPARING", newStage: "AT_PRODUCTION", revision: 99 });
  const html = (await open(url + "?lang=en")).text;
  assert.match(html, /data-stage="PRODUCTION"/);
  assert.match(html, /id="situation">Being made</);
  // Text from the order is always escaped.
  await Order.updateOne({ _id: order._id }, { $set: { "items.0.specifications": "<script>alert(1)</script>" } });
  assert.ok(!(await open(url)).text.includes("<script>alert"));
});

test("only approved photos are served, and only through their own link", async () => {
  const order = await createOrder();
  const images = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
  await Order.updateOne({ _id: order._id }, { $set: { images: images.map((_id) => ({ _id, key: "00000000-0000-4000-8000-000000000000.webp" })) } });
  const { url } = await link(owner, order);
  assert.ok(!(await open(url)).text.includes("/photos/"));
  assert.equal((await owner.put(`/api/customer-tracking/orders/${order._id}/images`).send({ imageIds: [String(new mongoose.Types.ObjectId())] })).status, 400);
  ok(await owner.put(`/api/customer-tracking/orders/${order._id}/images`).send({ imageIds: [String(images[0])] }));
  const html = (await open(url)).text;
  assert.ok(html.includes(`/photos/${images[0]}`) && !html.includes(String(images[1])));
  assert.equal((await open(`${url}/photos/${images[1]}`)).status, 404);
});

test("each brand configures its page; another organization cannot reach it", async () => {
  const saved = ok(await owner.put("/api/customer-tracking/pages/LOGIX").send({
    displayName: "Logix Studio", primaryColor: "#aa2244", defaultLanguage: "en", publicOrigin: "https://suivi.logix.example/path",
    support: { phone: "021 23 45 67", whatsapp: "0550123456" }, website: "logix.example",
    messages: [{ stage: "RECEIVED", en: "We have it <b>now</b>.", ar: "", fr: "" }],
  }));
  assert.equal(saved.publicOrigin, "https://suivi.logix.example");
  assert.equal((await owner.put("/api/customer-tracking/pages/LOGIX").send({ revision: 0, displayName: "Late" })).status, 409);
  assert.equal((await owner.put("/api/customer-tracking/pages/LOGIX").send({ website: "javascript:alert(1)" })).status, 400);
  const order = await createOrder();
  const shared = await link(owner, order);
  assert.ok(shared.url.startsWith("https://suivi.logix.example/t/"));
  const html = (await open(new URL(shared.url).pathname)).text;
  assert.match(html, /<html lang="en"/);
  assert.ok(html.includes("Logix Studio") && html.includes("--brand:#aa2244") && html.includes("We have it &lt;b&gt;now&lt;/b&gt;.") && html.includes('href="tel:0212345​67"'.replace("​", "")));
  // Tamqo keeps its own settings, and permissions are required.
  const list = ok(await owner.get("/api/customer-tracking/pages"));
  assert.equal(list.brands.find((b) => b.brandCode === "TAMQO").name, "Tamqo");
  assert.equal((await seller.get("/api/customer-tracking/pages")).status, 403);
  assert.equal((await outsider.put("/api/customer-tracking/pages/LOGIX").send({ displayName: "Stolen" })).status, 403);
  const preview = ok(await owner.get("/api/customer-tracking/pages/LOGIX/preview"));
  const sample = await open(`${preview.url}?stage=SHIPPED&lang=fr`);
  assert.match(sample.text, /data-stage="SHIPPED"/);
  assert.equal((await open(preview.url.slice(0, -3) + "abc")).status, 404);
  const logo = ok(await owner.post("/api/customer-tracking/pages/LOGIX/images/logo").attach("image", await picture(900, 300), { filename: "logo.png", contentType: "image/png" }));
  assert.equal(logo.logo.width, 480);
  assert.equal((await open(logo.logo.url)).status, 200);
  await BrandTrackingProfile.deleteMany({});
});

// ---------------------------------------------------------------------------
// Advertisements

async function publish(over = {}, size = [1200, 600]) {
  const ad = ok(await owner.post("/api/advertisements").send({ name: "Tamqo offer", allBrands: false, brandCodes: ["LOGIX"], contact: { phones: ["0555 11 22 33"], publicApproved: true }, ...over }), 201);
  ok(await owner.post(`/api/advertisements/${ad._id}/image`).attach("image", await picture(...size), { filename: "ad.png", contentType: "image/png" }));
  return ok(await owner.post(`/api/advertisements/${ad._id}/publish`));
}

test("a basic advertisement needs an image, an approved number and a brand, then appears at once", async () => {
  const draft = ok(await owner.post("/api/advertisements").send({ name: "Basic" }), 201);
  assert.equal(draft.problems.length, 3);
  assert.equal((await owner.post(`/api/advertisements/${draft._id}/publish`)).status, 409);
  ok(await owner.delete(`/api/advertisements/${draft._id}`), 204);

  const order = await createOrder();
  const { url } = await link(owner, order);
  assert.ok(!(await open(url)).text.includes('class="ad"'));
  const ad = await publish({ contact: { name: "Responsible Person", phones: ["0555 11 22 33", "021 44 55 66"], whatsapp: "0555112233", website: "https://tamqo.example/offer", publicApproved: true } });
  assert.deepEqual([ad.image.width, ad.image.height], [1200, 600]);
  let html = (await open(url + "?lang=fr")).text;
  assert.ok(html.includes(ad.image.url) && html.includes('width="1200" height="600"') && html.includes('loading="lazy"'));
  assert.ok(html.includes('href="tel:0555112233"') && html.includes('href="tel:021445566"') && html.includes("https://wa.me/213555112233"));
  assert.match(html, /href="https:\/\/tamqo\.example\/offer" target="_blank" rel="noopener noreferrer nofollow sponsored"/);
  assert.ok(html.includes("Publicité"));
  assert.ok(!html.includes("Responsible Person") && !html.includes("Tamqo offer"), "internal names stay internal");

  // Replacing the creative and the contact reaches open orders immediately.
  const replaced = ok(await owner.post(`/api/advertisements/${ad._id}/image`).attach("image", await picture(600, 900), { filename: "p.png", contentType: "image/png" }));
  assert.notEqual(replaced.image.url, ad.image.url);
  assert.equal((await open(ad.image.url)).status, 404);
  const unapproved = await owner.patch(`/api/advertisements/${ad._id}`).send({ contact: { phones: ["0555 99 99 99"] } });
  assert.equal(unapproved.status, 409, "a new public number needs its own approval");
  ok(await owner.patch(`/api/advertisements/${ad._id}`).send({ contact: { phones: ["0555 99 99 99"], publicApproved: true } }));
  html = (await open(url)).text;
  assert.ok(html.includes(replaced.image.url) && html.includes("tel:0555999999") && !html.includes("tel:021445566"));

  ok(await owner.post(`/api/advertisements/${ad._id}/pause`));
  assert.ok(!(await open(url)).text.includes('class="ad"'));
  assert.equal((await owner.delete(`/api/advertisements/${ad._id}`)).status, 409);
  ok(await owner.post(`/api/advertisements/${ad._id}/archive`));
});

test("distribution respects brand, schedule, stage, product type, priority and limits, and stays stable", async () => {
  await Advertisement.deleteMany({});
  const order = await Order.findById((await createOrder())._id).lean();
  const profile = { brandCode: "LOGIX", ads: { enabled: true, max: 2, rotate: true } };
  const journey = { stage: "RECEIVED", sensitive: false };
  const image = { url: "/lp-assets/x.webp", width: 10, height: 10 };
  const make = (name, over) => withOrganization(LEGACY_ORGANIZATION_ID, () => Advertisement.create({ name, altText: name, status: "ACTIVE", image, brandCodes: ["LOGIX"], ...over }));
  const pick = (over = {}) => withOrganization(LEGACY_ORGANIZATION_ID, async () => (await adsForPage({ order, journey, profile, seed: "customer-1", ...over })).map((a) => a.alt));
  const day = 86400000;
  await make("other brand", { brandCodes: ["TAMQO"] });
  await make("later", { startsAt: new Date(Date.now() + day) });
  await make("ended", { endsAt: new Date(Date.now() - day) });
  await make("shipping only", { stages: ["SHIPPED"] });
  await make("subscriptions only", { productTypes: ["SUBSCRIPTION"] });
  await make("paused", { status: "PAUSED" });
  assert.deepEqual(await pick(), []);
  await make("everywhere", { allBrands: true, brandCodes: [] });
  await make("high", { priority: 3 });
  for (let i = 0; i < 4; i++) await make(`equal ${i}`, {});
  const first = await pick();
  assert.equal(first.length, 2);
  assert.equal(first[0], "high");
  assert.deepEqual(await pick(), first, "the same customer keeps the same selection");
  const others = new Set((await Promise.all(Array.from({ length: 24 }, (_, i) => pick({ seed: `c${i}` })))).map((a) => a[1]));
  assert.ok(others.size > 2, "equal advertisements share the places");
  assert.deepEqual(await pick({ journey: { stage: "RECEIVED", sensitive: true } }), []);
  assert.deepEqual(await pick({ profile: { ...profile, ads: { ...profile.ads, enabled: false } } }), []);
  assert.ok((await pick({ journey: { stage: "SHIPPED", sensitive: false }, profile: { ...profile, ads: { enabled: true, max: 6, rotate: false } } })).includes("shipping only"));
  await Advertisement.deleteMany({});
});

test("promotions disappear when an order needs assistance", async () => {
  await publish();
  const order = await createOrder();
  const { url } = await link(owner, order);
  assert.ok((await open(url)).text.includes('class="ad"'));
  await Order.updateOne({ _id: order._id }, { $set: { "tracking.blockingIssues": 1 } });
  const blocked = (await open(url + "?lang=en")).text;
  assert.ok(!blocked.includes('class="ad"') && !/issue|problem/i.test(blocked.replace(/<style>.*?<\/style>/gs, "")), "the internal problem itself is not revealed");
  await Order.updateOne({ _id: order._id }, { $set: { "tracking.blockingIssues": 0, status: "CANCELLED" } });
  assert.ok(!(await open(url)).text.includes('class="ad"'));
  await Advertisement.deleteMany({});
});

test("interactions are counted once per visit, anonymously, and never from previews, robots or other pages", async () => {
  const ad = await publish({ contact: { phones: ["0555 11 22 33"], publicApproved: true } });
  const order = await createOrder();
  const { url } = await link(owner, order);
  const { pathname } = new URL(url);
  const send = (kind, { headers = PHONE, query = "", id = ad._id } = {}) => guest().post(`${pathname}/events${query}`).set(headers).send({ ad: id, kind });
  for (const kind of ["impression", "impression", "phone", "sale", "website"]) ok(await send(kind), 204);
  ok(await send("whatsapp", { query: "?preview=1" }), 204);
  ok(await send("whatsapp", { headers: { "User-Agent": "Googlebot/2.1" } }), 204);
  ok(await send("image", { id: String(new mongoose.Types.ObjectId()) }), 204);
  const rows = await AdvertisementDaily.find().lean();
  assert.equal(rows.length, 1);
  const { impressions, phoneClicks, websiteClicks, whatsappClicks, imageClicks } = rows[0];
  assert.deepEqual({ impressions, phoneClicks, websiteClicks, whatsappClicks, imageClicks }, { impressions: 1, phoneClicks: 1, websiteClicks: 1, whatsappClicks: 0, imageClicks: 0 });
  assert.ok(!JSON.stringify(rows).includes(String(order._id)) && !JSON.stringify(rows).includes(pathname.slice(3)));
  const detail = ok(await owner.get(`/api/advertisements/${ad._id}`));
  assert.equal(detail.totals.phoneClicks, 1);
  assert.equal(detail.byBrand[0].key, "LOGIX");
});

test("advertisement administration is limited by permission, brand and organization", async () => {
  const passwordHash = await bcrypt.hash(password, 4);
  await User.create({ name: "marketer", email: "marketer@tracking.test", passwordHash, role: "EMPLOYEE", businessAccess: ["LOGIX"], permissions: ["advertisements.view", "advertisements.manage"] });
  const marketer = await login("marketer@tracking.test");
  assert.equal((await seller.get("/api/advertisements")).status, 403);
  const mine = ok(await marketer.post("/api/advertisements").send({ name: "Mine", brandCodes: ["LOGIX"] }), 201);
  assert.equal((await marketer.post("/api/advertisements").send({ name: "Too wide", allBrands: true })).status, 403);
  assert.equal((await marketer.post("/api/advertisements").send({ name: "Not mine", brandCodes: ["TAMQO"] })).status, 403);
  assert.equal((await marketer.post(`/api/advertisements/${mine._id}/publish`)).status, 403);
  const [live] = ok(await owner.get("/api/advertisements?status=ACTIVE")).items;
  assert.equal((await marketer.patch(`/api/advertisements/${live._id}`).send({ name: "Changed" })).status, 403);
  assert.deepEqual(ok(await outsider.get("/api/advertisements")).items, []);
  assert.equal((await outsider.get(`/api/advertisements/${live._id}`)).status, 404);
  const preview = ok(await owner.get(`/api/advertisements/${live._id}/preview?lang=fr`));
  assert.ok((await open(preview.url)).text.includes(live.image.url));
});

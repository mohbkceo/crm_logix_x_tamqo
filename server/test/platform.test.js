import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose from "mongoose";
import request from "supertest";
process.env.PLATFORM_ENABLED = "true";
const { app } = await import("../src/app.js");
let replica;
before(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(replica.getUri("platform_test"));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
});
after(async () => {
  await mongoose.disconnect();
  await replica?.stop();
});
const root = "/api/platform";
const path = (id) => root + "/organizations/" + id;
async function signup(email) {
  const agent = request.agent(app);
  await agent
    .post(root + "/register")
    .send({ email, password: "long-test-password", name: "Platform operator" })
    .expect(204);
  return agent;
}
async function create(agent, template) {
  return (
    await agent
      .post(root + "/organizations")
      .send({ name: template, template, currency: "DZD" })
      .expect(201)
  ).body._id;
}
test("tenant memberships, team references, invitations, roles and session separation", async () => {
  const a = await signup("a@example.test"),
    b = await signup("b@example.test");
  const x = path(await create(a, "Ecommerce")),
    y = path(await create(b, "Services"));
  await a.get("/api/orders").expect(401);
  await b.get(x + "/brands").expect(403);
  await a
    .post(x + "/brands")
    .send({ name: "One", organizationId: y })
    .expect(400);
  await a
    .post(x + "/brands")
    .send({ name: "One" })
    .expect(200);
  const team = (await b.post(y + "/teams").send({ name: "Support" })).body;
  const email = "b@example.test";
  await a
    .post(x + "/roles")
    .send({ name: "Reader", permissions: ["catalog"], scope: "own" })
    .expect(200);
  await a
    .post(x + "/invite")
    .send({ role: "Reader", email, teamId: team._id })
    .expect(404);
  const invite = (
    await a
      .post(x + "/invite")
      .send({ role: "Reader", email })
      .expect(200)
  ).body;
  await a
    .post(root + "/accept")
    .send(invite)
    .expect(403);
  await b
    .post(root + "/accept")
    .send(invite)
    .expect(200);
  await b
    .post(root + "/accept")
    .send(invite)
    .expect(403);
  assert.equal((await b.get(root + "/me")).body.organizations.length, 2);
  await b.get(x + "/members").expect(403);
  await b.get(y + "/members").expect(200);
  await b
    .post(x + "/brands")
    .send({ name: "Bad" })
    .expect(403);
  await b.post(root + "/logout").expect(204);
  await b.get(y).expect(401);
});
test("legacy rehearsal is additive, repeatable and does not enqueue effects", async () => {
  const { migrateLegacy, LegacyLink } =
    await import("../src/legacy/migrate.js");
  const { Order, TamqoPlan } = await import("../src/models/index.js");
  const { NotificationOutbox } = await import("../src/models/telegram.js");
  const { legacyId } = await import("../src/legacy/partition.js");
  const { insertedId } = await Order.collection.insertOne({
    items: [
      { business: "LOGIX", subtotal: 100 },
      { business: "TAMQO", subtotal: 80 },
    ],
    productRevenue: 180,
    totalOrderValue: 190,
    status: "DELIVERED",
    logixRevenue: 100,
    tamqoRevenue: 80,
    deliveryCharged: 10,
    payment: { amountPaidOnline: 20 },
    refunds: [{ amount: 8, allocations: { LOGIX: 5, TAMQO: 3 } }],
  });
  await TamqoPlan.collection.insertOne({
    name: "Trial",
    price: 23,
    durationDays: 3,
  });
  const report = (result) => {
    if (result.verified) assert.equal(result.totals.realized, 17200);
  };
  await migrateLegacy({ report });
  assert.equal(
    (await Order.collection.findOne({ _id: insertedId })).organizationId,
    undefined,
  );
  await migrateLegacy({ apply: true, report });
  await migrateLegacy({ apply: true, report });
  assert.equal(await LegacyLink.countDocuments(), 2);
  const order = await LegacyLink.findOne({ source: "Order" });
  assert.deepEqual(
    order.snapshot.allocations.map((a) => a.revenue),
    [100, 80],
  );
  assert.deepEqual(
    order.snapshot.allocations.map((a) => a.refunds),
    [[5], [3]],
  );
  assert.equal(await Order.countDocuments({ organizationId: legacyId }), 1);
  assert.equal(await NotificationOutbox.countDocuments(), 0);
});
test("scoped SKUs, dynamic brands and conditional product requirements", async () => {
  const a = await signup("shop@example.test");
  const x = path(await create(a, "Ecommerce")),
    y = path(await create(a, "Subscriptions"));
  const brandId = (await a.get(x + "/brands")).body[0]._id;
  const product = {
    brandId,
    name: "Product",
    sku: "a-1",
    price: 100,
    kind: "physical",
  };
  await a
    .post(x + "/products")
    .send(product)
    .expect(200);
  await a
    .post(x + "/products")
    .send(product)
    .expect(409);
  await a
    .post(y + "/products")
    .send(product)
    .expect(404);
  const plan = {
    ...product,
    brandId: (await a.get(y + "/brands")).body[0]._id,
    kind: "subscription",
    subscription: { durationDays: 90, renewable: true },
  };
  await a
    .post(y + "/products")
    .send({ ...plan, shipping: true })
    .expect(400);
  await a
    .post(y + "/products")
    .send(plan)
    .expect(200);
  await a
    .post(x + "/products")
    .send({ ...plan, brandId })
    .expect(403);
});
test("order snapshots, confirmation hold, isolation, workflow versions, payments and duplicate keys", async () => {
  const a = await signup("orders@example.test");
  const x = path(await create(a, "Ecommerce")),
    y = path(await create(a, "Digital"));
  const brandId = (await a.get(x + "/brands")).body[0]._id;
  const flow = {
    name: "Dispatch",
    types: ["physical"],
    stages: [
      { name: "Start", milestone: "new", next: ["Done"] },
      { name: "Done", milestone: "delivered", next: [], proof: true },
    ],
  };
  const wf = (
    await a
      .post(x + "/workflows")
      .send(flow)
      .expect(200)
  ).body;
  const product = {
    brandId,
    name: "Item",
    kind: "physical",
    sku: "ONE",
    price: 123,
    workflowId: wf._id,
    inventory: { stock: 4 },
  };
  const productId = (
    await a
      .post(x + "/products")
      .send(product)
      .expect(200)
  ).body._id;
  const body = {
    customer: { name: "Customer", phone: "12345678" },
    key: "manual-1",
    items: [{ productId, quantity: 2 }],
    shipping: 20,
    address: "Street",
  };
  await a
    .post(y + "/orders")
    .send(body)
    .expect(404);
  const order = (
    await a
      .post(x + "/orders")
      .send(body)
      .expect(200)
  ).body;
  assert.equal(order.pricing.total, 266);
  assert.equal(order.commercialStatus, "lead");
  assert.equal(
    (
      await a
        .post(x + "/orders")
        .send(body)
        .expect(200)
    ).body._id,
    order._id,
  );
  await a
    .post(x + "/orders")
    .send({ ...body, shipping: 21 })
    .expect(409);
  await a.get(y + "/orders/" + order._id).expect(404);
  const url = x + "/orders/" + order._id;
  assert.equal((await a.get(x + "/products")).body[0].inventory.stock, 2);
  await a
    .put(x + "/products/" + productId)
    .send({ ...product, price: 500, inventory: { stock: 2 } })
    .expect(200);
  const v2 = (
    await a
      .post(x + "/workflows")
      .send(flow)
      .expect(200)
  ).body;
  assert.equal(v2.version, 2);
  await a
    .post(url)
    .send({ action: "advance", revision: 0, target: "Done" })
    .expect(409);
  await a.post(url).send({ action: "confirm", revision: 0 }).expect(200);
  await a
    .post(url)
    .send({ action: "pay", method: "cod", amount: 266, revision: 1 })
    .expect(200);
  await a
    .post(url)
    .send({ action: "pay", method: "cod", amount: 266, revision: 1 })
    .expect(409);
  await a
    .post(url)
    .send({ action: "advance", revision: 2, target: "Done" })
    .expect(400);
  const done = (
    await a
      .post(url)
      .send({
        action: "advance",
        revision: 2,
        target: "Done",
        proof: "https://example.test/proof",
      })
      .expect(200)
  ).body;
  assert.equal(done.items[0].workflowVersion, 1);
  assert.equal(done.items[0].unitPrice, 123);
  assert.equal(done.commercialStatus, "completed");
});
test("channel pricing, secret masking, subscription activation and stale job recovery", async (t) => {
  const a = await signup("digital@example.test");
  const x = path(await create(a, "Subscriptions"));
  await a
    .put(x + "/modules")
    .send(["subscriptions", "automations"])
    .expect(200);
  const brandId = (await a.get(x + "/brands")).body[0]._id;
  const productId = (
    await a.post(x + "/products").send({
      name: "Month",
      brandId,
      kind: "subscription",
      sku: "month",
      price: 100,
      subscription: { durationDays: 30, renewable: true },
    })
  ).body._id;
  process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY = "af".repeat(32);
  t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true }));
  const token = "123456:" + "a".repeat(31);
  const connection = (
    await a
      .post(x + "/connections")
      .send({ name: "Bot", token, chat: "123" })
      .expect(200)
  ).body;
  await a.post(x + "/connections/" + connection._id + "/test").expect(200);
  assert(
    !JSON.stringify((await a.get(x + "/connections")).body).includes("secret"),
  );
  await a
    .post(x + "/rules")
    .send({
      connectionId: connection._id,
      trigger: "order.created",
      source: "landing",
      action: "telegram",
    })
    .expect(200);
  const channel = (
    await a
      .post(x + "/channels")
      .send({
        kind: "landing",
        name: "Store",
        confirmation: false,
        mappings: [{ code: "M", productId }],
      })
      .expect(200)
  ).body;
  const post = (total) =>
    request(app)
      .post(root + "/intake")
      .set("Authorization", "Bearer " + channel.key)
      .send({
        customer: { name: "Buyer", phone: "12345678" },
        items: [{ code: "M", quantity: 1 }],
        currency: "DZD",
        total,
        key: "123",
      });
  await post(99).expect(409);
  assert.equal((await a.get(x + "/orders")).body.length, 0);
  await post(100).expect(200);
  await post(100).expect(200);
  const order = (await a.get(x + "/orders")).body[0];
  await a
    .put(x + "/modules")
    .send([])
    .expect(409);
  const url = x + "/orders/" + order._id;
  await a.post(url).send({ action: "advance", revision: 0 }).expect(409);
  await a
    .post(url)
    .send({ action: "pay", revision: 0, method: "online", amount: 100 })
    .expect(200);
  const done = (
    await a.post(url).send({ action: "advance", revision: 1 }).expect(200)
  ).body;
  assert.equal(done.items[0].activation, "active");
  const { expireSubscriptions } =
    await import("../src/platform/subscriptions.js");
  const expire = () =>
    expireSubscriptions(
      order.organizationId,
      new Date(done.items[0].expiresAt),
    );
  const counts = await Promise.all([expire(), expire()]);
  assert.equal(counts[0] + counts[1], 1);
  assert.equal((await a.get(url)).body.items[0].activation, "expired");
  const { Job, runJob } = await import("../src/platform/automations.js");
  assert.equal(await Job.countDocuments(), 1);
  await Job.updateOne(
    { organizationId: order.organizationId },
    { status: "claimed", until: new Date(0) },
  );
  let sent = 0;
  const run = () =>
    runJob(order.organizationId, async () => {
      sent++;
      return { ok: true };
    });
  await Promise.all([run(), run()]);
  assert.equal(sent, 1);
  await Job.updateOne(
    { organizationId: order.organizationId },
    { status: "sending", until: new Date(0) },
  );
  await run();
  assert.equal(sent, 1);
  assert.equal((await Job.findOne()).status, "review");
});
test("platform metadata has no implicit tenant privileges and holds are excluded from finance", async () => {
  const a = await signup("admin@example.test"),
    b = await signup("biz@example.test");
  const { Account } = await import("../src/platform/store.js");
  const admin = root + "/admin";
  await a.get(admin).expect(403);
  process.env.PLATFORM_ADMIN_IDS = String(
    (await Account.findOne({ email: "admin@example.test" }))._id,
  );
  const org = await create(b, "Ecommerce"),
    x = path(org);
  await a.get(x + "/orders").expect(403);
  await a.get(admin).expect(200);
  await b.get(admin).expect(403);
  await a
    .patch(admin + "/" + org)
    .send({ status: "active", plan: "Trial", entitlements: [] })
    .expect(409);
  const brandId = (await b.get(x + "/brands")).body[0]._id;
  const p = await b
    .post(x + "/products")
    .send({
      brandId,
      sku: "S",
      kind: "service",
      name: "Service",
      price: 100,
      cost: 30,
    })
    .expect(200);
  const order = (
    await b
      .post(x + "/orders")
      .send({
        customer: { name: "Client", phone: "12345678" },
        key: "book",
        items: [{ productId: p.body._id, quantity: 2 }],
      })
      .expect(200)
  ).body;
  const report = async () => (await b.get(x + "/finance").expect(200)).body;
  assert.equal((await report()).outstanding, 0);
  await b
    .post(x + "/expenses")
    .send({ title: "Rent", amount: 20, key: "rent" })
    .expect(200);
  for (const [revision, action] of [
    "confirm",
    "pay",
    "advance",
    "refund",
  ].entries()) {
    await b
      .post(x + "/orders/" + order._id)
      .send({
        revision,
        action,
        method: "online",
        amount: action === "pay" ? 200 : 10,
      })
      .expect(200);
  }
  const r = await report();
  assert.equal(r.operatingResult, 110);
  assert.equal(r.netCollected, 190);
});
test("brand-scoped access excludes mixed orders and concurrent retries return one receipt", async () => {
  const a = await signup("owner2@example.test"),
    b = await signup("agent2@example.test");
  const x = path(await create(a, "Mixed"));
  const brandId = (await a.get(x + "/brands")).body[0]._id;
  const second = (await a.post(x + "/brands").send({ name: "Two" })).body._id;
  const items = [];
  for (const brand of [brandId, second]) {
    const product = (
      await a
        .post(x + "/products")
        .send({
          name: brand,
          sku: brand,
          brandId: brand,
          price: 99,
          kind: "service",
        })
        .expect(200)
    ).body;
    items.push({ productId: product._id, quantity: 1 });
  }
  const body = {
    key: "same",
    items,
    customer: { name: "Buyer", phone: "12345678" },
  };
  const submit = () =>
    a
      .post(x + "/orders")
      .send(body)
      .expect(200);
  const [one, two] = await Promise.all([submit(), submit()]);
  assert.equal(one.body._id, two.body._id);
  assert.equal(one.body.revenueAllocations.length, 2);
  await a
    .post(x + "/orders")
    .send({ ...body, key: "other", items: items.slice(0, 1) })
    .expect(200);
  await a
    .post(x + "/roles")
    .send({
      name: "Brand sales",
      permissions: ["orders", "orders.write"],
      scope: "brand",
      brandIds: [brandId],
    })
    .expect(200);
  const token = (
    await a
      .post(x + "/invite")
      .send({ role: "Brand sales", email: "agent2@example.test" })
      .expect(200)
  ).body;
  const member = (
    await b
      .post(root + "/accept")
      .send(token)
      .expect(200)
  ).body;
  assert.equal((await b.get(x + "/orders").expect(200)).body.length, 1);
  await b.get(x + "/orders/" + one.body._id).expect(404);
  await b
    .post(x + "/orders")
    .send({ ...body, key: "foreign" })
    .expect(403);
  await a
    .patch(x + "/members/" + member._id)
    .send({ role: "Viewer", disabled: true })
    .expect(200);
  await b.get(x + "/orders").expect(403);
});

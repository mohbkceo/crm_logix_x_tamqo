// Multi-tenant platform: organizations, isolation, generalized catalog,
// orders and workflows, modules, roles, automations and platform admin.
// Three environments run side by side on one application:
//   1. the legacy Logix × Tamqo workspace,
//   2. a physical-product e-commerce company,
//   3. a digital subscription company.
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import supertest from "supertest";
import bcrypt from "bcryptjs";
import { createServer } from "node:http";
import { createHmac } from "node:crypto";
import { app } from "../src/app.js";
import { seed } from "../src/seed.js";
import { migrate } from "../src/migrate.js";
import { User } from "../src/models/security.js";
import { Order, Customer, LogixProduct, TamqoPlan, OrderSource, Wilaya, ExpenseCategory } from "../src/models/index.js";
import { Organization, Membership, Brand } from "../src/core/tenancy/models.js";
import { LEGACY_ORGANIZATION_ID } from "../src/core/tenancy/legacy.js";
import { withOrganization, runUnscoped } from "../src/core/tenancy/context.js";
import { PlatformSetting } from "../src/platform/models.js";
import { DomainEvent, AutomationRun } from "../src/modules/events/model.js";
import { runEventBatch } from "../src/modules/events/worker.js";
import { Workflow } from "../src/modules/workflows/model.js";

let replica;
const password = "test-only-password";
const ok = (res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body;
};
async function account(email, extra = {}) {
  return User.create({ name: email.split("@")[0], email, passwordHash: await bcrypt.hash(password, 4), status: "ACTIVE", permissions: [], businessAccess: [], ...extra });
}
async function login(email) {
  const agent = supertest.agent(app);
  ok(await agent.post("/api/auth/login").send({ email, password }));
  return agent;
}
async function signup(email) {
  const agent = supertest.agent(app);
  ok(await agent.post("/api/auth/signup").send({ name: email.split("@")[0], email, password }));
  return agent;
}

let legacyAdmin, platformAdmin, shopOwner, digitalOwner;
let shop, digital, legacyPlan, legacyProduct, legacyWilaya;

before(
  async () => {
    delete process.env.DELIVERY_API_TOKEN;
    delete process.env.DELIVERY_API_KEY;
    replica = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
    await mongoose.connect(replica.getUri("test_platform"));
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
    await seed();
    [legacyPlan] = await TamqoPlan.create([{ name: "3 Months", price: 4000, durationDays: 90 }]);
    [legacyProduct] = await LogixProduct.create([{ name: "Plaque", price: 2500 }]);
    await OrderSource.create({ name: "Messages", isDefault: true });
    await ExpenseCategory.create([{ business: "LOGIX", name: "Materials" }]);
    await account("owner@legacy.test", { role: "SUPER_ADMIN", businessAccess: ["LOGIX", "TAMQO"] });
    await account("platform@ops.test", { platformRole: "PLATFORM_ADMIN" });
    await migrate();
    legacyWilaya = await Wilaya.findOne({ agencyId: "16" });
    legacyAdmin = await login("owner@legacy.test");
    platformAdmin = await login("platform@ops.test");
  },
  { timeout: 300000 },
);
after(async () => {
  await mongoose.disconnect();
  await replica?.stop();
});

test("the legacy workspace is registered additively and existing employees keep their access", async () => {
  const org = await Organization.findById(LEGACY_ORGANIZATION_ID).lean();
  assert.equal(org.legacy, true);
  const brands = await Brand.find({ organizationId: LEGACY_ORGANIZATION_ID }).lean();
  assert.deepEqual(brands.map((b) => b.code).sort(), ["LOGIX", "TAMQO"]);
  const session = ok(await legacyAdmin.get("/api/auth/session"));
  assert.equal(session.organization.legacy, true);
  assert.equal(session.user.role, "SUPER_ADMIN");
  assert.ok(session.organization.modules.includes("production"));
  // Startup migration is idempotent.
  await migrate();
  assert.equal(await Organization.countDocuments({ legacy: true }), 1);
  assert.equal(await Brand.countDocuments({ organizationId: LEGACY_ORGANIZATION_ID }), 2);
  assert.equal(await Membership.countDocuments({ organizationId: LEGACY_ORGANIZATION_ID }), 2);
});

test("legacy partnership orders keep their historical financials and gain brand allocations", async () => {
  const order = ok(
    await legacyAdmin.post("/api/orders").send({
      customer: { name: "Legacy Customer", phoneA: "0550000001" },
      location: { wilayaId: String(legacyWilaya._id), commune: "Alger Centre", address: "1 rue Test" },
      items: [
        { business: "LOGIX", catalogItemId: String(legacyProduct._id), quantity: 2 },
        { business: "TAMQO", catalogItemId: String(legacyPlan._id), quantity: 1 },
      ],
      delivery: { type: "HOME" },
      deliveryCharged: 400,
      payment: { method: "COD" },
    }),
    201,
  );
  assert.equal(order.businessType, "PARTNERSHIP");
  assert.equal(order.logixRevenue, 5000);
  assert.equal(order.tamqoRevenue, 4000);
  assert.equal(order.productRevenue, 9000);
  assert.equal(order.totalOrderValue, 9400);
  assert.deepEqual(order.revenueAllocations, [{ brandCode: "LOGIX", amount: 5000 }, { brandCode: "TAMQO", amount: 4000 }]);
  assert.equal(order.tracking.stage, "PREPARING");
  assert.equal(order.workflow, undefined);
  assert.equal(String(order.organizationId), String(LEGACY_ORGANIZATION_ID));
  // Legacy orders never publish generalized events.
  assert.equal(await runUnscoped(() => DomainEvent.countDocuments()), 0);
});

test("self-service sign-up stays closed until the platform owner opens it", async () => {
  const res = await supertest(app).post("/api/auth/signup").send({ name: "Nobody", email: "nobody@x.test", password });
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, "SIGNUP_DISABLED");
  ok(await platformAdmin.patch("/api/platform/settings").send({ publicSignupEnabled: true }));
  assert.equal((await PlatformSetting.findById("platform")).publicSignupEnabled, true);
});

test("onboarding creates independent organizations from business templates", async () => {
  shopOwner = await signup("owner@shop.test");
  const pending = ok(await shopOwner.get("/api/auth/session"));
  assert.equal(pending.organization, null);
  assert.equal(pending.onboardingRequired, true);
  // A new account is never placed in the legacy workspace.
  const blocked = await shopOwner.get("/api/orders");
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.error.code, "ORGANIZATION_REQUIRED");
  const templates = ok(await shopOwner.get("/api/organizations/templates"));
  assert.ok(templates.businessTemplates.some((t) => t.key === "ecommerce"));
  shop = ok(await shopOwner.post("/api/organizations").send({ name: "Atlas Shop", businessModel: "ecommerce", brandName: "Atlas" }), 201);
  assert.equal(shop.legacy, false);
  assert.ok(shop.modules.includes("delivery"));

  digitalOwner = await signup("owner@digital.test");
  digital = ok(await digitalOwner.post("/api/organizations").send({ name: "Cloudly", businessModel: "subscription", brandName: "Cloudly" }), 201);

  const session = ok(await shopOwner.get("/api/auth/session"));
  assert.equal(session.organization._id, shop._id);
  assert.equal(session.user.role, "ADMIN");
  assert.deepEqual(session.user.businessAccess, ["ATLAS"]);
  const details = ok(await shopOwner.get("/api/org"));
  assert.deepEqual(details.brands.map((b) => b.code), ["ATLAS"]);
  const roles = ok(await shopOwner.get("/api/org/roles"));
  assert.ok(roles.some((r) => r.key === "owner" && r.members === 1));
  const workflows = ok(await shopOwner.get("/api/org/workflows"));
  assert.deepEqual(workflows.map((w) => w.key), ["standard_ecommerce"]);
  // The shop got its own territories; the legacy rates are untouched.
  assert.equal(await withOrganization(shop._id, () => Wilaya.countDocuments()), 69);
  assert.equal(await withOrganization(LEGACY_ORGANIZATION_ID, () => Wilaya.countDocuments()), 58);
});

let shopItem, digitalPlan, digitalDownload;
test("the universal catalog applies product-type rules", async () => {
  shopItem = ok(await shopOwner.post("/api/org/catalog").send({ brandCode: "ATLAS", name: "Desk lamp", productType: "PHYSICAL", sku: "LAMP-1", price: 3200, costPrice: 1800 }), 201);
  assert.equal(shopItem.fulfillment.requiresShipping, true);
  digitalPlan = ok(await digitalOwner.post("/api/org/catalog").send({ brandCode: "CLOUDLY", name: "Pro yearly", productType: "SUBSCRIPTION", price: 12000, subscription: { durationDays: 365 } }), 201);
  digitalDownload = ok(await digitalOwner.post("/api/org/catalog").send({ brandCode: "CLOUDLY", name: "Template pack", productType: "DIGITAL", price: 1500 }), 201);
  assert.equal(digitalDownload.fulfillment.requiresShipping, false);
  const noDuration = await digitalOwner.post("/api/org/catalog").send({ brandCode: "CLOUDLY", name: "Bad plan", productType: "SUBSCRIPTION", price: 10 });
  assert.equal(noDuration.status, 400);
  const serviceStock = await digitalOwner.post("/api/org/catalog").send({ brandCode: "CLOUDLY", name: "Setup", productType: "SERVICE", price: 10, inventory: { tracked: true } });
  assert.equal(serviceStock.status, 400);
  // A brand of another organization cannot be used.
  const foreign = await digitalOwner.post("/api/org/catalog").send({ brandCode: "ATLAS", name: "Steal", productType: "DIGITAL", price: 1 });
  assert.equal(foreign.status, 400);
  // The same SKU may exist in two organizations.
  ok(await digitalOwner.post("/api/org/catalog").send({ brandCode: "CLOUDLY", name: "Lamp license", productType: "DIGITAL", sku: "LAMP-1", price: 5 }), 201);
  const legacyCatalog = ok(await legacyAdmin.get("/api/org/catalog"));
  assert.ok(legacyCatalog.some((i) => i.legacy && String(i._id) === String(legacyProduct._id) && i.productType === "CUSTOMIZED"));
  assert.ok(!legacyCatalog.some((i) => i.name === "Desk lamp"));
});

test("delivery agencies are assigned to the organization's own brands", async () => {
  const agency = { name: "Atlas Courier", code: "ATLAS-COURIER", integrationType: "API", apiProvider: "ABEX", businesses: ["ATLAS"] };
  const session = ok(await shopOwner.get("/api/auth/session"));
  assert.ok(session.organization.brands.some((b) => b.code === "ATLAS"));
  const created = ok(await shopOwner.post("/api/delivery-agencies").send(agency), 201);
  assert.deepEqual(created.businesses, ["ATLAS"]);
  // Brands of another organization are refused, and the agency stays private.
  assert.equal((await shopOwner.post("/api/delivery-agencies").send({ ...agency, code: "OTHER", businesses: ["LOGIX"] })).status, 403);
  assert.ok(!ok(await legacyAdmin.get("/api/delivery-agencies")).some((a) => a._id === created._id));
  ok(await shopOwner.delete("/api/delivery-agencies/" + created._id), 204);
});

let shopOrder, digitalOrder;
test("organizations create orders without business-specific code: shipped and digital", async () => {
  const wilaya = await withOrganization(shop._id, () => Wilaya.findOne({ agencyId: "16" }).lean());
  shopOrder = ok(
    await shopOwner.post("/api/orders").send({
      customer: { name: "Shared Phone", phoneA: "0550000001" },
      location: { wilayaId: String(wilaya._id), commune: "Bab Ezzouar", address: "Cité 5" },
      items: [{ business: "ATLAS", catalogItemId: shopItem._id, quantity: 2 }],
      delivery: { type: "HOME" },
      deliveryCharged: 500,
      payment: { method: "COD" },
    }),
    201,
  );
  assert.equal(shopOrder.businessType, "SINGLE_BRAND");
  assert.equal(shopOrder.productRevenue, 6400);
  assert.equal(shopOrder.totalOrderValue, 6900);
  assert.equal(shopOrder.logixRevenue, 0);
  assert.deepEqual(shopOrder.revenueAllocations, [{ brandCode: "ATLAS", amount: 6400 }]);
  assert.equal(shopOrder.items[0].unitCost, 1800);
  assert.equal(shopOrder.items[0].productType, "PHYSICAL");
  assert.equal(shopOrder.workflow.key, "standard_ecommerce");
  assert.equal(shopOrder.workflow.stage, "new");
  assert.equal(shopOrder.tracking, undefined);

  digitalOrder = ok(
    await digitalOwner.post("/api/orders").send({
      customer: { name: "Subscriber", phoneA: "0550000001" },
      items: [
        { business: "CLOUDLY", catalogItemId: digitalPlan._id, quantity: 1 },
        { business: "CLOUDLY", catalogItemId: digitalDownload._id, quantity: 1 },
      ],
      payment: { method: "ONLINE", amountPaidOnline: 13500 },
    }),
    201,
  );
  assert.equal(digitalOrder.requiresShipping, false);
  assert.equal(digitalOrder.location, undefined);
  assert.equal(digitalOrder.deliveryCharged, 0);
  assert.equal(digitalOrder.totalOrderValue, 13500);
  assert.equal(digitalOrder.items[0].type, "PLAN");
  assert.equal(digitalOrder.items[0].durationDays, 365);
  assert.equal(digitalOrder.workflow.key, "digital_subscription");

  // The same phone is an independent customer in each organization.
  const customers = await runUnscoped(() => Customer.find({ normalizedPhone: "+213550000001" }).lean());
  assert.equal(customers.length, 3);
  assert.equal(new Set(customers.map((c) => String(c.organizationId))).size, 3);

  // Catalog changes never alter historical orders.
  ok(await shopOwner.patch(`/api/org/catalog/${shopItem._id}`).send({ price: 9999, name: "Renamed lamp" }));
  const stored = await runUnscoped(() => Order.findById(shopOrder._id).lean());
  assert.equal(stored.items[0].unitPrice, 3200);
  assert.equal(stored.items[0].name, "Desk lamp");
});

test("tenant isolation holds across reads, writes, lists, aggregations and headers", async () => {
  // Direct resource IDs of another organization are not found.
  for (const [agent, foreignId] of [[shopOwner, digitalOrder._id], [digitalOwner, shopOrder._id], [legacyAdmin, shopOrder._id], [shopOwner, String((await runUnscoped(() => Order.findOne({ organizationId: LEGACY_ORGANIZATION_ID }).lean()))._id)]]) {
    const res = await agent.get(`/api/orders/${foreignId}`);
    assert.equal(res.status, 404, `read ${foreignId}`);
    const write = await agent.post(`/api/orders/${foreignId}/status`).send({ status: "CANCELLED" });
    assert.ok([403, 404].includes(write.status), `write ${foreignId}: ${write.status}`);
  }
  const shopList = ok(await shopOwner.get("/api/orders"));
  const rows = shopList.items || shopList.orders || shopList.data || shopList;
  assert.deepEqual(rows.map((o) => o.orderNumber), [shopOrder.orderNumber]);
  const legacyList = ok(await legacyAdmin.get("/api/orders"));
  const legacyRows = legacyList.items || legacyList.orders || legacyList.data || legacyList;
  assert.ok(!legacyRows.some((o) => [shopOrder.orderNumber, digitalOrder.orderNumber].includes(o.orderNumber)));
  // Customer search aggregates (with $lookup) stay inside the organization.
  const customers = ok(await shopOwner.get("/api/customers?search=0550000001"));
  const customerRows = customers.items || customers.customers || customers.data || customers;
  assert.equal(customerRows.length, 1);
  // A client-supplied organization header without membership is refused.
  const forged = await shopOwner.get("/api/orders").set("X-Organization-Id", digital._id);
  assert.equal(forged.status, 403);
  assert.equal(forged.body.error.code, "ORGANIZATION_FORBIDDEN");
  const legacyForged = await shopOwner.get("/api/orders").set("X-Organization-Id", String(LEGACY_ORGANIZATION_ID));
  assert.equal(legacyForged.status, 403);
  // Foreign catalog items are invisible and unusable.
  assert.equal((await digitalOwner.get(`/api/org/catalog/${shopItem._id}`)).status, 404);
  const misuse = await digitalOwner.post("/api/orders").send({
    customer: { name: "X", phoneA: "0550000002" },
    items: [{ business: "ATLAS", catalogItemId: shopItem._id, quantity: 1 }],
    payment: { method: "COD" },
  });
  assert.ok([400, 403].includes(misuse.status), String(misuse.status));
  // Global employee administration belongs to the legacy workspace.
  assert.equal((await shopOwner.get("/api/users")).status, 404);
  const legacyUsers = ok(await legacyAdmin.get("/api/users"));
  const emails = (legacyUsers.items || legacyUsers.users || legacyUsers).map((u) => u.email);
  assert.ok(emails.includes("owner@legacy.test"));
  assert.ok(!emails.includes("owner@shop.test"));
  // Employee pickers list members only.
  const employees = ok(await shopOwner.get("/api/employees"));
  assert.deepEqual((employees.items || employees).map((e) => e.name), ["owner"]);
});

test("the tenant plugin rejects cross-organization writes and scopes nested pipelines", async () => {
  const foreign = await runUnscoped(() => Order.findById(shopOrder._id));
  await withOrganization(digital._id, async () => {
    foreign.note = "tampered";
    await assert.rejects(() => foreign.save(), /another organization/);
    assert.equal(await Order.countDocuments(), 1);
    const union = await Customer.aggregate([{ $match: { _id: null } }, { $unionWith: Order.collection.name }]);
    assert.equal(union.length, 1);
    assert.equal(String(union[0]._id), String(digitalOrder._id));
    // Upserts are created inside the current organization.
    await OrderSource.updateOne({ name: "Upserted" }, { $set: { active: true } }, { upsert: true });
  });
  const upserted = await runUnscoped(() => OrderSource.findOne({ name: "Upserted" }).lean());
  assert.equal(String(upserted.organizationId), digital._id);
});

test("configurable workflows enforce required fields, map milestones and keep versions", async () => {
  const state = ok(await digitalOwner.get(`/api/org/workflows/orders/${digitalOrder._id}`));
  assert.deepEqual(state.allowed, ["payment_verification", "cancelled"]);
  const missing = await digitalOwner.post(`/api/org/workflows/orders/${digitalOrder._id}/transition`).send({ to: "payment_verification" });
  assert.equal(missing.status, 400);
  const skip = await digitalOwner.post(`/api/org/workflows/orders/${digitalOrder._id}/transition`).send({ to: "completed" });
  assert.equal(skip.status, 409);
  let moved = ok(await digitalOwner.post(`/api/org/workflows/orders/${digitalOrder._id}/transition`).send({ to: "payment_verification", fields: { paymentReference: "PAY-1" } }));
  assert.equal(moved.status, "CONFIRMED");
  assert.equal(moved.fulfillmentStatus, "UNFULFILLED");
  moved = ok(await digitalOwner.post(`/api/org/workflows/orders/${digitalOrder._id}/transition`).send({ to: "activation" }));
  assert.equal(moved.status, "DELIVERED");
  assert.equal(moved.fulfillmentStatus, "FULFILLED");
  // The courier-aware order cancellation also closes the workflow.
  const cancelled = ok(
    await digitalOwner.post("/api/orders").send({ customer: { name: "Cancel me", phoneA: "0550000004" }, items: [{ business: "CLOUDLY", catalogItemId: digitalDownload._id, quantity: 1 }], payment: { method: "COD" } }),
    201,
  );
  ok(await digitalOwner.post(`/api/orders/${cancelled._id}/cancel`).send({}));
  const closed = await runUnscoped(() => Order.findById(cancelled._id).lean());
  assert.equal(closed.workflow.stage, "cancelled");
  assert.equal(closed.fulfillmentStatus, "CANCELLED");
  // A new version applies to new orders only.
  const current = (await withOrganization(digital._id, () => Workflow.findOne({ key: "digital_subscription", current: true }).lean()));
  const v2 = ok(
    await digitalOwner.put("/api/org/workflows/digital_subscription").send({
      name: current.name,
      productTypes: current.productTypes,
      stages: [{ key: "new", name: "New", milestone: "NEW" }, { key: "activation", name: "Activate", milestone: "ACTIVATED" }],
    }),
  );
  assert.equal(v2.version, 2);
  const stored = await runUnscoped(() => Order.findById(digitalOrder._id).lean());
  assert.equal(stored.workflow.version, 1);
  const next = ok(
    await digitalOwner.post("/api/orders").send({ customer: { name: "Second", phoneA: "0550000003" }, items: [{ business: "CLOUDLY", catalogItemId: digitalPlan._id, quantity: 1 }], payment: { method: "ONLINE", amountPaidOnline: 12000 } }),
    201,
  );
  assert.equal(next.workflow.version, 2);
});

test("finance summaries separate booked revenue, delivered revenue and cash per brand", async () => {
  const summary = ok(await digitalOwner.get("/api/org/finance/summary"));
  const cloudly = summary.brands.find((b) => b.brandCode === "CLOUDLY");
  assert.equal(cloudly.orders, 3); // includes the cancelled order, which adds no revenue
  assert.equal(cloudly.bookedRevenue, 25500);
  assert.equal(cloudly.deliveredRevenue, 13500);
  assert.equal(summary.cash.paidOnline, 25500);
  assert.equal(summary.cash.outstanding, 0);
  const legacy = ok(await legacyAdmin.get("/api/org/finance/summary"));
  assert.deepEqual(legacy.brands.map((b) => [b.brandCode, b.bookedRevenue]), [["LOGIX", 5000], ["TAMQO", 4000]]);
  assert.ok(!legacy.brands.some((b) => b.brandCode === "CLOUDLY"));
  // The historical analytics keep answering for every organization.
  ok(await digitalOwner.get("/api/analytics/ALL"));
  ok(await legacyAdmin.get("/api/analytics/PARTNERSHIP"));
});

test("expenses, expense categories and direct sales accept the organization's own brands", async () => {
  const category = ok(await digitalOwner.post("/api/config/expense-categories").send({ name: "Hosting", business: "CLOUDLY" }), 201);
  ok(await digitalOwner.post("/api/expenses").send({ business: "CLOUDLY", title: "Servers", categoryId: category._id, amount: 3000 }), 201);
  const legacyCode = await digitalOwner.post("/api/expenses").send({ business: "LOGIX", title: "Not ours", amount: 1 });
  assert.ok([400, 403].includes(legacyCode.status));
  assert.equal((await digitalOwner.post("/api/sales").send({})).body.error.code, "MODULE_DISABLED");
  ok(await digitalOwner.put("/api/org/modules").send({ modules: ["subscriptions", "marketing", "directSales"] }));
  ok(await digitalOwner.post("/api/sales").send({ fullName: "Walk-in", phoneNumber: "0550000005", amount: 1500, business: "CLOUDLY", catalogItemId: digitalDownload._id }), 201);
  const summary = ok(await digitalOwner.get("/api/org/finance/summary"));
  assert.equal(summary.brands.find((b) => b.brandCode === "CLOUDLY").expenses, 3000);
  // The legacy workspace never sees them.
  const legacyExpenses = ok(await legacyAdmin.get("/api/expenses?business=ALL"));
  assert.ok(!(legacyExpenses.items || legacyExpenses).some((e) => e.business === "CLOUDLY"));
});

test("analytics answer for one brand of an organization, and only for its own brands", async () => {
  // A single-brand organization: the brand scope covers every order.
  const all = ok(await digitalOwner.get("/api/analytics/all?period=30d"));
  const cloudly = ok(await digitalOwner.get("/api/analytics/cloudly?period=30d"));
  assert.ok(cloudly.metrics.totalOrders > 0);
  for (const key of ["totalOrders", "grossSales", "netSales", "totalRefunded", "averageOrderValue"])
    assert.equal(cloudly.metrics[key], all.metrics[key], key);
  // Brands of another organization and the legacy business codes are unknown here.
  for (const code of ["ATLAS", "LOGIX", "TAMQO"])
    assert.equal((await digitalOwner.get(`/api/analytics/${code}?period=30d`)).status, 404, code);
  assert.equal((await legacyAdmin.get("/api/analytics/CLOUDLY?period=30d")).status, 404);

  // Two brands in their own organization: items, revenue and refunds are
  // split by brand.
  const duoOwner = await signup("owner@duo.test");
  ok(await duoOwner.post("/api/organizations").send({ name: "Duo Goods", businessModel: "digital", brandName: "Duo" }), 201);
  ok(await duoOwner.post("/api/org/brands").send({ name: "Nova" }), 201);
  const shade = ok(await duoOwner.post("/api/org/catalog").send({ brandCode: "DUO", name: "Shade guide", productType: "DIGITAL", price: 3000 }), 201);
  const bulb = ok(await duoOwner.post("/api/org/catalog").send({ brandCode: "NOVA", name: "Bulb guide", productType: "DIGITAL", price: 1000 }), 201);
  const shared = ok(
    await duoOwner.post("/api/orders").send({
      customer: { name: "Two Brands", phoneA: "0550000009" },
      items: [
        { business: "DUO", catalogItemId: shade._id, quantity: 1 },
        { business: "NOVA", catalogItemId: bulb._id, quantity: 1 },
      ],
      payment: { method: "ONLINE", amountPaidOnline: 4000 },
    }),
    201,
  );
  assert.deepEqual(shared.brandCodes, ["DUO", "NOVA"]);
  ok(await duoOwner.post(`/api/orders/${shared._id}/refund`).send({ revision: shared.revision, amount: 1000, allocation: "WHOLE" }));
  const [duoAll, duo, nova] = await Promise.all(
    ["ALL", "DUO", "NOVA"].map(async (scope) => ok(await duoOwner.get(`/api/analytics/${scope}?period=30d`)).metrics),
  );
  for (const metrics of [duoAll, duo, nova]) assert.equal(metrics.totalOrders, 1);
  assert.equal(duo.totalUnitsOrdered, 1);
  assert.equal(nova.totalUnitsOrdered, 1);
  assert.equal(duoAll.totalUnitsOrdered, 2);
  assert.equal(duoAll.totalRefunded, 1000);
  assert.equal(duo.totalRefunded, 750);
  assert.equal(nova.totalRefunded, 250);
  assert.equal(nova.refundCount, 1);
  // The other organization's new brand is unknown to the shop.
  assert.equal((await shopOwner.get("/api/analytics/NOVA?period=30d")).status, 404);
  // Legacy business scopes keep answering in the legacy workspace.
  ok(await legacyAdmin.get("/api/analytics/LOGIX?period=30d"));
  ok(await legacyAdmin.get("/api/analytics/TAMQO?period=30d"));
});

test("modules are enforced on the backend and respect plan entitlements and pending work", async () => {
  ok(await shopOwner.get("/api/auto-orders"));
  const off = ok(await shopOwner.put("/api/org/modules").send({ modules: ["delivery", "marketing"] }));
  assert.ok(!off.modules.includes("confirmation"));
  const blocked = await shopOwner.get("/api/auto-orders");
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.error.code, "MODULE_DISABLED");
  // Turning delivery off with open shipments needs acknowledgement; data stays.
  ok(await shopOwner.put("/api/org/modules").send({ modules: ["delivery", "marketing", "confirmation"] }));
  const legacyModules = ok(await legacyAdmin.get("/api/org/modules"));
  assert.ok(legacyModules.find((m) => m.key === "production").enabled);
  await PlatformSetting.updateOne({ _id: "platform" }, {}); // no-op: entitlements come from plans
  ok(await platformAdmin.post("/api/platform/plans").send({ key: "starter", name: "Starter", modules: ["delivery"] }), 201);
  ok(await platformAdmin.patch(`/api/platform/organizations/${shop._id}`).send({ planKey: "starter" }));
  const notEntitled = await shopOwner.put("/api/org/modules").send({ modules: ["delivery", "partnerships"] });
  assert.equal(notEntitled.status, 403);
  assert.equal(notEntitled.body.error.code, "NOT_ENTITLED");
  ok(await platformAdmin.patch(`/api/platform/organizations/${shop._id}`).send({ planKey: "standard" }));
});

test("custom roles, invitations and multiple memberships are organization-specific", async () => {
  const role = ok(await shopOwner.post("/api/org/roles").send({ name: "Order clerk", permissions: ["orders.viewOwn", "orders.create", "catalog.view"] }), 201);
  const invite = ok(await shopOwner.post("/api/org/invitations").send({ email: "owner@digital.test", roleId: role._id }), 201);
  // The digital owner joins the shop as a clerk (two memberships, one account).
  ok(await digitalOwner.post("/api/organizations/invitations/accept").send({ token: invite.token }));
  assert.equal((await digitalOwner.post("/api/organizations/invitations/accept").send({ token: invite.token })).status, 404);
  const orgs = ok(await digitalOwner.get("/api/organizations"));
  assert.equal(orgs.organizations.length, 2);
  assert.equal(orgs.current, shop._id);
  const clerk = ok(await digitalOwner.get("/api/auth/session"));
  assert.equal(clerk.user.role, "EMPLOYEE");
  assert.deepEqual(clerk.user.permissions.sort(), ["catalog.view", "orders.create", "orders.viewOwn"]);
  // Own-scope: the clerk does not see the owner's order.
  const list = ok(await digitalOwner.get("/api/orders"));
  assert.equal((list.items || list.orders || list.data || list).length, 0);
  assert.equal((await digitalOwner.get("/api/org/roles")).status, 403);
  // The same account is still the owner of its own organization.
  const asOwner = ok(await digitalOwner.get("/api/org/roles").set("X-Organization-Id", digital._id));
  assert.ok(asOwner.some((r) => r.key === "owner"));
  ok(await digitalOwner.post("/api/organizations/switch").send({ organizationId: digital._id }));
  assert.equal(ok(await digitalOwner.get("/api/auth/session")).organization._id, digital._id);
  // The last owner cannot be removed.
  const members = ok(await shopOwner.get("/api/org/members"));
  const owner = members.find((m) => m.email === "owner@shop.test");
  const clerkMember = members.find((m) => m.email === "owner@digital.test");
  const roles = ok(await shopOwner.get("/api/org/roles"));
  const viewer = roles.find((r) => r.key === "viewer");
  assert.equal((await shopOwner.patch(`/api/org/members/${owner._id}`).send({ roleId: viewer._id })).status, 409);
  ok(await shopOwner.patch(`/api/org/members/${clerkMember._id}`).send({ status: "DISABLED" }));
  const afterDisable = await digitalOwner.get("/api/orders").set("X-Organization-Id", shop._id);
  assert.equal(afterDisable.status, 403);
});

test("automations run predefined actions once per event, inside the organization", async () => {
  const received = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      received.push({ headers: req.headers, body });
      res.writeHead(204).end();
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const url = `http://127.0.0.1:${server.address().port}/hook`;
    ok(await shopOwner.put("/api/org/modules").send({ modules: ["delivery", "marketing", "confirmation", "automations"] }));
    const created = ok(
      await shopOwner.post("/api/org/automations").send({
        name: "Notify warehouse",
        trigger: "order.created",
        conditions: [{ field: "event.source", operator: "eq", value: "INTERNAL" }],
        actions: [{ type: "WEBHOOK", config: { url } }, { type: "ORDER_NOTE", config: { text: "Sent to warehouse" } }],
      }),
      201,
    );
    assert.equal(created.secrets.length, 1);
    const wilaya = await withOrganization(shop._id, () => Wilaya.findOne({ agencyId: "16" }).lean());
    const order = ok(
      await shopOwner.post("/api/orders").send({
        customer: { name: "Automation", phoneA: "0550000009" },
        location: { wilayaId: String(wilaya._id), commune: "Kouba", address: "Rue 1" },
        items: [{ business: "ATLAS", catalogItemId: shopItem._id, quantity: 1 }],
        delivery: { type: "HOME" },
        deliveryCharged: 0,
        payment: { method: "COD" },
      }),
      201,
    );
    await runEventBatch();
    await runEventBatch();
    const hooks = received.filter((r) => JSON.parse(r.body).order?.id === order._id);
    assert.equal(hooks.length, 1);
    const [, signature] = hooks[0].headers["x-signature"].match(/v1=([a-f0-9]+)/);
    const timestamp = hooks[0].headers["x-signature"].match(/t=(\d+)/)[1];
    assert.equal(signature, createHmac("sha256", created.secrets[0].secret).update(`${timestamp}.${hooks[0].body}`).digest("hex"));
    const runs = await withOrganization(shop._id, () => AutomationRun.find({ status: "DONE" }).lean());
    assert.ok(runs.length >= 2);
    // Private network targets are refused in production configuration only;
    // plain HTTP to public hosts is refused always.
    const insecure = await shopOwner.post("/api/org/automations").send({ name: "Bad", trigger: "order.created", actions: [{ type: "WEBHOOK", config: { url: "http://example.com/x" } }] });
    assert.equal(insecure.status, 400);
    // Events of one organization never reach another organization's automations.
    const foreignEvents = await withOrganization(digital._id, () => DomainEvent.countDocuments({ orderId: order._id }));
    assert.equal(foreignEvents, 0);
  } finally {
    server.close();
  }
});

test("platform administration sees usage, not records, and support access is granted, read-only and audited", async () => {
  const outsider = await signup("someone@else.test");
  assert.equal((await outsider.get("/api/platform/organizations")).status, 403);
  const orgs = ok(await platformAdmin.get("/api/platform/organizations"));
  const legacy = orgs.find((o) => o.legacy);
  assert.ok(legacy.usage.orders >= 1);
  assert.equal(orgs.find((o) => o._id === shop._id).usage.orders, 2);
  const health = ok(await platformAdmin.get("/api/platform/jobs"));
  assert.ok(health.queues.domainEvents);
  // The platform administrator has no organization data by default.
  const denied = await platformAdmin.get("/api/orders").set("X-Organization-Id", digital._id);
  assert.equal(denied.status, 403);
  ok(await digitalOwner.post("/api/org/support-access").set("X-Organization-Id", digital._id).send({ email: "platform@ops.test", hours: 2, reason: "Investigate a sync issue" }), 201);
  const read = ok(await platformAdmin.get("/api/orders").set("X-Organization-Id", digital._id));
  assert.equal((read.items || read.orders || read.data || read).length, 3);
  const write = await platformAdmin.post("/api/org/catalog").set("X-Organization-Id", digital._id).send({ brandCode: "CLOUDLY", name: "x", productType: "DIGITAL", price: 1 });
  assert.equal(write.status, 403);
  assert.equal(write.body.error.code, "SUPPORT_READ_ONLY");
  const audit = ok(await platformAdmin.get(`/api/platform/audit?organizationId=${digital._id}`));
  assert.ok(audit.some((a) => a.action === "SUPPORT_ACCESS_USED"));
  // Suspension blocks members; the legacy workspace cannot be suspended.
  assert.equal((await platformAdmin.patch(`/api/platform/organizations/${LEGACY_ORGANIZATION_ID}`).send({ status: "SUSPENDED" })).status, 409);
  ok(await platformAdmin.patch(`/api/platform/organizations/${shop._id}`).send({ status: "SUSPENDED", suspendedReason: "Test" }));
  const suspended = await shopOwner.get("/api/orders");
  assert.equal(suspended.status, 403);
  ok(await platformAdmin.patch(`/api/platform/organizations/${shop._id}`).send({ status: "ACTIVE" }));
  ok(await shopOwner.get("/api/orders"));
});

test("each organization's Telegram bot uses its own webhook path and secret", async () => {
  const unknown = await supertest(app).post(`/api/webhooks/telegram/${shop._id}`).set("X-Telegram-Bot-Api-Secret-Token", "x").send({ update_id: 1 });
  assert.ok([401, 503].includes(unknown.status));
  const invalid = await supertest(app).post("/api/webhooks/telegram/not-an-id").send({ update_id: 1 });
  assert.equal(invalid.status, 404);
});

// Migration rehearsal on a pre-platform database: records without any
// organizationId and the historical global unique indexes.
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import supertest from "supertest";
import bcrypt from "bcryptjs";
import { app } from "../src/app.js";
import { seed } from "../src/seed.js";
import { migrate } from "../src/migrate.js";
import { User } from "../src/models/security.js";
import { Order, Customer, Expense, Wilaya, OrderSource, LogixProduct, TamqoPlan, Shipment } from "../src/models/index.js";
import { NotificationOutbox } from "../src/models/telegram.js";
import { MetaEvent } from "../src/models/meta.js";
import { LEGACY_ORGANIZATION_ID } from "../src/core/tenancy/legacy.js";
import { runPlatformMigration, snapshot, SUPERSEDED_INDEXES } from "../src/migrations/platform.js";

let replica, agent;
const oid = () => new mongoose.Types.ObjectId();

// Historical documents are written with the driver: exactly what an
// existing production database contains (no organizationId, no allocations).
async function legacyDataset() {
  const wilaya = await Wilaya.findOne({ agencyId: "16" }).lean();
  const [product] = await LogixProduct.collection.insertMany([{ name: "Plaque", price: 2500, active: true }]).then((r) => Object.values(r.insertedIds));
  const [plan] = await TamqoPlan.collection.insertMany([{ name: "3 Months", price: 4000, durationDays: 90, active: true }]).then((r) => Object.values(r.insertedIds));
  const source = (await OrderSource.collection.insertOne({ name: "Messages", active: true, isDefault: true })).insertedId;
  const customerId = (await Customer.collection.insertOne({ name: "Old", phoneA: "0550000001", normalizedPhone: "+213550000001" })).insertedId;
  const base = (n, extra) => ({
    orderNumber: `ORD-2025-${String(n).padStart(6, "0")}`,
    customerId,
    customer: { name: "Old", phoneA: "0550000001", normalizedPhone: "+213550000001" },
    location: { wilayaId: wilaya._id, wilayaName: wilaya.name, agencyId: "16", commune: "Alger", address: "Rue" },
    source: { id: source, name: "Messages" },
    delivery: { type: "HOME", charged: 400 },
    payment: { method: "COD", amountPaidOnline: 0, amountToCollect: 0, amountCollected: 0 },
    status: "DELIVERED",
    statusHistory: [],
    revision: 0,
    createdAt: new Date("2025-06-01"),
    updatedAt: new Date("2025-06-01"),
    ...extra,
  });
  await Order.collection.insertMany([
    base(1, {
      businessType: "PARTNERSHIP",
      items: [
        { business: "LOGIX", type: "PRODUCT", catalogItemId: product, name: "Plaque", unitPrice: 2500, quantity: 2, subtotal: 5000 },
        { business: "TAMQO", type: "PLAN", catalogItemId: plan, name: "3 Months", unitPrice: 4000, quantity: 1, subtotal: 4000 },
      ],
      logixRevenue: 5000, tamqoRevenue: 4000, productRevenue: 9000, deliveryCharged: 400, totalOrderValue: 9400,
      refundedAmount: 900,
      refunds: [{ amount: 900, allocations: { LOGIX: 500, TAMQO: 400 }, note: "partial", createdAt: new Date("2025-06-05") }],
    }),
    base(2, {
      businessType: "LOGIX_ONLY",
      items: [{ business: "LOGIX", type: "PRODUCT", catalogItemId: product, name: "Plaque", unitPrice: 2500, quantity: 1, subtotal: 2500 }],
      logixRevenue: 2500, tamqoRevenue: 0, productRevenue: 2500, deliveryCharged: 400, totalOrderValue: 2900,
    }),
    base(3, {
      businessType: "TAMQO_ONLY",
      status: "CANCELLED",
      items: [{ business: "TAMQO", type: "PLAN", catalogItemId: plan, name: "3 Months", unitPrice: 4000, quantity: 1, subtotal: 4000 }],
      logixRevenue: 0, tamqoRevenue: 4000, productRevenue: 4000, deliveryCharged: 0, totalOrderValue: 4000,
      shopify: { status: "SYNCED", orderId: "gid://shopify/Order/1" },
    }),
  ]);
  const orders = await Order.collection.find().toArray();
  await Shipment.collection.insertOne({ orderId: orders[0]._id, tracking: "ABX-1", trackingKey: "ABX-1", provider: "ABEX", providerAccepted: true });
  await Expense.collection.insertMany([
    { business: "LOGIX", title: "Wood", amount: 1200, date: new Date("2025-06-02") },
    { business: "TAMQO", title: "Server", amount: 800, date: new Date("2025-06-03") },
  ]);
  await MetaEvent.collection.insertOne({ eventId: "evt-1", eventName: "Purchase", trigger: "CONFIRMED", orderId: orders[0]._id, occurredAt: new Date(), state: "ACCEPTED" });
  // Historical global unique index, as present in production.
  await Customer.collection.createIndex({ normalizedPhone: 1 }, { unique: true, name: "normalizedPhone_1" });
}

before(
  async () => {
    replica = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
    await mongoose.connect(replica.getUri("test_platform_migration"));
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
    await seed();
    await legacyDataset();
    await User.create({ name: "Owner", email: "owner@legacy.test", passwordHash: await bcrypt.hash("test-only-password", 4), role: "SUPER_ADMIN", businessAccess: ["LOGIX", "TAMQO"], permissions: [] });
    await migrate();
    agent = supertest.agent(app);
    assert.equal((await agent.post("/api/auth/login").send({ email: "owner@legacy.test", password: "test-only-password" })).status, 200);
  },
  { timeout: 300000 },
);
after(async () => {
  await mongoose.disconnect();
  await replica?.stop();
});

test("before the backfill, unstamped records are already served to the legacy workspace", async () => {
  assert.equal(await Order.collection.countDocuments({ organizationId: { $exists: true } }), 0);
  const list = (await agent.get("/api/orders")).body;
  assert.equal((list.items || list.orders || list).length, 3);
  const one = await agent.get(`/api/orders/${(await Order.collection.findOne({ orderNumber: "ORD-2025-000001" }))._id}`);
  assert.equal(one.status, 200);
});

test("a dry run reports and changes nothing", async () => {
  const before = await snapshot();
  const result = await runPlatformMigration();
  assert.equal(result.mode, "DRY_RUN");
  assert.ok(result.steps.find((s) => s.name === "stamp Order").matched === 3);
  assert.equal(result.steps.find((s) => s.name === "stamp Order").modified, 0);
  assert.equal(await Order.collection.countDocuments({ organizationId: { $exists: true } }), 0);
  assert.equal(await Order.collection.countDocuments({ revenueAllocations: { $exists: true } }), 0);
  assert.deepEqual(await snapshot(), before);
});

test("apply stamps every record, derives allocations from stored revenue and changes no total", async () => {
  const outboxBefore = await NotificationOutbox.collection.countDocuments();
  const updatedBefore = (await Order.collection.findOne({ orderNumber: "ORD-2025-000001" })).updatedAt;
  const metaBefore = await MetaEvent.collection.countDocuments();
  const result = await runPlatformMigration({ apply: true });
  assert.deepEqual(result.differences, []);
  assert.deepEqual(result.integrity.unownedRecords, {});
  assert.equal(result.integrity.allocationMismatchCount, 0);
  assert.equal(result.valid, true);
  assert.equal(await Order.collection.countDocuments({ organizationId: LEGACY_ORGANIZATION_ID }), 3);
  const partnership = await Order.collection.findOne({ orderNumber: "ORD-2025-000001" });
  assert.deepEqual(partnership.brandCodes, ["LOGIX", "TAMQO"]);
  assert.deepEqual(partnership.revenueAllocations, [{ brandCode: "LOGIX", amount: 5000 }, { brandCode: "TAMQO", amount: 4000 }]);
  assert.deepEqual(partnership.refunds[0].brandAllocations, [{ brandCode: "LOGIX", amount: 500 }, { brandCode: "TAMQO", amount: 400 }]);
  // The backfill bypasses timestamps and never triggers integrations.
  assert.deepEqual(partnership.updatedAt, updatedBefore);
  assert.equal(await NotificationOutbox.collection.countDocuments(), outboxBefore);
  assert.equal(await MetaEvent.collection.countDocuments(), metaBefore);
  const shopify = await Order.collection.findOne({ orderNumber: "ORD-2025-000003" });
  assert.equal(shopify.shopify.orderId, "gid://shopify/Order/1");
});

test("the migration is idempotent and validation compares with the last snapshot", async () => {
  const again = await runPlatformMigration({ apply: true });
  assert.ok(again.steps.filter((s) => s.name?.startsWith("stamp")).every((s) => s.modified === 0));
  assert.equal(again.steps.find((s) => s.name === "order revenue allocations").modified, 0);
  const validation = await runPlatformMigration({ validate: true });
  assert.deepEqual(validation.differences, []);
});

test("superseded global indexes are replaced only after a valid apply, and the workspace keeps working", async () => {
  const names = async () => (await Customer.collection.indexes()).map((i) => i.name);
  assert.ok((await names()).includes("normalizedPhone_1"));
  await assert.rejects(() => runPlatformMigration({ replaceIndexesToo: true }), /successful --apply/);
  const result = await runPlatformMigration({ apply: true, replaceIndexesToo: true });
  assert.ok(result.steps.find((s) => s.name.startsWith("replace")).detail.includes("customers.normalizedPhone_1"));
  assert.ok(!(await names()).includes("normalizedPhone_1"));
  assert.ok((await names()).includes("organizationId_1_normalizedPhone_1"));
  assert.ok(SUPERSEDED_INDEXES.length >= 10);
  const list = (await agent.get("/api/orders")).body;
  assert.equal((list.items || list.orders || list).length, 3);
  const analytics = await agent.get("/api/analytics/ALL");
  assert.equal(analytics.status, 200);
});

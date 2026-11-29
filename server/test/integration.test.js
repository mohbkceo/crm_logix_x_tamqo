import { before, after, beforeEach, test } from "node:test";
import axios from "axios";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import supertest from "supertest";
import * as XLSX from "xlsx";
import { app } from "../src/app.js";
import { seed } from "../src/seed.js";
import {
  Order,
  OrderEvent,
  Shipment,
  Customer,
  TamqoPlan,
  LogixProduct,
  OrderSource,
  Wilaya,
  Expense,
  ExpenseCategory,
  ImportBatch,
  ImportMapping,
  Sale,
} from "../src/models/index.js";
import { createOrder, transition } from "../src/services/orderService.js";
import { DeliverySyncService } from "../src/services/delivery/deliverySyncService.js";
import { AppError } from "../src/errors.js";
import bcrypt from "bcryptjs";
import {
  AuditLog,
  RegistrationSetting,
  Session,
  User,
} from "../src/models/security.js";
import {
  DeliveryAgency,
  DeliveryRate,
  DeliverySyncItem,
  DeliverySyncLock,
  DeliverySyncRun,
} from "../src/models/delivery.js";
import { migrate, cutoverAbexAgency } from "../src/migrate.js";
import { P } from "../../shared/permissions.js";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { encryptCredentials } from "../src/services/delivery/credentials.js";
import { providerFor } from "../src/services/delivery/deliveryProviderFactory.js";
import { deliveryService } from "../src/services/delivery/deliveryService.js";
import { DeliveryClient } from "../src/services/delivery/deliveryClient.js";
import { clearAbexCatalogCache } from "../src/services/delivery/abexClient.js";
import { AbexApiTraffic } from "../src/models/abexApiTraffic.js";
import { IssueType } from "../src/models/tracking.js";
import { createIssue, moveStage } from "../src/services/trackingService.js";
let replica, plan, product, plaque15, stand, source, wilaya, apiAgent;
const request = () => apiAgent;
before(
  async () => {
    // Automatic order shipping must never use a developer's live credentials.
    delete process.env.DELIVERY_API_TOKEN;
    delete process.env.DELIVERY_API_KEY;
    replica = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: "wiredTiger" },
    });
    await mongoose.connect(replica.getUri("test_workspace"));
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
    await seed();
    // Production seed now owns only Wilaya rates. Domain fixtures belong here.
    await TamqoPlan.create([
      { name: "3 Months", price: 4000, durationDays: 90 },
      { name: "6 Months", price: 7000, durationDays: 180 },
    ]);
    await LogixProduct.create([
      { name: "15cm Plaque", price: 2500 },
      { name: "20cm Plaque", price: 3500 },
      { name: "Stand", price: 1500 },
    ]);
    await OrderSource.create({ name: "Messages", isDefault: true });
    await ExpenseCategory.create([
      { business: "LOGIX", name: "Materials" },
      { business: "TAMQO", name: "Software" },
    ]);
    await migrate();
    const abex = await DeliveryAgency.findOne({ code: "ABEX" });
    assert.equal(abex.apiProvider, "ABEX");
    // The legacy scenarios use a pre-cutover installation.
    await DeliveryAgency.updateOne({ _id: abex._id }, { apiProvider: "PROCOLIS" });
    const testWilaya = await Wilaya.findOne({ agencyId: "16" });
    await DeliveryRate.updateOne(
      { agencyId: abex._id, wilayaId: testWilaya._id },
      { homePrice: 500, deskPrice: 300 },
    );
    const passwordHash = await bcrypt.hash("test-only-password", 4);
    await User.create({
      name: "Test Super Admin",
      email: "qa@example.com",
      passwordHash,
      role: "SUPER_ADMIN",
      status: "ACTIVE",
      businessAccess: ["LOGIX", "TAMQO"],
      permissions: [],
    });
    apiAgent = supertest.agent(app);
    expectOk(
      await apiAgent
        .post("/api/auth/login")
        .send({ email: "qa@example.com", password: "test-only-password" }),
    );
    plan = await TamqoPlan.findOne({ name: "3 Months" });
    product = await LogixProduct.findOne({ name: "20cm Plaque" });
    plaque15 = await LogixProduct.findOne({ name: "15cm Plaque" });
    stand = await LogixProduct.findOne({ name: "Stand" });
    source = await OrderSource.findOne({ isDefault: true });
    wilaya = await Wilaya.findOne({ agencyId: "16" });
  },
  { timeout: 300000 },
);
after(async () => {
  await mongoose.disconnect();
  await replica?.stop();
});
beforeEach(async () => {
  for (const Model of [
    Order,
    OrderEvent,
    Shipment,
    Customer,
    Expense,
    Sale,
    ImportBatch,
    ImportMapping,
    DeliverySyncItem,
    DeliverySyncLock,
    DeliverySyncRun,
    AbexApiTraffic,
  ])
    await Model.deleteMany({});
});
function input(kind = "PARTNERSHIP", overrides = {}) {
  return {
    customer: { name: "Test Customer", phoneA: "0550123456", phoneB: "" },
    location: {
      wilayaId: String(wilaya._id),
      commune: "Alger Centre",
      address: "12 Test Street",
    },
    sourceId: String(source._id),
    items: [
      ...(kind !== "LOGIX_ONLY"
        ? [{ business: "TAMQO", catalogItemId: String(plan._id), quantity: 1 }]
        : []),
      ...(kind !== "TAMQO_ONLY"
        ? [
            {
              business: "LOGIX",
              catalogItemId: String(product._id),
              quantity: 2,
            },
          ]
        : []),
    ],
    delivery: { type: "HOME", exchange: false },
    payment: { method: "COD", amountPaidOnline: 0 },
    note: "Test order",
    ...overrides,
  };
}
const expectOk = (r) => {
  assert.ok(r.status < 300, JSON.stringify(r.body));
  return r.body;
};

test("ERP context intersects order ownership, tracking roles, customer identity and search permissions", async () => {
  const employee = await User.create({
    name: "Scoped ERP Employee",
    email: "erp-context@example.test",
    passwordHash: await bcrypt.hash("test-only-password", 4),
    role: "EMPLOYEE",
    businessAccess: ["LOGIX"],
    operationalRoles: ["DESIGNER", "PRODUCTION"],
    permissions: [
      P.orders.viewOwn, P.tracking.view, P.tracking.moveToProduction,
      P["tracking.issue"].view, P["tracking.issue"].create,
      P.customers.view, P.sales.viewOwn, P.logixProducts.view,
    ],
  });
  const own = await createOrder(input("LOGIX_ONLY", {
    customer: { name: "ERP Alpha", phoneA: "0550123450" },
  }), { userId: employee._id, name: employee.name });
  const partner = await createOrder(input("PARTNERSHIP", {
    customer: { name: "ERP Partner", phoneA: "0550123451" },
  }), { userId: employee._id, name: employee.name });
  await createOrder(input("TAMQO_ONLY", {
    customer: { name: "ERP Digital", phoneA: "0550123452" },
  }), { userId: employee._id, name: employee.name });
  const other = await createOrder(input("LOGIX_ONLY", {
    customer: { name: "ERP Other", phoneA: "0550123453" },
  }));
  await Shipment.create({ orderId: own._id, tracking: "ERP-OWN-TRACK" });
  await Sale.create([
    { fullName: "ERP Alpha", phoneNumber: "+213 (550) 123 450", amount: 250, business: "LOGIX", catalogItemId: product._id, itemName: product.name, createdBy: { userId: employee._id, name: employee.name } },
    { fullName: "ERP Alpha", phoneNumber: "0550123450", amount: 900, business: "LOGIX", catalogItemId: product._id, itemName: product.name },
  ]);
  const scoped = supertest.agent(app);
  expectOk(await scoped.post("/api/auth/login").send({ email: employee.email, password: "test-only-password" }));

  for (const context of ["ALL", "LOGIX"]) {
    const orders = expectOk(await scoped.get("/api/orders").query({ context, search: "ERP-OWN" }));
    assert.deepEqual(orders.items.map((o) => o._id), [String(own._id)]);
    const search = expectOk(await scoped.get("/api/workspace/search").query({ context, q: "ERP" }));
    assert.deepEqual(search.orders.map((o) => o._id), [String(own._id)]);
    assert.ok(search.customers.every((c) => !["ERP Partner", "ERP Digital"].includes(c.name)));
    assert.equal(search.employees, undefined);
    assert.equal(search.plans, undefined);
  }
  assert.equal((await scoped.get("/api/workspace/search?context=TAMQO&q=ERP")).status, 403);
  assert.equal((await scoped.get("/api/orders/" + partner._id)).status, 403);
  assert.equal((await scoped.get("/api/orders/" + other._id)).status, 403);
  const sales = expectOk(await scoped.get(`/api/customers/${own.customerId}/direct-sales?context=LOGIX`));
  assert.deepEqual(sales.items.map((sale) => sale.amount), [250]);

  const type = await IssueType.findOne({ enabled: true, label: "Other" });
  const moved = await moveStage(employee, String(own._id), { expectedRevision: own.revision, targetStage: "AT_PRODUCTION" });
  await createIssue(employee, String(own._id), {
    typeId: String(type._id), severity: "INFO", requestId: randomUUID(), expectedRevision: moved.revision,
  });
  const production = expectOk(await scoped.get("/api/tracking?view=custom&department=production&context=LOGIX&limit=1"));
  assert.deepEqual(production.items.map((o) => o._id), [String(own._id)]);
  const counts = expectOk(await scoped.get("/api/workspace/overview?context=LOGIX"));
  assert.equal(counts.production, production.total);
  assert.equal(counts.activation, undefined);
  const design = expectOk(await scoped.get("/api/tracking?view=custom&department=design&context=LOGIX"));
  assert.ok(design.items.every((order) => order._id !== String(own._id)));
  const issues = expectOk(await scoped.get("/api/workspace/issues?context=LOGIX"));
  assert.deepEqual(issues.items.map((issue) => issue.order._id), [String(own._id)]);
  const activity = expectOk(await scoped.get("/api/workspace/activity?context=LOGIX&limit=1"));
  assert.equal(activity.items.length, 1);
  assert.ok(activity.total >= 3);
  assert.equal(activity.items[0].order._id, String(own._id));
});

test("ERP expenses consolidate authorized businesses while payment and partnership figures retain their meaning", async () => {
  const order = await createOrder(input("PARTNERSHIP", { payment: { method: "MIXED", amountPaidOnline: 1000 } }));
  await transition(order._id, "DELIVERED", "courier");
  for (const [business, amount] of [["LOGIX", 700], ["TAMQO", 500]]) {
    expectOk(await apiAgent.post("/api/expenses").send({ business, title: business + " ERP expense", amount }));
  }
  const expenses = expectOk(await apiAgent.get("/api/expenses?business=ALL&period=30d"));
  assert.equal(expenses.total, 2);
  assert.equal(expenses.summary.totalExpenses, 1200);
  const logix = expectOk(await apiAgent.get("/api/analytics/logix?period=30d"));
  const tamqo = expectOk(await apiAgent.get("/api/analytics/tamqo?period=30d"));
  const all = expectOk(await apiAgent.get("/api/analytics/all?period=30d"));
  assert.equal(all.metrics.realizedOrderRevenue, logix.metrics.realizedOrderRevenue + tamqo.metrics.realizedOrderRevenue);
  assert.equal(all.metrics.onlinePayments, 1000);
  assert.equal(all.metrics.courierCollections, 0);
  assert.equal(all.metrics.totalExpenses, 1200);
  const payments = expectOk(await apiAgent.get("/api/workspace/payments?context=ALL&view=OUTSTANDING"));
  assert.equal(payments.items[0]._id, String(order._id));
  assert.equal(payments.items[0].outstanding, order.payment.amountToCollect);
  assert.equal(expectOk(await apiAgent.get("/api/workspace/payments?context=ALL&view=COLLECTED")).total, 0);
});
const importHeaders = [
  "Date",
  "Tracking",
  "ID",
  "Client",
  "Mobile1",
  "Mobile2",
  "adresse",
  "Wilaya",
  "Commune",
  "Produit",
  "Note",
  "Situation",
  "Commentaire",
  "Date Action",
  "Total",
  "Frais de livraison",
];
function importRow(overrides = {}) {
  return {
    Date: "08/09/2026",
    Tracking: "IMPORT-001",
    ID: "EXT-001",
    Client: "Imported Customer",
    Mobile1: "0550123456",
    Mobile2: "",
    adresse: "12 Import Street",
    Wilaya: "16 - Alger",
    Commune: "Alger Centre",
    Produit: "Plaque 20*20",
    Note: "Imported note",
    Situation: "En livraison",
    Commentaire: "External comment",
    "Date Action": "08/09/2026",
    Total: 4000,
    "Frais de livraison": 500,
    ...overrides,
  };
}
function importWorkbook(rows, bookType = "xlsx", headers = importHeaders) {
  const sheet = XLSX.utils.aoa_to_sheet([
    headers,
    ...rows.map((row) => headers.map((header) => row[header] ?? "")),
  ]);
  return XLSX.write(
    { SheetNames: ["Orders"], Sheets: { Orders: sheet } },
    { type: "buffer", bookType },
  );
}
async function previewWorkbook(agent, rows, bookType = "xlsx", headers) {
  const buffer = importWorkbook(rows, bookType, headers);
  const response = await agent
    .post("/api/imports/orders/preview")
    .attach("file", buffer, {
      filename: `orders.${bookType}`,
      contentType: "application/octet-stream",
    });
  return { response, buffer };
}
function importOptions(
  preview,
  selectedRows = preview.rows.map((row) => row.rowNumber),
) {
  return {
    selectedRows,
    productMappings: Object.fromEntries(
      preview.productMappings.map((mapping) => [
        mapping.key,
        [
          {
            business: "LOGIX",
            catalogItemId: String(product._id),
            quantity: 1,
          },
        ],
      ]),
    ),
    wilayaMappings: Object.fromEntries(
      preview.wilayaMappings.map((mapping) => [
        mapping.key,
        String(wilaya._id),
      ]),
    ),
  };
}
async function commitWorkbook(agent, buffer, bookType, options) {
  return agent
    .post("/api/imports/orders/commit")
    .field("options", JSON.stringify(options))
    .attach("file", buffer, {
      filename: `orders.${bookType}`,
      contentType: "application/octet-stream",
    });
}
test("seeds 58 Wilayas and fixtures provide one active default", async () => {
  assert.equal(await Wilaya.countDocuments(), 58);
  assert.equal(
    await OrderSource.countDocuments({ active: true, isDefault: true }),
    1,
  );
});
test("Tamqo-only, Logix-only and partnership use server catalog prices", async () => {
  for (const kind of ["TAMQO_ONLY", "LOGIX_ONLY", "PARTNERSHIP"]) {
    const r = expectOk(
      await request(app)
        .post("/api/orders")
        .send({ ...input(kind), productRevenue: 1, businessType: "WRONG" }),
    );
    assert.equal(r.businessType, kind);
    assert.equal(r.deliveryCharged, 500);
    assert.equal(
      r.productRevenue,
      kind === "TAMQO_ONLY" ? 4000 : kind === "LOGIX_ONLY" ? 7000 : 11000,
    );
    assert.match(r.orderNumber, /^ORD-\d{4}-\d{6}$/);
  }
});
test("manual prices, quantities, delivery overrides and stop desk defaults", async () => {
  const data = input();
  data.items[0].unitPrice = 3000;
  data.items[0].quantity = 2;
  data.deliveryCharged = 123.5;
  const r = expectOk(await request(app).post("/api/orders").send(data));
  assert.equal(r.tamqoRevenue, 6000);
  assert.equal(r.totalOrderValue, 13123.5);
  const desk = expectOk(
    await request(app)
      .post("/api/orders")
      .send(
        input("LOGIX_ONLY", {
          delivery: { type: "STOP_DESK", exchange: true },
        }),
      ),
  );
  assert.equal(desk.deliveryCharged, 300);
});
test("online and mixed orders preserve internal revenue", async () => {
  for (const [method, paid, collect] of [
    ["ONLINE", 11500, 0],
    ["MIXED", 11000, 500],
  ]) {
    const r = expectOk(
      await request(app)
        .post("/api/orders")
        .send(
          input("PARTNERSHIP", { payment: { method, amountPaidOnline: paid } }),
        ),
    );
    assert.equal(r.productRevenue, 11000);
    assert.equal(r.payment.amountToCollect, collect);
  }
});
test("invalid order data never writes orders or customer records", async () => {
  const data = input();
  data.items[0].quantity = 0;
  assert.equal((await request(app).post("/api/orders").send(data)).status, 400);
  assert.equal(await Order.countDocuments(), 0);
  assert.equal(await Customer.countDocuments(), 0);
  assert.equal(
    (
      await request(app)
        .post("/api/orders")
        .send(
          input("PARTNERSHIP", {
            payment: { method: "MIXED", amountPaidOnline: 50000 },
          }),
        )
    ).status,
    400,
  );
  assert.equal(await Customer.countDocuments(), 0);
});
test("normalized phone identity joins formatted repeat purchases", async () => {
  await createOrder(input());
  await createOrder(
    input("TAMQO_ONLY", {
      customer: { name: "Same Customer", phoneA: "+213550123456" },
    }),
  );
  assert.equal(await Customer.countDocuments(), 1);
  const customers = expectOk(await request(app).get("/api/customers"));
  assert.equal(customers.items[0].orders, 2);
});
test(".xls and .xlsx imports parse normalized columns and ignore delivered rows", async () => {
  for (const bookType of ["xls", "xlsx"]) {
    const { response } = await previewWorkbook(
      apiAgent,
      [
        importRow({
          Tracking: `DELIVERED-${bookType}`,
          Situation: " Livrée [Encaisser] ",
        }),
      ],
      bookType,
    );
    const preview = expectOk(response);
    assert.equal(preview.summary.totalRows, 1);
    assert.equal(preview.summary.deliveredIgnored, 1);
    assert.equal(preview.summary.eligibleRows, 0);
    assert.equal(preview.rows[0].action, "IGNORE_DELIVERED");
  }
});

test("common LOGIX descriptions, quantities and Wilaya variants map automatically", async () => {
  const cases = [
    {
      Tracking: "AUTO-MAP-001",
      Wilaya: "16 Alger",
      Produit: "Plaque NFC 15X15",
      expected: [[plaque15, 1]],
    },
    {
      Tracking: "AUTO-MAP-002",
      Wilaya: "ALGER",
      Produit: "2 plaque 20*20 + stand",
      expected: [
        [product, 2],
        [stand, 1],
      ],
    },
    {
      Tracking: "AUTO-MAP-003",
      Wilaya: "16Alger",
      Produit: "02 stande bureau + 02 plaques 20X20",
      expected: [
        [stand, 2],
        [product, 2],
      ],
    },
  ];
  const preview = expectOk(
    (
      await previewWorkbook(
        apiAgent,
        cases.map(({ expected: _expected, ...row }) => importRow(row)),
      )
    ).response,
  );
  assert.equal(preview.summary.productMappingsRequired, 0);
  assert.equal(preview.summary.wilayaMappingsRequired, 0);
  for (const [index, expectedCase] of cases.entries()) {
    const row = preview.rows[index];
    assert.equal(row.action, "CREATE");
    assert.equal(row.needsProductMapping, false);
    assert.equal(row.productMappingSource, "AUTOMATIC");
    assert.equal(row.needsWilayaMapping, false);
    assert.equal(row.wilayaId, String(wilaya._id));
    assert.deepEqual(
      row.productItems.map((item) => [item.catalogItemId, item.quantity]),
      expectedCase.expected.map(([item, quantity]) => [
        String(item._id),
        quantity,
      ]),
    );
  }
});

test("returned imports create one internal order and one positive idempotent 150 DA expense", async () => {
  let courierCalls = 0;
  const originalAutomatic = deliveryService.createAutomatically;
  deliveryService.createAutomatically = async () => {
    courierCalls++;
    throw new Error("Importer must never create a provider parcel");
  };
  try {
    const row = importRow({
      Tracking: "RETURN-001",
      Situation: "Retour Client",
      Mobile1: "0550 12 34 56",
    });
    const { response, buffer } = await previewWorkbook(apiAgent, [row]);
    const preview = expectOk(response);
    assert.equal(preview.rows[0].mappedStatus, "RETURNED");
    assert.equal(preview.summary.automaticFeeAmount, 150);
    const first = expectOk(
      await commitWorkbook(apiAgent, buffer, "xlsx", importOptions(preview)),
    );
    assert.equal(first.imported, 1);
    assert.equal(first.returned, 1);
    assert.equal(first.feesCreated, 1);
    assert.equal(first.totalFees, 150);
    const order = await Order.findOne();
    const shipment = await Shipment.findOne({ orderId: order._id });
    const expense = await Expense.findOne({ sourceOrderId: order._id });
    assert.equal(order.status, "RETURNED");
    assert.equal(order.originalData.import.sheetSituation, "Retour Client");
    assert.equal(shipment.tracking, "RETURN-001");
    assert.equal(shipment.origin, "EXCEL_IMPORT");
    assert.equal(shipment.provider, "EXCEL_IMPORT");
    assert.equal(shipment.creationAttemptedAt, undefined);
    assert.equal(expense.amount, 150);
    assert.equal(expense.business, "LOGIX");
    assert.equal(expense.systemGenerated, true);
    assert.equal(expense.sourceKey, "DELIVERY_FAILURE_FEE:RETURN-001");
    const batch = await ImportBatch.findById(first.batchId);
    assert.equal(batch.importedRows, 1);
    assert.equal(batch.feesCreated, 1);
    assert.equal(batch.feeAmount, 150);
    assert.equal(await ImportMapping.countDocuments(), 1);
    assert.equal(
      await AuditLog.countDocuments({
        resourceId: String(batch._id),
        action: "IMPORT_EXECUTED",
      }),
      1,
    );
    assert.equal(
      await OrderEvent.countDocuments({
        orderId: order._id,
        type: "ORDER_IMPORTED",
        source: "EXCEL_IMPORT",
      }),
      1,
    );
    assert.equal(courierCalls, 0);

    const secondPreview = expectOk(
      (await previewWorkbook(apiAgent, [row])).response,
    );
    const second = expectOk(
      await commitWorkbook(
        apiAgent,
        buffer,
        "xlsx",
        importOptions(secondPreview),
      ),
    );
    assert.equal(second.imported, 0);
    assert.equal(second.feesCreated, 0);
    assert.equal(await Order.countDocuments(), 1);
    assert.equal(await Expense.countDocuments(), 1);
    assert.equal(courierCalls, 0);
  } finally {
    deliveryService.createAutomatically = originalAutomatic;
  }
});

test("partnership failure fees use positive underlying-business expenses totaling 150 DA", async () => {
  const row = importRow({
    Tracking: "PARTNER-RETURN-001",
    Produit: "Plan plus plaque",
    Situation: "Retour Livreur",
    Total: 11500,
  });
  const { response, buffer } = await previewWorkbook(apiAgent, [row]);
  const preview = expectOk(response);
  const options = importOptions(preview);
  options.productMappings = {
    [preview.productMappings[0].key]: [
      {
        business: "TAMQO",
        catalogItemId: String(plan._id),
        quantity: 1,
      },
      {
        business: "LOGIX",
        catalogItemId: String(product._id),
        quantity: 2,
      },
    ],
  };
  const result = expectOk(
    await commitWorkbook(apiAgent, buffer, "xlsx", options),
  );
  assert.equal(result.imported, 1);
  assert.equal(result.feesCreated, 1);
  assert.equal(result.totalFees, 150);
  const order = await Order.findOne();
  assert.equal(order.businessType, "PARTNERSHIP");
  const expenses = await Expense.find({ sourceOrderId: order._id });
  assert.equal(expenses.length, 2);
  assert.deepEqual(
    [...new Set(expenses.map((expense) => expense.business))].sort(),
    ["LOGIX", "TAMQO"],
  );
  assert.equal(
    expenses.reduce((sum, expense) => sum + expense.amount, 0),
    150,
  );
  assert.ok(expenses.every((expense) => expense.amount > 0));
});

test("Annuler par le Client imports CANCELLED without a return fee", async () => {
  const row = importRow({
    Tracking: "CANCEL-001",
    Situation: "Annuler par le Client",
  });
  const { response, buffer } = await previewWorkbook(apiAgent, [row]);
  const preview = expectOk(response);
  assert.equal(preview.rows[0].mappedStatus, "CANCELLED");
  const first = expectOk(
    await commitWorkbook(apiAgent, buffer, "xlsx", importOptions(preview)),
  );
  assert.equal(first.cancelled, 1);
  assert.equal(first.feesCreated, 0);
  const repeated = expectOk(
    await commitWorkbook(apiAgent, buffer, "xlsx", importOptions(preview)),
  );
  assert.equal(repeated.feesCreated, 0);
  assert.equal(await Order.countDocuments(), 1);
  assert.equal(await Expense.countDocuments(), 0);
});

test("provider return recovery reconciles one fee and realizes order revenue once", async () => {
  const order = await createOrder(input());
  await Order.updateOne({ _id: order._id }, { $set: { status: "FAILED_DELIVERY" } });
  await Shipment.create({ orderId: order._id, tracking: "RECOVER-1", trackingKey: "RECOVER-1" });
  const service = new DeliverySyncService();
  const sync = (providerStatus) => service.applyWithResult(order._id, {
    tracking: "RECOVER-1", providerStatus, raw: { providerStatus },
  });
  const feeQuery = { sourceOrderId: order._id, sourceType: "DELIVERY_FAILURE_FEE", systemGenerated: true };
  const revenue = async () => (expectOk(await apiAgent.get("/api/analytics/all?period=today"))).metrics.netSales;
  assert.equal(await revenue(), 0);
  assert.equal((await sync("Retour Livreur")).outcome.afterOrderStatus, "RETURNING");
  let fees = await Expense.find(feeQuery);
  assert.equal(fees.reduce((sum, fee) => sum + fee.amount, 0), 150);
  assert.equal(fees.length, 2);
  assert.ok(fees.every((fee) => fee.amount > 0 && fee.sourceTracking === "RECOVER-1"));
  await sync("Retour Livreur");
  assert.equal(await Expense.countDocuments(feeQuery), 2);
  assert.equal((await sync("En livraison")).outcome.afterOrderStatus, "OUT_FOR_DELIVERY");
  assert.equal(await Expense.countDocuments(feeQuery), 2);
  assert.equal(await revenue(), 0);
  const manual = await Expense.create({ business: "LOGIX", title: "Manual courier expense", amount: 37,
    sourceOrderId: order._id, sourceType: "DELIVERY_FAILURE_FEE", systemGenerated: false });
  assert.equal((await sync("Livrée")).outcome.afterOrderStatus, "DELIVERED");
  assert.equal(await Expense.countDocuments(feeQuery), 0);
  assert.ok(await Expense.exists({ _id: manual._id }));
  assert.equal(await revenue(), order.productRevenue);
  await sync("Livrée [ Encaisser ]");
  await sync("Livrée [ Recouvert ]");
  assert.equal(await revenue(), order.productRevenue);
  assert.equal(await Expense.countDocuments(feeQuery), 0);
  assert.equal(await Sale.countDocuments(), 0);
  assert.equal(await OrderEvent.countDocuments({ orderId: order._id, type: "DELIVERY_RETURN_FEE_REVERSED" }), 1);
});

test("provider cancellation has no return fee and a direct returned jump does", async () => {
  const service = new DeliverySyncService();
  const apply = async (order, tracking, providerStatus) => service.applyWithResult(order._id, {
    tracking, providerStatus, raw: { providerStatus },
  });
  const cancelled = await createOrder(input("LOGIX_ONLY"));
  await Order.updateOne({ _id: cancelled._id }, { $set: { status: "FAILED_DELIVERY" } });
  await Shipment.create({ orderId: cancelled._id, tracking: "CANCEL-SYNC", trackingKey: "CANCEL-SYNC" });
  assert.equal((await apply(cancelled, "CANCEL-SYNC", "Annuler par le Client")).outcome.afterOrderStatus, "CANCELLED");
  assert.equal(await Expense.countDocuments({ sourceOrderId: cancelled._id }), 0);
  const returned = await createOrder(input("LOGIX_ONLY"));
  await Order.updateOne({ _id: returned._id }, { $set: { status: "FAILED_DELIVERY" } });
  await Shipment.create({ orderId: returned._id, tracking: "RETURN-SYNC", trackingKey: "RETURN-SYNC" });
  assert.equal((await apply(returned, "RETURN-SYNC", "Retour Stock")).outcome.afterOrderStatus, "RETURNED");
  assert.equal((await Expense.findOne({ sourceOrderId: returned._id })).amount, 150);
  assert.equal((await apply(returned, "RETURN-SYNC", "Livrée")).outcome.result, "ERROR");
  assert.equal((await Order.findById(returned._id)).status, "RETURNED");
});

test("manual return transition uses the shared fee while keeping lifecycle rules strict", async () => {
  const order = await createOrder(input("LOGIX_ONLY"));
  await Order.updateOne({ _id: order._id }, { $set: { status: "FAILED_DELIVERY" } });
  await transition(order._id, "RETURNING");
  assert.equal((await Expense.findOne({ sourceOrderId: order._id })).amount, 150);
  await assert.rejects(transition(order._id, "DELIVERED"), /Cannot change RETURNING to DELIVERED/);
  await transition(order._id, "RETURNED");
  assert.equal(await Expense.countDocuments({ sourceOrderId: order._id }), 1);
});

test("Excel return recovery uses the same fee reversal as live sync", async () => {
  const returning = importRow({ Tracking: "EXCEL-RECOVER", Situation: "Retour Navette" });
  const firstPreview = expectOk((await previewWorkbook(apiAgent, [returning])).response);
  assert.equal(firstPreview.rows[0].mappedStatus, "RETURNING");
  const first = expectOk(await commitWorkbook(apiAgent, importWorkbook([returning]), "xlsx", importOptions(firstPreview)));
  assert.equal(first.feesCreated, 1);
  const order = await Order.findOne();
  assert.equal((await Expense.findOne({ sourceOrderId: order._id })).amount, 150);
  const delivered = importRow({ Tracking: "EXCEL-RECOVER", Situation: "Livrée" });
  const secondPreview = expectOk((await previewWorkbook(apiAgent, [delivered])).response);
  assert.equal(secondPreview.rows[0].action, "UPDATE_EXISTING");
  expectOk(await commitWorkbook(apiAgent, importWorkbook([delivered]), "xlsx", importOptions(secondPreview)));
  assert.equal((await Order.findById(order._id)).status, "DELIVERED");
  assert.equal(await Expense.countDocuments({ sourceOrderId: order._id }), 0);
  assert.equal(await OrderEvent.countDocuments({ orderId: order._id, type: "DELIVERY_RETURN_FEE_REVERSED" }), 1);
  assert.equal(await Sale.countDocuments(), 0);
});

test("live recovery reverses a return fee originally created by Excel import", async () => {
  const row = importRow({ Tracking: "IMPORT-THEN-LIVE", Situation: "Retour Livreur" });
  const preview = expectOk((await previewWorkbook(apiAgent, [row])).response);
  expectOk(await commitWorkbook(apiAgent, importWorkbook([row]), "xlsx", importOptions(preview)));
  const order = await Order.findOne();
  assert.equal(await Expense.countDocuments({ sourceOrderId: order._id, sourceType: "DELIVERY_FAILURE_FEE" }), 1);
  const service = new DeliverySyncService();
  const result = await service.applyWithResult(order._id, {
    tracking: "IMPORT-THEN-LIVE", providerStatus: "Livrée", raw: { Situation: "Livrée" },
  });
  assert.equal(result.outcome.afterOrderStatus, "DELIVERED");
  assert.equal(await Expense.countDocuments({ sourceOrderId: order._id }), 0);
  assert.equal(await OrderEvent.countDocuments({ orderId: order._id, type: "DELIVERY_RETURN_FEE_REVERSED" }), 1);
});

test("tracking deduplicates orders while Algerian phone normalization deduplicates customers", async () => {
  const rows = [
    importRow({ Tracking: "PHONE-001", Mobile1: "0550123456" }),
    importRow({
      Tracking: "PHONE-002",
      ID: "EXT-002",
      Mobile1: "+213550123456",
    }),
  ];
  const { response, buffer } = await previewWorkbook(apiAgent, rows);
  const preview = expectOk(response);
  const result = expectOk(
    await commitWorkbook(apiAgent, buffer, "xlsx", importOptions(preview)),
  );
  assert.equal(result.imported, 2);
  assert.equal(await Order.countDocuments(), 2);
  assert.equal(await Customer.countDocuments(), 1);
  const importedOrder = await Order.findOne({
    importBatchId: result.batchId,
  });
  const existingShipment = expectOk(
    await apiAgent.post(`/api/orders/${importedOrder._id}/shipment`),
  );
  assert.equal(existingShipment.tracking, "PHONE-001");
  assert.equal(await Shipment.countDocuments({ orderId: importedOrder._id }), 1);

  await Shipment.updateOne(
    { tracking: "PHONE-001" },
    { $set: { tracking: "phone-001" } },
  );
  const oneRow = await previewWorkbook(apiAgent, [rows[0]]);
  const duplicatePreview = expectOk(oneRow.response);
  assert.equal(duplicatePreview.rows[0].existingOrderId != null, true);
  expectOk(
    await commitWorkbook(
      apiAgent,
      oneRow.buffer,
      "xlsx",
      importOptions(duplicatePreview),
    ),
  );
  assert.equal(await Order.countDocuments(), 2);
  assert.equal(await Customer.countDocuments(), 1);
});

test("unknown Wilaya and Product block rows, and malformed Excel is rejected", async () => {
  const unresolved = await previewWorkbook(apiAgent, [
    importRow({ Wilaya: "Atlantis", Produit: "Unknown automatic product" }),
  ]);
  const unknown = expectOk(unresolved.response);
  assert.equal(unknown.rows[0].needsWilayaMapping, true);
  assert.equal(unknown.rows[0].needsProductMapping, true);
  assert.equal(unknown.rows[0].action, "NEEDS_MAPPING");
  assert.equal(unknown.summary.eligibleRows, 0);
  const unresolvedCommit = await commitWorkbook(
    apiAgent,
    unresolved.buffer,
    "xlsx",
    {
      selectedRows: [unknown.rows[0].rowNumber],
      productMappings: {},
      wilayaMappings: {},
    },
  );
  assert.equal(unresolvedCommit.status, 409);
  assert.match(unresolvedCommit.body.error.message, /selected row.*not ready/i);
  assert.equal(await ImportBatch.countDocuments(), 0);

  const invalidHeaders = importHeaders.filter((header) => header !== "Client");
  const invalid = await previewWorkbook(
    apiAgent,
    [importRow()],
    "xlsx",
    invalidHeaders,
  );
  assert.equal(invalid.response.status, 400);
  assert.match(invalid.response.body.error.message, /Missing critical columns/);

  const malformed = await apiAgent
    .post("/api/imports/orders/preview")
    .attach("file", Buffer.from([0, 1, 2, 3, 4]), "broken.xlsx");
  assert.equal(malformed.status, 400);
  assert.equal(await Order.countDocuments(), 0);
});

test("imports.view, imports.execute and business access are enforced independently", async () => {
  const viewUser = expectOk(
    await apiAgent.post("/api/users").send({
      name: "Import Preview User",
      email: "import-preview@example.com",
      password: "employee-password",
      businessAccess: ["LOGIX"],
      permissions: [P.imports.view],
    }),
  );
  const executeUser = expectOk(
    await apiAgent.post("/api/users").send({
      name: "Import Execute User",
      email: "import-execute@example.com",
      password: "employee-password",
      businessAccess: ["LOGIX"],
      permissions: [P.imports.execute],
    }),
  );
  const viewAgent = supertest.agent(app);
  const executeAgent = supertest.agent(app);
  expectOk(
    await viewAgent.post("/api/auth/login").send({
      email: viewUser.email,
      password: "employee-password",
    }),
  );
  expectOk(
    await executeAgent.post("/api/auth/login").send({
      email: executeUser.email,
      password: "employee-password",
    }),
  );
  const { response, buffer } = await previewWorkbook(viewAgent, [
    importRow({ Tracking: "PERMISSION-001" }),
  ]);
  const preview = expectOk(response);
  assert.equal(
    (await commitWorkbook(viewAgent, buffer, "xlsx", importOptions(preview)))
      .status,
    403,
  );
  assert.equal(
    (await previewWorkbook(executeAgent, [importRow()])).response.status,
    403,
  );
  const executeResult = expectOk(
    await commitWorkbook(executeAgent, buffer, "xlsx", importOptions(preview)),
  );
  assert.equal(executeResult.imported, 1);

  const forbiddenOptions = importOptions(preview);
  forbiddenOptions.selectedRows = [2];
  forbiddenOptions.productMappings = {
    [preview.productMappings[0].key]: [
      {
        business: "TAMQO",
        catalogItemId: String(plan._id),
        quantity: 1,
      },
    ],
  };
  assert.equal(
    (await commitWorkbook(executeAgent, buffer, "xlsx", forbiddenOptions))
      .status,
    403,
  );
});
test("catalog renames and price changes do not mutate order snapshots", async () => {
  const order = await createOrder(input());
  expectOk(
    await request(app)
      .patch("/api/config/plans/" + plan._id)
      .send({ price: 4500, name: "Quarterly plan" }),
  );
  const saved = await Order.findById(order._id);
  assert.equal(saved.items[0].name, "3 Months");
  assert.equal(saved.items[0].unitPrice, 4000);
  const edited = input();
  edited.revision = 0;
  edited.items[0].unitPrice = 4000;
  const result = expectOk(
    await request(app)
      .patch("/api/orders/" + order._id)
      .send(edited),
  );
  assert.equal(result.items[0].name, "3 Months");
  await TamqoPlan.updateOne(
    { _id: plan._id },
    { $set: { price: 4000, name: "3 Months" } },
  );
});
test("source switching maintains exactly one active default", async () => {
  const second = expectOk(
    await request(app)
      .post("/api/config/sources")
      .send({ name: "Website", active: true, isDefault: false, sortOrder: 1 }),
  );
  expectOk(
    await request(app)
      .patch("/api/config/sources/" + second._id)
      .send({ isDefault: true }),
  );
  assert.equal(
    await OrderSource.countDocuments({ active: true, isDefault: true }),
    1,
  );
  assert.equal(
    (await request(app).delete("/api/config/sources/" + second._id)).status,
    400,
  );
  expectOk(
    await request(app)
      .patch("/api/config/sources/" + source._id)
      .send({ isDefault: true }),
  );
});
test("configuration ordering persists atomically", async () => {
  const plans = await TamqoPlan.find().sort({ sortOrder: 1 });
  expectOk(
    await request(app)
      .post("/api/config/plans/reorder")
      .send({ ids: plans.map((p) => String(p._id)).reverse() }),
  );
  const after = await TamqoPlan.find().sort({ sortOrder: 1 });
  assert.equal(String(after[0]._id), String(plans.at(-1)._id));
  assert.equal(
    (
      await request(app)
        .post("/api/config/plans/reorder")
        .send({ ids: [String(plan._id)] })
    ).status,
    400,
  );
});
test("concurrent numbers are unique, immutable and status history is not duplicated", async () => {
  const results = await Promise.all(
    Array.from({ length: 5 }, (_, i) =>
      createOrder(
        input("TAMQO_ONLY", {
          customer: { name: "Customer " + i, phoneA: "055012345" + i },
        }),
      ),
    ),
  );
  assert.equal(new Set(results.map((o) => o.orderNumber)).size, 5);
  const id = results[0]._id;
  await transition(id, "CONFIRMED");
  await transition(id, "CONFIRMED");
  assert.equal(
    await OrderEvent.countDocuments({ orderId: id, kind: "STATUS" }),
    1,
  );
  assert.equal(
    (
      await request(app)
        .post(`/api/orders/${id}/status`)
        .send({ status: "SHIPPED" })
    ).status,
    409,
  );
});
test("optimistic revisions reject stale editing and edits are audited", async () => {
  const order = await createOrder(input());
  const data = { ...input(), note: "Edited", revision: 0 };
  expectOk(
    await request(app)
      .patch("/api/orders/" + order._id)
      .send(data),
  );
  assert.equal(
    (
      await request(app)
        .patch("/api/orders/" + order._id)
        .send(data)
    ).status,
    409,
  );
  assert.equal(
    await OrderEvent.countDocuments({ orderId: order._id, kind: "EDITED" }),
    1,
  );
  assert.equal(
    (await Order.findById(order._id)).originalData.note,
    "Test order",
  );
});
test("courier failure preserves the order and retries with lire only", async () => {
  const o = await createOrder(input());
  await transition(o._id, "CONFIRMED");
  let calls = 0;
  const service = new DeliverySyncService({
    ensureConfigured() {},
    async createPackages() {
      calls++;
      throw new AppError("Courier timed out.", 502);
    },
  });
  await assert.rejects(service.create(o._id));
  assert.ok(await Order.findById(o._id));
  const s = await Shipment.findOne({ orderId: o._id });
  assert.equal(s.syncStatus, "ERROR");
  assert.equal(s.uncertain, true);
  const retry = await service.create(o._id);
  assert.equal(retry.syncStatus, "PENDING");
  assert.equal(retry.uncertain, true);
  assert.equal(calls, 1);
});
test("missing credentials allow safe retry without an external creation attempt", async () => {
  const o = await createOrder(input());
  await transition(o._id, "CONFIRMED");
  const service = new DeliverySyncService({
    ensureConfigured() {
      throw new AppError("Not configured", 503);
    },
  });
  await assert.rejects(service.create(o._id));
  const s = await Shipment.findOne({ orderId: o._id });
  assert.equal(s.syncStatus, "ERROR");
  assert.equal(s.creationAttemptedAt, undefined);
});
test("shipment tracking refresh updates mapped status once and retains unknown values", async () => {
  const o = await createOrder(input());
  await transition(o._id, "CONFIRMED");
  await transition(o._id, "PREPARING");
  let providerStatus = "ready-code",
    calls = 0;
  process.env.DELIVERY_STATUS_MAP = JSON.stringify({
    "ready-code": "READY_TO_SHIP",
    "shipped-code": "SHIPPED",
  });
  const client = {
    ensureConfigured() {},
    async createPackages() {
      calls++;
      return {
        Colis: [
          { MessageRetour: "Good", Tracking: "AAA001", Statut: providerStatus },
        ],
      };
    },
    async readPackages() {
      return {
        Colis: [
          { MessageRetour: "Good", Tracking: "AAA001", Statut: providerStatus },
        ],
      };
    },
  };
  const service = new DeliverySyncService(client);
  await service.create(o._id);
  await service.create(o._id);
  assert.equal(calls, 1);
  await service.refresh(o._id);
  assert.equal((await Order.findById(o._id)).status, "READY_TO_SHIP");
  assert.equal(
    await OrderEvent.countDocuments({
      orderId: o._id,
      toStatus: "READY_TO_SHIP",
    }),
    1,
  );
  providerStatus = "shipped-code";
  await service.refresh(o._id);
  assert.equal((await Order.findById(o._id)).status, "SHIPPED");
  providerStatus = "undocumented";
  await service.refresh(o._id);
  assert.equal((await Order.findById(o._id)).status, "SHIPPED");
  assert.equal(
    (await Shipment.findOne({ orderId: o._id })).providerStatus,
    "undocumented",
  );
  assert.equal(
    (await Shipment.findOne({ orderId: o._id })).syncStatus,
    "SYNCED",
  );
  assert.equal((await Shipment.findOne({ orderId: o._id })).lastError, "");
  assert.equal((await Shipment.findOne({ orderId: o._id })).status, null);
  await service.refresh(o._id);
  assert.equal((await Order.findById(o._id)).status, "SHIPPED");
  delete process.env.DELIVERY_STATUS_MAP;
});
test("real ABEX lire status updates provider metadata and maps Situation", async () => {
  const order = await createOrder(input());
  await transition(order._id, "CONFIRMED");
  await transition(order._id, "PREPARING");
  await Shipment.create({
    orderId: order._id,
    agencyId: order.delivery.agencyId,
    agencyName: order.delivery.agencyName,
    provider: "PROCOLIS",
    tracking: "ABVIN086R",
    trackingKey: "ABVIN086R",
    status: "PREPARING",
  });
  const raw = {
    Colis: [
      {
        Tracking: "ABVIN086R",
        IDSituation: 28,
        Situation: "Dispatcher",
        DateH_Action: "2026-09-10T21:32:18.858",
      },
    ],
  };
  const service = new DeliverySyncService({
    async readPackages() {
      return raw;
    },
  });
  const shipment = await service.refresh(order._id);
  assert.equal(shipment.providerStatus, "Dispatcher");
  assert.equal(shipment.providerSituationId, "28");
  assert.equal(
    shipment.providerUpdatedAt.getTime(),
    new Date("2026-09-10T21:32:18.858").getTime(),
  );
  assert.equal(shipment.status, "SHIPPED");
  assert.equal(shipment.syncStatus, "SYNCED");
  assert.equal(shipment.lastError, "");
  assert.deepEqual(shipment.sanitizedProviderData, raw);
  assert.equal((await Order.findById(order._id)).status, "SHIPPED");
});
test("pagination and detailed filters are enforced server-side", async () => {
  await createOrder(input("TAMQO_ONLY"));
  await createOrder(input("LOGIX_ONLY"));
  await createOrder(input());
  const p = expectOk(await request(app).get("/api/orders?limit=1&page=2"));
  assert.equal(p.items.length, 1);
  assert.equal(p.total, 3);
  assert.equal(p.page, 2);
  for (const query of [
    "business=PARTNERSHIP",
    "commune=Alger&payment=COD",
    "source=" + source._id,
    "wilaya=" + wilaya._id,
    "catalog=" + plan._id,
    "phone=0550",
    "customer=Test",
    "search=ORD-",
  ]) {
    const r = expectOk(await request(app).get("/api/orders?" + query));
    assert.ok(r.total > 0, query);
  }
  assert.equal(
    (await request(app).get("/api/orders?business=invalid")).status,
    400,
  );
});
test("business analytics use scoped realized revenue and partnership-only orders", async () => {
  const partnership = await createOrder(input());
  for (const status of [
    "CONFIRMED",
    "PREPARING",
    "READY_TO_SHIP",
    "SHIPPED",
    "DELIVERED",
  ])
    await transition(partnership._id, status);
  const tamqo = await createOrder(input("TAMQO_ONLY"));
  await transition(tamqo._id, "CONFIRMED");
  await transition(tamqo._id, "DELIVERED");
  for (const [scope, revenue, orders] of [
    ["tamqo", 8000, 2],
    ["logix", 7000, 1],
    ["partnership", 11000, 1],
  ]) {
    const r = expectOk(
      await request(app).get(`/api/analytics/${scope}?period=today`),
    );
    assert.equal(r.metrics.netSales, revenue);
    assert.equal(r.metrics.totalOrders, orders);
  }
  const p = expectOk(
    await request(app).get("/api/analytics/partnership?period=today"),
  );
  assert.equal(p.metrics.tamqoRevenueShare, 36.36);
  assert.equal(p.metrics.logixRevenueShare, 63.64);
});
test("expense CRUD, filters, pagination and business isolation leave revenue untouched", async () => {
  const o = await createOrder(input());
  const category = await ExpenseCategory.findOne({ business: "TAMQO" }),
    logixCategory = await ExpenseCategory.findOne({ business: "LOGIX" });
  const date = new Date(Date.now() + 3600000).toISOString().slice(0, 10);
  const body = {
    business: "TAMQO",
    title: "Hosting expense",
    categoryId: String(category._id),
    amount: 500,
    expenseDate: date,
    paymentMethod: "BANK",
    note: "test",
  };
  const expense = expectOk(await request(app).post("/api/expenses").send(body));
  expectOk(
    await request(app)
      .post("/api/expenses")
      .send({
        ...body,
        business: "LOGIX",
        categoryId: String(logixCategory._id),
        amount: 1000,
      }),
  );
  const filtered = expectOk(
    await request(app).get(
      `/api/expenses?business=TAMQO&period=today&category=${category._id}&search=Hosting&paymentMethod=BANK&limit=1`,
    ),
  );
  assert.equal(filtered.total, 1);
  assert.equal(filtered.summary.totalExpenses, 500);
  assert.equal((await Order.findById(o._id)).productRevenue, 11000);
  expectOk(
    await request(app)
      .patch("/api/expenses/" + expense._id)
      .send({ ...body, amount: 600 }),
  );
  assert.equal(
    (
      await request(app)
        .post("/api/expenses")
        .send({ ...body, business: "PARTNERSHIP" })
    ).status,
    400,
  );
  assert.equal(
    (
      await request(app)
        .post("/api/expenses")
        .send({ ...body, categoryId: String(logixCategory._id) })
    ).status,
    400,
  );
  assert.equal(
    (await request(app).delete("/api/expenses/" + expense._id)).status,
    204,
  );
});
test("direct sale CRUD snapshots catalog names and never creates fulfillment records", async () => {
  const snapshotProduct = await LogixProduct.create({
      name: "Snapshot Plaque",
      price: 2500,
    }),
    actor = await User.findOne({ email: "qa@example.com" }),
    today = new Date(Date.now() + 3600000).toISOString().slice(0, 10),
    created = expectOk(
      await request(app)
        .post("/api/sales")
        .send({
          fullName: "Direct Customer",
          phoneNumber: "0559000000",
          amount: 5000,
          business: "LOGIX",
          catalogItemId: String(snapshotProduct._id),
          createdBy: {
            userId: new mongoose.Types.ObjectId(),
            name: "Impostor",
          },
        }),
    );
  assert.equal(created.quantity, 1);
  assert.equal(created.address, "");
  assert.equal(created.itemName, "Snapshot Plaque");
  assert.equal(created.createdBy.userId, String(actor._id));
  assert.equal(created.createdBy.name, actor.name);
  assert.equal(
    new Date(created.saleDate).toISOString().slice(0, 10),
    new Date(today + "T00:00:00+01:00").toISOString().slice(0, 10),
  );
  assert.equal(await Order.countDocuments(), 0);
  assert.equal(await OrderEvent.countDocuments(), 0);
  assert.equal(await Shipment.countDocuments(), 0);

  const filtered = expectOk(
    await request(app).get(
      `/api/sales?business=LOGIX&period=today&search=0559&addedBy=${actor._id}&limit=1`,
    ),
  );
  assert.equal(filtered.total, 1);
  assert.equal(filtered.items[0]._id, created._id);
  assert.equal(filtered.page, 1);
  assert.equal(filtered.limit, 1);

  snapshotProduct.name = "Renamed Plaque";
  await snapshotProduct.save();
  const updated = expectOk(
    await request(app)
      .patch(`/api/sales/${created._id}`)
      .send({ amount: 5500 }),
  );
  assert.equal(updated.itemName, "Snapshot Plaque");
  assert.equal(updated.amount, 5500);
  assert.equal(
    (
      await request(app)
        .patch(`/api/sales/${created._id}`)
        .send({
          business: "LOGIX",
          catalogItemId: String(plan._id),
        })
    ).status,
    400,
  );
  const moved = expectOk(
    await request(app)
      .patch(`/api/sales/${created._id}`)
      .send({
        business: "TAMQO",
        catalogItemId: String(plan._id),
      }),
  );
  assert.equal(moved.business, "TAMQO");
  assert.equal(moved.itemName, plan.name);

  assert.equal(
    (await request(app).delete(`/api/sales/${created._id}`)).status,
    204,
  );
  assert.equal(await Sale.countDocuments(), 0);
  assert.deepEqual(
    (
      await AuditLog.find({ resourceType: "Sale", resourceId: created._id })
        .sort({ createdAt: 1 })
        .lean()
    ).map((entry) => entry.action),
    ["SALE_CREATED", "SALE_UPDATED", "SALE_UPDATED", "SALE_DELETED"],
  );
});

test("direct sales contribute only to revenue, sold units, catalog and employee analytics", async () => {
  expectOk(
    await request(app)
      .post("/api/sales")
      .send({
        fullName: "Logix Direct",
        phoneNumber: "0559111111",
        amount: 5000,
        quantity: 2,
        business: "LOGIX",
        catalogItemId: String(product._id),
      }),
  );
  expectOk(
    await request(app)
      .post("/api/sales")
      .send({
        fullName: "Tamqo Direct",
        phoneNumber: "0559222222",
        amount: 4000,
        business: "TAMQO",
        catalogItemId: String(plan._id),
      }),
  );
  const all = expectOk(
    await request(app).get("/api/analytics/all?period=today"),
  );
  assert.equal(all.metrics.totalOrders, 0);
  assert.equal(all.metrics.confirmedOrders, 0);
  assert.equal(all.metrics.deliveredOrders, 0);
  assert.equal(all.metrics.grossSales, 9000);
  assert.equal(all.metrics.netSales, 9000);
  assert.equal(all.metrics.totalUnitsSold, 3);
  assert.equal(all.metrics.totalUnitsOrdered, 0);
  assert.equal(all.metrics.directSalesCount, 2);
  assert.equal(all.metrics.directSalesRevenue, 9000);
  assert.equal(all.metrics.directSalesUnits, 3);
  assert.equal(all.metrics.deliverySuccessRate, 0);
  assert.equal(all.metrics.totalDeliveryCharged, 0);
  assert.deepEqual(all.agencies, []);
  assert.deepEqual(all.delivery, []);
  assert.equal(
    all.products.find((row) => row.name === product.name).revenue,
    5000,
  );
  assert.equal(all.products.find((row) => row.name === product.name).units, 2);
  assert.equal(
    all.products.find((row) => row.name === plan.name).revenue,
    4000,
  );
  assert.equal(all.employees[0].netSales, 9000);
  assert.equal(all.employees[0].totalOrders, 0);
  assert.equal(all.employees[0].directSalesCount, 2);

  const tamqo = expectOk(
      await request(app).get("/api/analytics/tamqo?period=today"),
    ),
    partnership = expectOk(
      await request(app).get("/api/analytics/partnership?period=today"),
    ),
    sourceFiltered = expectOk(
      await request(app).get(
        `/api/analytics/all?period=today&source=${source._id}`,
      ),
    );
  assert.equal(tamqo.metrics.netSales, 4000);
  assert.equal(tamqo.metrics.totalUnitsSold, 1);
  assert.equal(partnership.metrics.netSales, 0);
  assert.equal(partnership.metrics.totalUnitsSold, 0);
  assert.equal(sourceFiltered.metrics.netSales, 0);

  const team = expectOk(
    await request(app).get("/api/analytics/employees?period=today&scope=ALL"),
  );
  assert.equal(team.items.length, 1);
  assert.equal(team.items[0].metrics.netSales, 9000);
  assert.equal(team.items[0].metrics.totalOrders, 0);
  assert.equal(team.items[0].metrics.directSalesCount, 2);
});

test("current balance is all-time, scoped, excludes unrealized orders, and counts direct sales once", async () => {
  const realized = await createOrder(input()),
    pending = await createOrder(input()),
    cancelled = await createOrder(input()),
    returned = await createOrder(input());
  await Promise.all([
    Order.updateOne({ _id: realized._id }, { $set: { status: "DELIVERED" } }),
    Order.updateOne({ _id: pending._id }, { $set: { status: "NEW" } }),
    Order.updateOne({ _id: cancelled._id }, { $set: { status: "CANCELLED" } }),
    Order.updateOne({ _id: returned._id }, { $set: { status: "RETURNED" } }),
    Sale.create({
      fullName: "Tamqo Direct",
      phoneNumber: "0550111111",
      amount: 4000,
      quantity: 1,
      business: "TAMQO",
      catalogItemId: plan._id,
      itemName: plan.name,
    }),
    Sale.create({
      fullName: "Logix Direct",
      phoneNumber: "0550222222",
      amount: 5000,
      quantity: 1,
      business: "LOGIX",
      catalogItemId: product._id,
      itemName: product.name,
    }),
    Expense.create({
      business: "TAMQO",
      title: "Tamqo expense",
      amount: 1000,
    }),
    Expense.create({
      business: "LOGIX",
      title: "Logix expense",
      amount: 2000,
    }),
  ]);
  const query = "period=custom&start=2020-01-01&end=2020-01-01",
    all = expectOk(await apiAgent.get(`/api/analytics/all?${query}`)),
    tamqo = expectOk(await apiAgent.get(`/api/analytics/tamqo?${query}`)),
    logix = expectOk(await apiAgent.get(`/api/analytics/logix?${query}`));
  assert.equal(all.metrics.netSales, 0);
  assert.deepEqual(all.balance, {
    realizedOrderRevenue: 11000,
    directSalesRevenue: 9000,
    totalRevenue: 20000,
    totalExpenses: 3000,
    currentBalance: 17000,
  });
  assert.deepEqual(tamqo.balance, {
    realizedOrderRevenue: 4000,
    directSalesRevenue: 4000,
    totalRevenue: 8000,
    totalExpenses: 1000,
    currentBalance: 7000,
  });
  assert.deepEqual(logix.balance, {
    realizedOrderRevenue: 7000,
    directSalesRevenue: 5000,
    totalRevenue: 12000,
    totalExpenses: 2000,
    currentBalance: 10000,
  });
});

test("balance permission, analytics scope, and business access are enforced server-side", async () => {
  const employee = expectOk(
      await apiAgent.post("/api/users").send({
        name: "Logix analyst",
        email: "balance-analyst@example.com",
        password: "employee-password",
        businessAccess: ["LOGIX"],
        permissions: [P.analytics.viewBusiness],
      }),
    ),
    agent = supertest.agent(app);
  expectOk(
    await agent.post("/api/auth/login").send({
      email: employee.email,
      password: "employee-password",
    }),
  );
  let report = expectOk(await agent.get("/api/analytics/logix?period=today"));
  assert.equal("balance" in report, false);
  assert.equal("totalExpenses" in report.metrics, false);
  await apiAgent.patch(`/api/users/${employee._id}`).send({
    permissions: [P.analytics.viewBusiness, P.finance.viewBalance],
  });
  report = expectOk(await agent.get("/api/analytics/logix?period=today"));
  assert.equal("balance" in report, true);
  assert.equal(
    (await agent.get("/api/analytics/tamqo?period=today")).status,
    403,
  );
  assert.equal(
    "balance" in expectOk(await agent.get("/api/analytics/all?period=today")),
    false,
  );
});

test("direct sale own/all permissions and business access are enforced", async () => {
  const ownUser = expectOk(
      await apiAgent.post("/api/users").send({
        name: "Own Sales Employee",
        email: "own-sales@example.com",
        password: "employee-password",
        businessAccess: ["LOGIX"],
        permissions: [
          P.sales.viewOwn,
          P.sales.create,
          P.sales.updateOwn,
          P.sales.deleteOwn,
        ],
      }),
    ),
    allUser = expectOk(
      await apiAgent.post("/api/users").send({
        name: "All Sales Employee",
        email: "all-sales@example.com",
        password: "employee-password",
        businessAccess: ["LOGIX"],
        permissions: [P.sales.viewAll, P.sales.updateAll, P.sales.deleteAll],
      }),
    ),
    ownAgent = supertest.agent(app),
    allAgent = supertest.agent(app);
  expectOk(
    await ownAgent.post("/api/auth/login").send({
      email: ownUser.email,
      password: "employee-password",
    }),
  );
  expectOk(
    await allAgent.post("/api/auth/login").send({
      email: allUser.email,
      password: "employee-password",
    }),
  );
  assert.equal((await ownAgent.get("/api/config/products")).status, 200);
  assert.equal((await ownAgent.get("/api/config/plans")).status, 403);

  const otherSale = expectOk(
      await apiAgent.post("/api/sales").send({
        fullName: "Other Owner",
        phoneNumber: "0559333333",
        amount: 1000,
        business: "LOGIX",
        catalogItemId: String(product._id),
      }),
    ),
    tamqoSale = expectOk(
      await apiAgent.post("/api/sales").send({
        fullName: "Tamqo Owner",
        phoneNumber: "0559444444",
        amount: 2000,
        business: "TAMQO",
        catalogItemId: String(plan._id),
      }),
    ),
    ownSale = expectOk(
      await ownAgent.post("/api/sales").send({
        fullName: "Own Customer",
        phoneNumber: "0559555555",
        amount: 3000,
        business: "LOGIX",
        catalogItemId: String(product._id),
        createdBy: { userId: allUser._id, name: allUser.name },
      }),
    );
  assert.equal(ownSale.createdBy.userId, ownUser._id);
  const ownList = expectOk(
    await ownAgent.get("/api/sales?business=LOGIX&period=today"),
  );
  assert.equal(ownList.total, 1);
  assert.equal(ownList.items[0]._id, ownSale._id);
  assert.equal(
    (
      await ownAgent.get(
        `/api/sales?business=LOGIX&period=today&addedBy=${otherSale.createdBy.userId}`,
      )
    ).body.total,
    0,
  );
  assert.equal((await ownAgent.get(`/api/sales/${otherSale._id}`)).status, 403);
  assert.equal(
    (await ownAgent.patch(`/api/sales/${otherSale._id}`).send({ amount: 1 }))
      .status,
    403,
  );
  assert.equal(
    (await ownAgent.delete(`/api/sales/${otherSale._id}`)).status,
    403,
  );
  assert.equal(
    (
      await ownAgent.post("/api/sales").send({
        fullName: "Forbidden Tamqo",
        phoneNumber: "0559666666",
        amount: 1000,
        business: "TAMQO",
        catalogItemId: String(plan._id),
      })
    ).status,
    403,
  );

  expectOk(await allAgent.get(`/api/sales/${ownSale._id}`));
  const updated = expectOk(
    await allAgent.patch(`/api/sales/${ownSale._id}`).send({ amount: 3500 }),
  );
  assert.equal(updated.amount, 3500);
  assert.equal(
    (
      await allAgent.patch(`/api/sales/${ownSale._id}`).send({
        business: "TAMQO",
        catalogItemId: String(plan._id),
      })
    ).status,
    403,
  );
  assert.equal((await allAgent.get(`/api/sales/${tamqoSale._id}`)).status, 403);
  assert.equal(
    (await allAgent.delete(`/api/sales/${ownSale._id}`)).status,
    204,
  );
});
test("date-range boundaries, collection audit and customer lifetime revenue", async () => {
  const o = await createOrder(input("TAMQO_ONLY"));
  await transition(o._id, "CONFIRMED");
  await transition(o._id, "DELIVERED");
  expectOk(
    await request(app)
      .post(`/api/orders/${o._id}/payment`)
      .send({ amountCollected: 4500 }),
  );
  const c = expectOk(await request(app).get("/api/customers"));
  assert.equal(c.items[0].lifetimeRevenue, 4000);
  const today = new Date(Date.now() + 3600000).toISOString().slice(0, 10);
  const r = expectOk(
    await request(app).get(
      `/api/analytics/tamqo?period=custom&start=${today}&end=${today}`,
    ),
  );
  assert.equal(r.metrics.totalOrders, 1);
  assert.equal(r.metrics.amountOutstanding, 0);
  const old = expectOk(
    await request(app).get(
      "/api/analytics/tamqo?period=custom&start=2020-01-01&end=2020-01-01",
    ),
  );
  assert.equal(old.metrics.totalOrders, 0);
});
test("secrets never appear in integration status, errors, or shipment response data", async () => {
  process.env.DELIVERY_API_TOKEN = "test-token-secret";
  process.env.DELIVERY_API_KEY = "test-key-secret";
  const r = expectOk(await request(app).get("/api/delivery/status"));
  assert.equal(JSON.stringify(r).includes("test-token-secret"), false);
  const response = await request(app)
    .post("/api/orders")
    .set("Origin", "https://hostile.example")
    .send(input());
  assert.equal(response.status, 403);
  delete process.env.DELIVERY_API_TOKEN;
  delete process.env.DELIVERY_API_KEY;
});
test("administrator authentication protects records and rejects cross-origin writes", async () => {
  const raw = supertest(app);
  assert.equal((await raw.get("/api/orders")).status, 401);
  assert.equal(
    (
      await raw
        .post("/api/auth/login")
        .send({ email: "qa@example.com", password: "incorrect" })
    ).status,
    401,
  );
  const agent = supertest.agent(app);
  expectOk(
    await agent
      .post("/api/auth/login")
      .send({ email: "qa@example.com", password: "test-only-password" }),
  );
  expectOk(await agent.get("/api/orders"));
  assert.equal(
    (
      await agent
        .post("/api/orders")
        .set("Origin", "https://other.example")
        .send(input())
    ).status,
    403,
  );
  assert.equal((await agent.post("/api/auth/logout")).status, 204);
  assert.equal((await agent.get("/api/orders")).status, 401);
});
test("concurrent shipment creation sends exactly one external request", async () => {
  const order = await createOrder(input());
  await transition(order._id, "CONFIRMED");
  let calls = 0;
  const service = new DeliverySyncService({
    ensureConfigured() {},
    async createPackages() {
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 40));
      return { Colis: [{ MessageRetour: "Good", Tracking: "CONCURRENT-1" }] };
    },
  });
  await Promise.allSettled([
    service.create(order._id),
    service.create(order._id),
  ]);
  assert.equal(calls, 1);
  assert.equal(await Shipment.countDocuments({ orderId: order._id }), 1);
});
test("provider forward jumps record only observed statuses and cannot reopen a terminal order", async () => {
  const order = await createOrder(input());
  await transition(order._id, "CONFIRMED");
  process.env.DELIVERY_STATUS_MAP = JSON.stringify({
    delivered: "DELIVERED",
    shipped: "SHIPPED",
  });
  let status = "delivered";
  try {
    const service = new DeliverySyncService({
      ensureConfigured() {},
      async createPackages() {
        return {
          Colis: [
            { MessageRetour: "Good", Tracking: "FORWARD-1", Statut: status },
          ],
        };
      },
      async readPackages() {
        return {
          Colis: [
            { MessageRetour: "Good", Tracking: "FORWARD-1", Statut: status },
          ],
        };
      },
    });
    await service.create(order._id);
    const saved = await Order.findById(order._id);
    assert.equal(saved.status, "DELIVERED");
    assert.deepEqual(
      saved.statusHistory.map((h) => h.status),
      ["NEW", "CONFIRMED", "DELIVERED"],
    );
    status = "shipped";
    await service.refresh(order._id);
    assert.equal((await Order.findById(order._id)).status, "DELIVERED");
    assert.equal(
      (await Shipment.findOne({ orderId: order._id })).syncStatus,
      "ERROR",
    );
  } finally {
    delete process.env.DELIVERY_STATUS_MAP;
  }
});
test("ready verifies En préparation before pret and transitions an In Production order", async () => {
  const order = await createOrder(input());
  await transition(order._id, "CONFIRMED");
  await transition(order._id, "PREPARING");
  await Order.updateOne({ _id: order._id }, { "tracking.stage": "AT_PRODUCTION" });
  let readyCalls = 0,
    providerStatus = "En préparation",
    readCalls = 0;
  process.env.DELIVERY_STATUS_MAP = JSON.stringify({
    preparing: "PREPARING",
    ready: "READY_TO_SHIP",
  });
  try {
    const service = new DeliverySyncService({
      ensureConfigured() {},
      async createPackages() {
        return {
          Colis: [
            {
              MessageRetour: "Good",
              Tracking: "READY-1",
              Statut: providerStatus,
            },
          ],
        };
      },
      async readPackages() {
        readCalls++;
        return {
          Colis: [
            {
              MessageRetour: "Good",
              Tracking: "READY-1",
              Statut: providerStatus,
            },
          ],
        };
      },
      async readyPackages() {
        readyCalls++;
        providerStatus = "ready";
        return { Colis: [{ Tracking: "READY-1", MessageRetour: "Good" }] };
      },
    });
    await service.create(order._id);
    await service.ready(order._id);
    assert.equal(readyCalls, 1);
    assert.equal(readCalls, 1);
    assert.equal((await Order.findById(order._id)).status, "READY_TO_SHIP");
  } finally {
    delete process.env.DELIVERY_STATUS_MAP;
  }
});
test("calendar rollovers and fractional catalog cents are rejected", async () => {
  assert.equal(
    (
      await request(app).get(
        "/api/analytics/tamqo?period=custom&start=2026-02-30&end=2026-03-05",
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await request(app)
        .patch("/api/config/plans/" + plan._id)
        .send({ price: 0.001 })
    ).status,
    400,
  );
});

test("registration key is backend-only and creates an unprivileged employee", async () => {
  const key = "registration-key-for-tests";
  const settings = expectOk(
    await apiAgent.patch("/api/settings/registration").send({
      registrationKey: key,
      registrationEnabled: true,
    }),
  );
  assert.equal("registrationKeyHash" in settings, false);
  assert.equal(JSON.stringify(settings).includes(key), false);

  assert.equal(
    (
      await supertest(app).post("/api/auth/register").send({
        name: "Wrong Key",
        email: "wrong-key@example.com",
        password: "employee-password",
        registrationKey: "incorrect-registration-key",
      })
    ).status,
    403,
  );

  const employeeAgent = supertest.agent(app);
  const registration = expectOk(
    await employeeAgent.post("/api/auth/register").send({
      name: "Registered Employee",
      email: "registered@example.com",
      password: "employee-password",
      registrationKey: key,
      role: "SUPER_ADMIN",
      businessAccess: ["LOGIX", "TAMQO"],
      permissions: [P.orders.viewAll],
    }),
  );
  assert.equal(registration.user.role, "EMPLOYEE");
  assert.deepEqual(registration.user.businessAccess, []);
  assert.deepEqual(registration.user.permissions, []);
  assert.equal((await employeeAgent.get("/api/orders")).status, 403);
  assert.equal(
    JSON.stringify(await RegistrationSetting.findById("registration")).includes(
      key,
    ),
    false,
  );
});

test("order creator is derived from session and own scope cannot be bypassed", async () => {
  const employee = expectOk(
    await apiAgent.post("/api/users").send({
      name: "Order Employee",
      email: "orders@example.com",
      password: "employee-password",
      role: "EMPLOYEE",
      businessAccess: ["TAMQO"],
      permissions: [P.orders.create, P.orders.viewOwn, P.analytics.viewOwn],
    }),
  );
  const employeeAgent = supertest.agent(app);
  expectOk(
    await employeeAgent.post("/api/auth/login").send({
      email: employee.email,
      password: "employee-password",
    }),
  );
  await createOrder(input("TAMQO_ONLY"), {
    userId: (await User.findOne({ email: "qa@example.com" }))._id,
    name: "Test Super Admin",
  });
  const created = expectOk(
    await employeeAgent.post("/api/orders").send({
      ...input("TAMQO_ONLY"),
      createdBy: { userId: new mongoose.Types.ObjectId(), name: "Impostor" },
    }),
  );
  assert.equal(created.createdBy.userId, employee._id);
  assert.equal(created.createdBy.name, employee.name);
  const list = expectOk(await employeeAgent.get("/api/orders"));
  assert.equal(list.total, 1);
  assert.equal(list.items[0]._id, created._id);
  const report = expectOk(
    await employeeAgent.get("/api/analytics/all?period=today"),
  );
  assert.equal(report.metrics.totalOrders, 1);
});

test("business access blocks direct expense API calls", async () => {
  const employee = expectOk(
    await apiAgent.post("/api/users").send({
      name: "Logix Expense Employee",
      email: "logix-expenses@example.com",
      password: "employee-password",
      businessAccess: ["LOGIX"],
      permissions: [P.expenses.create, P.expenses.view],
    }),
  );
  const employeeAgent = supertest.agent(app);
  expectOk(
    await employeeAgent.post("/api/auth/login").send({
      email: employee.email,
      password: "employee-password",
    }),
  );
  assert.equal(
    (
      await employeeAgent.post("/api/expenses").send({
        business: "TAMQO",
        title: "Forbidden expense",
        amount: 100,
      })
    ).status,
    403,
  );
  const created = expectOk(
    await employeeAgent.post("/api/expenses").send({
      business: "LOGIX",
      title: "Allowed expense",
      amount: 100,
    }),
  );
  assert.equal(created.createdBy.userId, employee._id);
  assert.equal(created.business, "LOGIX");
});

test("admins cannot escalate privileges or modify a Super Admin", async () => {
  const admin = expectOk(
    await apiAgent.post("/api/users").send({
      name: "Restricted Admin",
      email: "restricted-admin@example.com",
      password: "employee-password",
      role: "ADMIN",
      businessAccess: ["LOGIX"],
      permissions: [
        P.users.view,
        P.users.create,
        P.users.update,
        P.users.disable,
        P.users.permissions,
      ],
    }),
  );
  const adminAgent = supertest.agent(app);
  expectOk(
    await adminAgent.post("/api/auth/login").send({
      email: admin.email,
      password: "employee-password",
    }),
  );
  assert.equal(
    (
      await adminAgent.post("/api/users").send({
        name: "Escalated User",
        email: "escalated@example.com",
        password: "employee-password",
        role: "SUPER_ADMIN",
        businessAccess: ["LOGIX"],
        permissions: [],
      })
    ).status,
    403,
  );
  const superAdmin = await User.findOne({ email: "qa@example.com" });
  assert.equal(
    (
      await adminAgent.patch(`/api/users/${superAdmin._id}`).send({
        status: "DISABLED",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await apiAgent.patch(`/api/users/${superAdmin._id}`).send({
        permissions: [],
      })
    ).status,
    403,
  );
  assert.equal((await User.findById(superAdmin._id)).status, "ACTIVE");
});

test("revoked and disabled sessions stop authorizing immediately", async () => {
  const employee = expectOk(
    await apiAgent.post("/api/users").send({
      name: "Session Employee",
      email: "sessions@example.com",
      password: "employee-password",
      businessAccess: [],
      permissions: [P.sessions.viewOwn, P.sessions.revokeOwn],
    }),
  );
  const employeeAgent = supertest.agent(app);
  expectOk(
    await employeeAgent.post("/api/auth/login").send({
      email: employee.email,
      password: "employee-password",
    }),
  );
  const sessions = expectOk(await employeeAgent.get("/api/auth/sessions"));
  assert.equal(sessions.length, 1);
  assert.equal("tokenHash" in sessions[0], false);
  assert.equal(
    (await employeeAgent.delete(`/api/auth/sessions/${sessions[0]._id}`))
      .status,
    204,
  );
  assert.equal((await employeeAgent.get("/api/auth/me")).status, 401);

  const disabledAgent = supertest.agent(app);
  expectOk(
    await disabledAgent.post("/api/auth/login").send({
      email: employee.email,
      password: "employee-password",
    }),
  );
  expectOk(
    await apiAgent
      .patch(`/api/users/${employee._id}`)
      .send({ status: "DISABLED" }),
  );
  assert.equal((await disabledAgent.get("/api/auth/me")).status, 401);
  assert.equal(
    await Session.countDocuments({ userId: employee._id, revokedAt: null }),
    0,
  );
});

test("migration creates one ABEX agency and per-Wilaya rates idempotently", async () => {
  await migrate();
  await migrate();
  const agencies = await DeliveryAgency.find({ code: "ABEX" });
  assert.equal(agencies.length, 1);
  assert.deepEqual([...agencies[0].businesses].sort(), ["LOGIX", "TAMQO"]);
  assert.equal(
    await DeliveryRate.countDocuments({ agencyId: agencies[0]._id }),
    await Wilaya.countDocuments(),
  );
  assert.ok(await AuditLog.exists({ action: "USER_CREATED" }));
});

test("delivery agency viewing uses any assigned business while assignments require all", async () => {
  const agencies = {};
  for (const [key, businesses] of [
    ["logix", ["LOGIX"]],
    ["tamqo", ["TAMQO"]],
    ["shared", ["LOGIX", "TAMQO"]],
  ]) {
    agencies[key] = expectOk(
      await apiAgent.post("/api/delivery-agencies").send({
        name: `${key} access courier`,
        code: `${key.toUpperCase()}_ACCESS_COURIER`,
        businesses,
        integrationType: "MANUAL",
      }),
    );
    expectOk(
      await apiAgent
        .post(`/api/delivery-agencies/${agencies[key]._id}/rates`)
        .send({
          wilayaId: String(wilaya._id),
          homePrice: 600,
          deskPrice: 400,
          active: true,
        }),
    );
  }

  async function employeeAgentFor(name, businessAccess, permissions) {
    const email = `${name.toLowerCase()}-agency-access@example.com`;
    const employee = expectOk(
      await apiAgent.post("/api/users").send({
        name: `${name} Agency Employee`,
        email,
        password: "employee-password",
        businessAccess,
        permissions,
      }),
    );
    const agent = supertest.agent(app);
    expectOk(
      await agent.post("/api/auth/login").send({
        email,
        password: "employee-password",
      }),
    );
    return { employee, agent };
  }

  const logix = await employeeAgentFor(
    "Logix",
    ["LOGIX"],
    [P.deliveryAgencies.view],
  );
  const tamqo = await employeeAgentFor(
    "Tamqo",
    ["TAMQO"],
    [P.deliveryAgencies.view],
  );
  const shared = await employeeAgentFor(
    "Shared",
    ["LOGIX", "TAMQO"],
    [P.deliveryAgencies.view, P.deliveryAgencies.assignBusinesses],
  );

  const visibleCodes = async (agent) =>
    expectOk(await agent.get("/api/delivery-agencies")).map(
      (agency) => agency.code,
    );
  const logixCodes = await visibleCodes(logix.agent);
  assert.ok(logixCodes.includes(agencies.logix.code));
  assert.ok(logixCodes.includes(agencies.shared.code));
  assert.equal(logixCodes.includes(agencies.tamqo.code), false);
  const tamqoCodes = await visibleCodes(tamqo.agent);
  assert.ok(tamqoCodes.includes(agencies.tamqo.code));
  assert.ok(tamqoCodes.includes(agencies.shared.code));
  assert.equal(tamqoCodes.includes(agencies.logix.code), false);
  const sharedCodes = await visibleCodes(shared.agent);
  assert.ok(
    [agencies.logix.code, agencies.tamqo.code, agencies.shared.code].every(
      (code) => sharedCodes.includes(code),
    ),
  );

  for (const { agent, allowed, denied } of [
    {
      agent: logix.agent,
      allowed: [agencies.logix, agencies.shared],
      denied: agencies.tamqo,
    },
    {
      agent: tamqo.agent,
      allowed: [agencies.tamqo, agencies.shared],
      denied: agencies.logix,
    },
  ]) {
    for (const agency of allowed) {
      expectOk(await agent.get(`/api/delivery-agencies/${agency._id}`));
      const rates = expectOk(
        await agent.get(`/api/delivery-agencies/${agency._id}/rates`),
      );
      assert.equal(rates.length, 1);
    }
    assert.equal(
      (await agent.get(`/api/delivery-agencies/${denied._id}`)).status,
      403,
    );
    assert.equal(
      (await agent.get(`/api/delivery-agencies/${denied._id}/rates`)).status,
      403,
    );
  }

  await apiAgent.patch(`/api/users/${logix.employee._id}`).send({
    permissions: [P.deliveryAgencies.view, P.deliveryAgencies.assignBusinesses],
  });
  const refreshedSession = expectOk(await logix.agent.get("/api/auth/session"));
  assert.ok(
    refreshedSession.user.permissions.includes(
      P.deliveryAgencies.assignBusinesses,
    ),
  );
  assert.equal(
    (
      await logix.agent
        .patch(`/api/delivery-agencies/${agencies.shared._id}`)
        .send({ businesses: ["LOGIX"] })
    ).status,
    403,
  );
  expectOk(
    await shared.agent
      .patch(`/api/delivery-agencies/${agencies.tamqo._id}`)
      .send({ businesses: ["LOGIX", "TAMQO"] }),
  );
});

test("agency assignment, rates, manual shipments, snapshots and credentials are safe", async () => {
  const manual = expectOk(
    await apiAgent.post("/api/delivery-agencies").send({
      name: "Logix Manual Courier",
      code: "LOGIX_MANUAL",
      businesses: ["LOGIX"],
      integrationType: "MANUAL",
    }),
  );
  expectOk(
    await apiAgent.post(`/api/delivery-agencies/${manual._id}/rates`).send({
      wilayaId: String(wilaya._id),
      homePrice: 777,
      deskPrice: 555,
      active: true,
    }),
  );
  const logixAgencies = expectOk(
    await apiAgent.get("/api/delivery-agencies?business=LOGIX"),
  );
  assert.ok(logixAgencies.some((agency) => agency._id === manual._id));
  const tamqoAgencies = expectOk(
    await apiAgent.get("/api/delivery-agencies?business=TAMQO"),
  );
  assert.equal(
    tamqoAgencies.some((agency) => agency._id === manual._id),
    false,
  );
  const partnershipAgencies = expectOk(
    await apiAgent.get("/api/delivery-agencies?business=PARTNERSHIP"),
  );
  assert.equal(
    partnershipAgencies.every(
      (agency) =>
        agency.businesses.includes("LOGIX") &&
        agency.businesses.includes("TAMQO"),
    ),
    true,
  );

  const order = expectOk(
    await apiAgent.post("/api/orders").send({
      ...input("LOGIX_ONLY"),
      delivery: {
        type: "HOME",
        exchange: false,
        agencyId: manual._id,
      },
    }),
  );
  assert.equal(order.deliveryCharged, 777);
  assert.equal(order.delivery.agencyName, manual.name);
  expectOk(await apiAgent.post(`/api/orders/${order._id}/confirm`));
  const shipment = expectOk(
    await apiAgent
      .post(`/api/orders/${order._id}/shipment`)
      .send({ tracking: "MANUAL-TRACKING-1" }),
  );
  assert.equal(shipment.provider, "MANUAL");
  assert.equal(shipment.agencyName, manual.name);
  assert.equal(
    (await apiAgent.delete(`/api/delivery-agencies/${manual._id}`)).status,
    409,
  );
  const disabled = expectOk(
    await apiAgent
      .patch(`/api/delivery-agencies/${manual._id}`)
      .send({ active: false }),
  );
  assert.equal(disabled.active, false);
  assert.equal(
    (await Order.findById(order._id)).delivery.agencyName,
    manual.name,
  );
  const connection = expectOk(
    await apiAgent.post(`/api/delivery-agencies/${manual._id}/test`),
  );
  assert.equal(connection.success, true);

  const previousKey = process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY;
  process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY =
    "7062cd732174631a214045d0843c9a767114180397e4a67c9a242e7b894d759f";
  try {
    const apiAgency = expectOk(
      await apiAgent.post("/api/delivery-agencies").send({
        name: "API Courier",
        code: "API_COURIER",
        businesses: ["LOGIX", "TAMQO"],
        integrationType: "API",
        apiProvider: "PROCOLIS",
        config: { baseUrl: "https://procolis.com/api_v1" },
        credentials: {
          token: "provider-token-secret",
          key: "provider-key-secret",
        },
      }),
    );
    const responseText = JSON.stringify(apiAgency);
    assert.equal(responseText.includes("provider-token-secret"), false);
    assert.equal(responseText.includes("provider-key-secret"), false);
    assert.equal(apiAgency.credentialsConfigured, true);
    const stored = await DeliveryAgency.findById(apiAgency._id).select(
      "+encryptedCredentials",
    );
    assert.ok(stored.encryptedCredentials);
    assert.equal(
      stored.encryptedCredentials.includes("provider-token-secret"),
      false,
    );
    assert.equal(
      JSON.stringify(
        await AuditLog.find({ resourceId: String(apiAgency._id) }),
      ).includes("provider-token-secret"),
      false,
    );
  } finally {
    if (previousKey === undefined)
      delete process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY;
    else process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY = previousKey;
  }
});

test("customer updates require permission and preserve order snapshots", async () => {
  const order = expectOk(
    await apiAgent.post("/api/orders").send(input("TAMQO_ONLY")),
  );
  const customer = expectOk(
    await apiAgent.get(`/api/customers/${order.customerId}`),
  );
  const updated = expectOk(
    await apiAgent.patch(`/api/customers/${customer._id}`).send({
      name: "Updated Customer",
      phoneA: "0660123456",
      phoneB: "",
    }),
  );
  assert.equal(updated.name, "Updated Customer");
  assert.equal(updated.normalizedPhone, "+213660123456");
  const historical = await Order.findById(order._id);
  assert.equal(historical.customer.name, "Test Customer");
  assert.equal(historical.customer.normalizedPhone, "+213550123456");
});

// Real HTTP boundary with per-agency encrypted credentials, never live ABEX.
async function courierFixture(
  t,
  reply,
  { manual = false, enabled = true, timeout = 1000 } = {},
) {
  const previousKey = process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY;
  const previousTimeout = process.env.DELIVERY_TIMEOUT_MS;
  process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY = "a1".repeat(32);
  process.env.DELIVERY_TIMEOUT_MS = String(timeout);
  const calls = [];
  const server = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const body = text ? JSON.parse(text) : null;
    const committed = body?.Colis?.[0]?.id_Externe
      ? await Order.findOne({ orderNumber: body.Colis[0].id_Externe }).lean()
      : null;
    calls.push({
      method: req.method,
      url: req.url,
      headers: req.headers,
      body,
      committed,
    });
    reply(req, res, calls.length, body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const agency = await DeliveryAgency.create({
    name: "HTTP test courier",
    code: "HTTP_TEST",
    businesses: ["LOGIX", "TAMQO"],
    integrationType: manual ? "MANUAL" : "API",
    apiProvider: manual ? "MANUAL" : "PROCOLIS",
    capabilities: {
      createShipment: enabled,
      tracking: true,
      readyToShip: true,
      pricing: true,
    },
    config: { baseUrl: `http://127.0.0.1:${server.address().port}` },
    encryptedCredentials: manual
      ? undefined
      : encryptCredentials({
          token: "agency-token-private",
          key: "agency-key-private",
        }),
    credentialsConfigured: !manual,
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await DeliveryAgency.deleteOne({ _id: agency._id });
    if (previousKey === undefined)
      delete process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY;
    else process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY = previousKey;
    if (previousTimeout === undefined) delete process.env.DELIVERY_TIMEOUT_MS;
    else process.env.DELIVERY_TIMEOUT_MS = previousTimeout;
  });
  return {
    agency,
    calls,
    input: input("LOGIX_ONLY", {
      delivery: { agencyId: String(agency._id), type: "HOME", exchange: false },
      deliveryCharged: 500,
    }),
  };
}
function jsonReply(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

test("API order automatically creates one unconfirmed parcel after local commit", async (t) => {
  const f = await courierFixture(t, (_req, res) =>
    jsonReply(res, 200, {
      Colis: [{ Tracking: "AUTO-001", MessageRetour: "Good" }],
      metadata: { token: "private" },
    }),
  );
  const response = await apiAgent.post("/api/orders").send(f.input);
  assert.equal(response.status, 201);
  const o = response.body,
    s = await Shipment.findOne({ orderId: o._id });
  assert.equal(o.status, "NEW");
  assert.equal(o.shipment.tracking, "AUTO-001");
  assert.equal(o.shipmentSync.success, true);
  assert.equal(s.syncStatus, "SYNCED");
  assert.equal(s.uncertain, false);
  assert.equal(s.providerAccepted, true);
  assert.deepEqual(s.sanitizedProviderData, {
    Colis: [{ Tracking: "AUTO-001", MessageRetour: "Good" }],
    metadata: {},
  });
  assert.equal(f.calls.length, 1);
  const call = f.calls[0],
    parcel = call.body.Colis[0];
  assert.equal(call.method, "POST");
  assert.equal(call.url, "/add_colis");
  assert.equal(call.headers.token, "agency-token-private");
  assert.equal(call.headers.key, "agency-key-private");
  assert.match(call.headers["content-type"], /^application\/json/);
  assert.equal(String(call.committed._id), o._id);
  assert.equal(call.committed.status, "NEW");
  assert.equal(parcel.Confrimee, "0");
  assert.equal(parcel.IDWilaya, "16");
  assert.equal(parcel.Total, "7500");
  assert.equal(parcel.id_Externe, o.orderNumber);
  assert.equal(parcel.Tracking, o.orderNumber);
  assert.equal(call.headers.authorization, undefined);
  assert.equal("Package" in call.body, false);
  assert.equal(o.revision, (await Order.findById(o._id)).revision);
  expectOk(await apiAgent.post(`/api/orders/${o._id}/shipment`));
  assert.equal(f.calls.length, 1);
  const unchangedEdit = await apiAgent
    .patch(`/api/orders/${o._id}`)
    .send({ ...f.input, revision: o.revision });
  assert.equal(unchangedEdit.status, 200);
  assert.equal(unchangedEdit.body.revision, o.revision + 1);
  assert.equal(f.calls.length, 1);
  assert.equal(
    (await apiAgent.post(`/api/orders/${o._id}/cancel`).send({})).status,
    409,
  );
});

test("full order edit recalculates totals and snapshots all courier fields without a shipment", async () => {
  const created = await createOrder(input("PARTNERSHIP"), { userId: (await User.findOne({ email: "qa@example.com" }))._id, name: "Test Super Admin" });
  const otherWilaya = await Wilaya.findOne({ agencyId: "31" });
  const changed = input("PARTNERSHIP", {
    customer: { name: "Changed Customer", phoneA: "0550998877", phoneB: "0660112233" },
    location: { wilayaId: String(otherWilaya._id), commune: "New Commune", address: "New Street 42" },
    sourceId: String(source._id), note: "New note",
    items: [{ business: "TAMQO", catalogItemId: String(plan._id), quantity: 2, unitPrice: 1250.25 },
      { business: "LOGIX", catalogItemId: String(product._id), quantity: 3, unitPrice: 1999.99 }],
    deliveryCharged: 750, delivery: { agencyId: String(created.delivery.agencyId), type: "STOP_DESK", exchange: true },
    payment: { method: "MIXED", amountPaidOnline: 1000 },
  });
  const response = await apiAgent.patch(`/api/orders/${created._id}`).send({ ...changed, revision: created.revision, totalOrderValue: 1 });
  const edited = expectOk(response);
  assert.equal(edited.customer.name, "Changed Customer");
  assert.equal(edited.customer.phoneB, "0660112233");
  assert.equal(edited.location.wilayaName, otherWilaya.name);
  assert.equal(edited.location.address, "New Street 42");
  assert.equal(edited.tamqoRevenue, 2500.5);
  assert.equal(edited.logixRevenue, 5999.97);
  assert.equal(edited.totalOrderValue, 9250.47);
  assert.equal(edited.payment.amountToCollect, 8250.47);
  assert.equal((await apiAgent.patch(`/api/orders/${created._id}`).send({ ...changed, revision: created.revision })).status, 409);
  assert.equal(await OrderEvent.countDocuments({ orderId: created._id, kind: "EDITED" }), 1);
  assert.equal(await AuditLog.countDocuments({ resourceId: String(created._id), action: "ORDER_UPDATED" }), 1);
});

test("manual and unsupported API shipments allow explicit synchronized edits", async (t) => {
  const manual = await courierFixture(t, (_req, res) => jsonReply(res, 500, {}), { manual: true });
  const created = expectOk(await apiAgent.post("/api/orders").send(manual.input));
  expectOk(await apiAgent.post(`/api/orders/${created._id}/confirm`));
  expectOk(await apiAgent.post(`/api/orders/${created._id}/shipment`).send({ tracking: "MANUAL-EDIT-1" }));
  const current = await Order.findById(created._id);
  const changed = { ...manual.input, location: { ...manual.input.location, address: "Updated manual address" }, revision: current.revision };
  const edited = expectOk(await apiAgent.patch(`/api/orders/${created._id}`).send(changed));
  assert.equal(edited.location.address, "Updated manual address");
  assert.equal(await OrderEvent.countDocuments({ orderId: created._id, type: "SHIPMENT_MANUAL_UPDATE" }), 1);
  assert.equal(await AuditLog.countDocuments({ resourceId: created._id, action: "SHIPMENT_MANUAL_UPDATE" }), 1);
});

test("unsupported API parcel changes require confirmation and never invent a provider endpoint", async (t) => {
  const f = await courierFixture(t, (_req, res) => jsonReply(res, 200, { Colis: [{ Tracking: "API-EDIT-1", MessageRetour: "Good" }] }));
  const created = expectOk(await apiAgent.post("/api/orders").send(f.input));
  const body = { ...f.input, location: { ...f.input.location, address: "Updated courier address" }, revision: created.revision };
  assert.equal((await apiAgent.patch(`/api/orders/${created._id}`).send(body)).status, 409);
  assert.equal((await Order.findById(created._id)).location.address, f.input.location.address);
  const edited = expectOk(await apiAgent.patch(`/api/orders/${created._id}`).send({ ...body, providerUpdateConfirmed: true }));
  assert.equal(edited.location.address, "Updated courier address");
  assert.equal(f.calls.length, 1);
  assert.equal(await OrderEvent.countDocuments({ orderId: created._id, type: "SHIPMENT_MANUAL_UPDATE_CONFIRMED" }), 1);
});

test("capability-backed API edits call the provider with canonical parcel mapping", async (t) => {
  const f = await courierFixture(t, (_req, res) => jsonReply(res, 200, { Colis: [{ Tracking: "API-EDIT-2", MessageRetour: "Good" }] }));
  f.agency.capabilities.updateShipment = true;
  await f.agency.save();
  const payloads = [];
  const prior = DeliveryClient.prototype.updateShipment;
  DeliveryClient.prototype.updateShipment = async function (_shipment, payload) { payloads.push(payload); return { success: true }; };
  t.after(() => { if (prior) DeliveryClient.prototype.updateShipment = prior; else delete DeliveryClient.prototype.updateShipment; });
  const created = expectOk(await apiAgent.post("/api/orders").send(f.input));
  const body = { ...f.input, customer: { ...f.input.customer, name: "Courier Edited" },
    items: [{ business: "LOGIX", catalogItemId: String(product._id), quantity: 3, unitPrice: 2000 }], revision: created.revision };
  const edited = expectOk(await apiAgent.patch(`/api/orders/${created._id}`).send(body));
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].Colis[0].Client, "Courier Edited");
  assert.equal(payloads[0].Colis[0].Total, "6500");
  assert.equal(edited.totalOrderValue, 6500);
  assert.equal(await OrderEvent.countDocuments({ orderId: created._id, type: "SHIPMENT_UPDATE" }), 1);
});

test("failed provider edit preserves CRM data and exposes shipment error", async (t) => {
  const f = await courierFixture(t, (_req, res) => jsonReply(res, 200, { Colis: [{ Tracking: "API-EDIT-FAIL", MessageRetour: "Good" }] }));
  f.agency.capabilities.updateShipment = true;
  await f.agency.save();
  const prior = DeliveryClient.prototype.updateShipment;
  DeliveryClient.prototype.updateShipment = async () => { throw new AppError("Provider update failed", 502); };
  t.after(() => { if (prior) DeliveryClient.prototype.updateShipment = prior; else delete DeliveryClient.prototype.updateShipment; });
  const created = expectOk(await apiAgent.post("/api/orders").send(f.input));
  const response = await apiAgent.patch(`/api/orders/${created._id}`).send({ ...f.input,
    location: { ...f.input.location, address: "Should not save" }, revision: created.revision });
  assert.equal(response.status, 502);
  assert.equal((await Order.findById(created._id)).location.address, f.input.location.address);
  const shipment = await Shipment.findOne({ orderId: created._id });
  assert.equal(shipment.syncStatus, "ERROR");
  assert.match(shipment.lastError, /Provider update failed/);
  assert.equal(await OrderEvent.countDocuments({ orderId: created._id, type: "SHIPMENT_UPDATE_FAILED" }), 1);
  assert.equal(await AuditLog.countDocuments({ resourceId: created._id, action: "SHIPMENT_UPDATE_FAILED" }), 1);
});

test("terminal orders reject content edits while in-delivery orders remain editable", async () => {
  const created = await createOrder(input("LOGIX_ONLY"), { userId: (await User.findOne({ email: "qa@example.com" }))._id,
    name: "Test Super Admin" });
  await Order.updateOne({ _id: created._id }, { $set: { status: "SHIPPED" } });
  const shipped = expectOk(await apiAgent.patch(`/api/orders/${created._id}`).send({
    ...input("LOGIX_ONLY", { location: { ...input("LOGIX_ONLY").location, address: "In delivery update" } }),
    revision: created.revision,
  }));
  assert.equal(shipped.location.address, "In delivery update");
  await Order.updateOne({ _id: created._id }, { $set: { status: "DELIVERED" } });
  assert.equal((await apiAgent.patch(`/api/orders/${created._id}`).send({ ...input("LOGIX_ONLY"), revision: shipped.revision })).status, 409);
});

test("agency changes require old parcel deletion before linking the new shipment", async (t) => {
  const f = await courierFixture(t, (_req, res) => jsonReply(res, 200, { Colis: [{ Tracking: "AGENCY-OLD-1", MessageRetour: "Good" }] }));
  const next = await DeliveryAgency.create({ name: "New manual agency", code: "NEW_MANUAL_EDIT", active: true,
    businesses: ["LOGIX"], integrationType: "MANUAL", apiProvider: "MANUAL",
    capabilities: { createShipment: true, tracking: true, readyToShip: true, pricing: false } });
  t.after(() => DeliveryAgency.deleteOne({ _id: next._id }));
  const created = expectOk(await apiAgent.post("/api/orders").send(f.input));
  const body = { ...f.input, delivery: { ...f.input.delivery, agencyId: String(next._id) }, revision: created.revision };
  assert.equal((await apiAgent.patch(`/api/orders/${created._id}`).send(body)).status, 409);
  assert.equal(String((await Shipment.findOne({ orderId: created._id })).agencyId), String(f.agency._id));
  const edited = expectOk(await apiAgent.patch(`/api/orders/${created._id}`).send({ ...body, providerDeletionConfirmed: true }));
  assert.equal(edited.delivery.agencyId, String(next._id));
  const shipment = await Shipment.findOne({ orderId: created._id });
  assert.equal(shipment.provider, "MANUAL");
  assert.equal(shipment.tracking, undefined);
  assert.equal(await OrderEvent.countDocuments({ orderId: created._id, type: "SHIPMENT_MANUAL_DELETE_CONFIRMED" }), 1);
  assert.equal(f.calls.length, 1);
});

test("supported provider deletion runs first and failures remain visible", async (t) => {
  const f = await courierFixture(t, (_req, res) => jsonReply(res, 200, { Colis: [{ Tracking: "DELETE-API-1", MessageRetour: "Good" }] }));
  f.agency.capabilities.deleteShipment = true;
  await f.agency.save();
  let fail = true, calls = 0;
  const prior = DeliveryClient.prototype.deleteShipment;
  DeliveryClient.prototype.deleteShipment = async function () {
    calls++;
    if (fail) throw new AppError("Provider deletion failed", 502);
    return { success: true };
  };
  t.after(() => { if (prior) DeliveryClient.prototype.deleteShipment = prior; else delete DeliveryClient.prototype.deleteShipment; });
  const created = expectOk(await apiAgent.post("/api/orders").send(f.input));
  assert.equal((await apiAgent.delete(`/api/orders/${created._id}`).send({ revision: created.revision })).status, 502);
  assert.equal((await Order.findById(created._id)).deletedAt, undefined);
  assert.equal((await Shipment.findOne({ orderId: created._id })).syncStatus, "ERROR");
  assert.equal(await OrderEvent.countDocuments({ orderId: created._id, type: "SHIPMENT_DELETE_FAILED" }), 1);
  fail = false;
  const removed = expectOk(await apiAgent.delete(`/api/orders/${created._id}`).send({ revision: created.revision }));
  assert.ok(removed.deletedAt);
  assert.equal(calls, 2);
  assert.equal(f.calls.length, 1);
});

test("soft deletion retains records and excludes orders from lists, analytics, customers and sync", async () => {
  const created = await createOrder(input("PARTNERSHIP"), { userId: (await User.findOne({ email: "qa@example.com" }))._id, name: "Test Super Admin" });
  const removed = expectOk(await apiAgent.delete(`/api/orders/${created._id}`).send({ revision: created.revision, reason: "Duplicate" }));
  assert.ok(removed.deletedAt);
  assert.equal((await Order.findById(created._id)).deleteReason, "Duplicate");
  assert.equal((await apiAgent.get("/api/orders")).body.total, 0);
  assert.equal((await apiAgent.get("/api/orders?deleted=only")).body.total, 1);
  assert.equal((await apiAgent.get("/api/analytics/all?period=year")).body.metrics.totalOrders, 0);
  assert.equal((await apiAgent.get("/api/analytics/all?period=year&export=true")).body.metrics.totalOrders, 0);
  assert.equal((await apiAgent.get("/api/customers")).body.total, 0);
  assert.equal((await deliveryService.syncBatch()).scanned, 0);
  assert.equal((await apiAgent.post(`/api/orders/${created._id}/refund`).send({ revision: removed.revision, amount: 1 })).status, 409);
  assert.equal((await apiAgent.patch(`/api/orders/${created._id}`).send({ ...input(), revision: removed.revision })).status, 409);
  assert.equal((await apiAgent.post(`/api/orders/${created._id}/confirm`)).status, 409);
  assert.equal(await OrderEvent.countDocuments({ orderId: created._id, kind: "DELETED" }), 1);
  assert.equal(await AuditLog.countDocuments({ resourceId: String(created._id), action: "ORDER_DELETED" }), 1);
});

test("shipment soft deletion requires provider confirmation and retains tracking", async () => {
  const created = await createOrder(input("LOGIX_ONLY"), { userId: (await User.findOne({ email: "qa@example.com" }))._id, name: "Test Super Admin" });
  await Shipment.create({ orderId: created._id, agencyId: created.delivery.agencyId,
    agencyName: created.delivery.agencyName, provider: "PROCOLIS", tracking: "DELETE-TRACKING-1",
    trackingKey: "DELETE-TRACKING-1", creationAttemptedAt: new Date(), providerAccepted: true });
  assert.equal((await apiAgent.delete(`/api/orders/${created._id}`).send({ revision: created.revision })).status, 409);
  const removed = expectOk(await apiAgent.delete(`/api/orders/${created._id}`).send({ revision: created.revision,
    providerDeletionConfirmed: true }));
  assert.ok(removed.deletedAt);
  assert.equal((await Shipment.findOne({ orderId: created._id })).tracking, "DELETE-TRACKING-1");
  assert.equal(await OrderEvent.countDocuments({ orderId: created._id, kind: "DELETED" }), 1);
});

test("deleting an order excludes its retained system return fee from balance", async () => {
  const created = await createOrder(input("LOGIX_ONLY"), { userId: (await User.findOne({ email: "qa@example.com" }))._id,
    name: "Test Super Admin" });
  await Expense.create({ business: "LOGIX", title: "Delivery Return Fee", amount: 150,
    systemGenerated: true, sourceType: "DELIVERY_FAILURE_FEE", sourceOrderId: created._id });
  const before = expectOk(await apiAgent.get("/api/analytics/all?period=year"));
  assert.equal(before.balance.currentBalance, -150);
  expectOk(await apiAgent.delete(`/api/orders/${created._id}`).send({ revision: created.revision }));
  const after = expectOk(await apiAgent.get("/api/analytics/all?period=year"));
  assert.equal(after.balance.currentBalance, 0);
  assert.equal(await Expense.countDocuments({ sourceOrderId: created._id }), 1);
});

test("refunds validate received money, retain gross sales and allocate partnership net revenue", async () => {
  const created = await createOrder(input("PARTNERSHIP", { payment: { method: "ONLINE", amountPaidOnline: 11500 } }),
    { userId: (await User.findOne({ email: "qa@example.com" }))._id, name: "Test Super Admin" });
  await Order.updateOne({ _id: created._id }, { $set: { status: "DELIVERED" },
    $push: { statusHistory: { status: "CONFIRMED", at: new Date(), actor: "admin" } } });
  const first = expectOk(await apiAgent.post(`/api/orders/${created._id}/refund`).send({
    revision: created.revision, amount: 1000.25, allocation: "LOGIX", note: "Partial" }));
  assert.equal(first.refundedAmount, 1000.25);
  const second = expectOk(await apiAgent.post(`/api/orders/${created._id}/refund`).send({
    revision: first.revision, amount: 500, allocation: "TAMQO" }));
  assert.equal(second.refundedAmount, 1500.25);
  assert.equal(second.refunds.length, 2);
  assert.equal(second.totalOrderValue, 11500);
  assert.equal((await apiAgent.post(`/api/orders/${created._id}/refund`).send({ revision: second.revision, amount: 0.001 })).status, 400);
  assert.equal((await apiAgent.post(`/api/orders/${created._id}/refund`).send({ revision: second.revision, amount: 10000 })).status, 409);
  assert.equal((await apiAgent.post(`/api/orders/${created._id}/refund`).send({ revision: first.revision, amount: 1 })).status, 409);
  const all = expectOk(await apiAgent.get("/api/analytics/all?period=year"));
  const logix = expectOk(await apiAgent.get("/api/analytics/logix?period=year"));
  const tamqo = expectOk(await apiAgent.get("/api/analytics/tamqo?period=year"));
  assert.equal(all.metrics.grossSales, 11000);
  assert.equal(all.metrics.totalRefunded, 1500.25);
  assert.equal(all.metrics.netSales, 9499.75);
  assert.equal(all.metrics.refundCount, 2);
  assert.equal(logix.metrics.netSales, 5999.75);
  assert.equal(tamqo.metrics.netSales, 3500);
  assert.equal(all.balance.currentBalance, 9499.75);
  assert.equal((await apiAgent.get("/api/customers")).body.items[0].lifetimeRevenue, 9499.75);
  assert.equal(await Expense.countDocuments({ sourceOrderId: created._id }), 0);
  assert.equal(await OrderEvent.countDocuments({ orderId: created._id, kind: "REFUND" }), 2);
  assert.equal(await AuditLog.countDocuments({ resourceId: String(created._id), action: "ORDER_REFUND" }), 2);
});

test("whole-order partnership refund is allocated proportionally with exact cents", async () => {
  const created = await createOrder(input("PARTNERSHIP", { payment: { method: "ONLINE", amountPaidOnline: 11500 } }),
    { userId: (await User.findOne({ email: "qa@example.com" }))._id, name: "Test Super Admin" });
  const refunded = expectOk(await apiAgent.post(`/api/orders/${created._id}/refund`).send({
    revision: created.revision, amount: 100.01, allocation: "WHOLE" }));
  assert.equal(refunded.refunds[0].allocations.LOGIX, 63.64);
  assert.equal(refunded.refunds[0].allocations.TAMQO, 36.37);
  assert.equal(Math.round((refunded.refunds[0].allocations.LOGIX + refunded.refunds[0].allocations.TAMQO) * 100), 10001);
});

test("edit, delete and refund enforce own/all permissions and business access", async () => {
  const employee = expectOk(await apiAgent.post("/api/users").send({ name: "Order Mutator",
    email: "order-mutator@example.com", password: "employee-password", role: "EMPLOYEE",
    businessAccess: ["LOGIX"], permissions: [P.orders.viewOwn, P.orders.updateOwn,
      P.orders.deleteOwn, P.orders.refundOwn] }));
  const employeeAgent = supertest.agent(app);
  expectOk(await employeeAgent.post("/api/auth/login").send({ email: employee.email, password: "employee-password" }));
  const paid = input("LOGIX_ONLY", { payment: { method: "ONLINE", amountPaidOnline: 7500 } });
  const own = await createOrder(paid, { userId: employee._id, name: employee.name });
  const other = await createOrder(paid, { userId: (await User.findOne({ email: "qa@example.com" }))._id,
    name: "Test Super Admin" });
  assert.equal((await employeeAgent.patch(`/api/orders/${other._id}`).send({ ...paid, revision: other.revision })).status, 403);
  assert.equal((await employeeAgent.post(`/api/orders/${other._id}/refund`).send({ revision: other.revision, amount: 10 })).status, 403);
  assert.equal((await employeeAgent.delete(`/api/orders/${other._id}`).send({ revision: other.revision })).status, 403);
  const edited = expectOk(await employeeAgent.patch(`/api/orders/${own._id}`).send({ ...paid, note: "Employee edit", revision: own.revision }));
  const refunded = expectOk(await employeeAgent.post(`/api/orders/${own._id}/refund`).send({ revision: edited.revision, amount: 10 }));
  expectOk(await employeeAgent.delete(`/api/orders/${own._id}`).send({ revision: refunded.revision }));
  const tamqo = await createOrder(input("TAMQO_ONLY", { payment: { method: "ONLINE", amountPaidOnline: 4500 } }),
    { userId: employee._id, name: employee.name });
  assert.equal((await employeeAgent.post(`/api/orders/${tamqo._id}/refund`).send({ revision: tamqo.revision, amount: 10 })).status, 403);
  assert.equal((await employeeAgent.delete(`/api/orders/${tamqo._id}`).send({ revision: tamqo.revision })).status, 403);
});

test("manual and capability-disabled agencies do not automatically send parcels", async (t) => {
  const f = await courierFixture(t, (_req, res) => jsonReply(res, 500, {}), {
    manual: true,
  });
  let o = expectOk(await apiAgent.post("/api/orders").send(f.input));
  assert.equal(o.shipment, null);
  assert.equal(o.shipmentSync.attempted, false);
  assert.equal(await (await providerFor(f.agency._id)).testCredentials(), true);
  expectOk(await apiAgent.post(`/api/orders/${o._id}/confirm`));
  assert.equal(
    expectOk(await apiAgent.post(`/api/orders/${o._id}/shipment`).send({}))
      .provider,
    "MANUAL",
  );
  await DeliveryAgency.updateOne(
    { _id: f.agency._id },
    {
      integrationType: "API",
      apiProvider: "PROCOLIS",
      "capabilities.createShipment": false,
    },
  );
  o = expectOk(await apiAgent.post("/api/orders").send(f.input));
  assert.equal(o.shipment, null);
  assert.equal(f.calls.length, 0);
});

test("unknown success is retained and retries only read deterministic tracking", async (t) => {
  const f = await courierFixture(t, (req, res, _n, body) =>
    jsonReply(
      res,
      200,
      req.url === "/add_colis"
        ? { result: "received agency-token-private" }
        : { Colis: [{ Tracking: body.Colis[0].Tracking, Statut: "unknown" }] },
    ),
  );
  const o = expectOk(await apiAgent.post("/api/orders").send(f.input));
  assert.equal(o.shipment.syncStatus, "PENDING");
  assert.equal(o.shipment.providerAccepted, false);
  const linked = expectOk(
    await apiAgent.post("/api/orders/" + o._id + "/shipment"),
  );
  assert.equal(linked.tracking, o.orderNumber);
  assert.equal(linked.uncertain, false);
  assert.equal(linked.syncStatus, "SYNCED");
  assert.equal(linked.lastError, "");
  assert.equal(linked.providerStatus, "unknown");
  assert.equal((await Order.findById(o._id)).status, "NEW");
  assert.deepEqual(
    f.calls.map((c) => c.url),
    ["/add_colis", "/lire"],
  );
  assert.deepEqual(f.calls[1].body, { Colis: [{ Tracking: o.orderNumber }] });
  assert.equal(await Order.countDocuments(), 1);
});

for (const status of [400, 401, 500])
  test(`HTTP ${status} preserves order and sanitized provider diagnostics`, async (t) => {
    const f = await courierFixture(t, (_req, res) =>
      jsonReply(res, status, {
        message: "Invalid parcel agency-token-private agency-key-private",
        token: "secret",
        cookies: "secret",
      }),
    );
    const response = await apiAgent.post("/api/orders").send(f.input);
    assert.equal(response.status, 201);
    const o = response.body,
      s = await Shipment.findOne({ orderId: o._id });
    assert.equal(await Order.countDocuments(), 1);
    assert.equal(o.shipmentSync.success, false);
    assert.equal(s.syncStatus, "ERROR");
    assert.equal(s.providerAccepted, false);
    assert.match(s.lastError, /Invalid parcel/);
    assert.equal(s.sanitizedProviderData.status, status);
    assert.equal(s.sanitizedProviderData.endpoint, "/add_colis");
    assert.equal(JSON.stringify(s).includes("private"), false);
    assert.equal(JSON.stringify(s).includes("secret"), false);
    assert.equal(
      (await apiAgent.post(`/api/orders/${o._id}/shipment`)).status,
      200,
    );
    assert.equal(f.calls.length, 2);
    assert.equal(f.calls[1].url, "/lire");
  });

test("HTTP timeout keeps one recoverable order and retries with lire", async (t) => {
  const f = await courierFixture(t, () => {}, { timeout: 100 });
  const response = await apiAgent.post("/api/orders").send(f.input);
  assert.equal(response.status, 201);
  const o = response.body;
  assert.equal(await Order.countDocuments(), 1);
  assert.equal(o.shipment.syncStatus, "ERROR");
  assert.equal(o.shipment.uncertain, true);
  assert.match(o.shipment.lastError, /timed out/);
  assert.equal(
    (await apiAgent.post(`/api/orders/${o._id}/shipment`)).status,
    200,
  );
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].url, "/lire");
});

test("credential test uses GET token with agency headers and validates activated Statut", async (t) => {
  const f = await courierFixture(t, (_req, res) =>
    jsonReply(res, 200, { Statut: "Acc\u00e8s activ\u00e9" }),
  );
  expectOk(await apiAgent.post(`/api/delivery-agencies/${f.agency._id}/test`));
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].method, "GET");
  assert.equal(f.calls[0].url, "/token");
  assert.equal(f.calls[0].headers.token, "agency-token-private");
  assert.equal(f.calls[0].headers.key, "agency-key-private");
});

test("credential test rejects an explicit non-activated HTTP 200 response", async (t) => {
  const f = await courierFixture(t, (_req, res) =>
    jsonReply(res, 200, { Statut: "Acc\u00e8s refus\u00e9" }),
  );
  const response = await apiAgent.post(
    `/api/delivery-agencies/${f.agency._id}/test`,
  );
  assert.equal(response.status, 422);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, "/token");
});

test("Double Tracking reconciles with lire and never repeats add_colis", async (t) => {
  const f = await courierFixture(t, (req, res, _n, body) =>
    jsonReply(
      res,
      200,
      req.url === "/add_colis"
        ? {
            Colis: [
              {
                Tracking: body.Colis[0].Tracking,
                MessageRetour: "Double Tracking",
              },
            ],
          }
        : {
            Colis: [
              {
                Tracking: body.Colis[0].Tracking,
                Statut: "existing",
              },
            ],
          },
    ),
  );
  const order = expectOk(await apiAgent.post("/api/orders").send(f.input));
  assert.equal(order.shipment.syncStatus, "SYNCED");
  assert.equal(order.shipment.lastError, "");
  assert.equal(order.shipment.providerStatus, "existing");
  assert.equal(order.shipment.uncertain, false);
  assert.equal(order.shipment.tracking, order.orderNumber);
  assert.equal(order.shipment.messageRetour, "Double Tracking");
  assert.deepEqual(
    f.calls.map((call) => call.url),
    ["/add_colis", "/lire"],
  );
  assert.equal(f.calls.filter((call) => call.url === "/add_colis").length, 1);
  assert.deepEqual(f.calls[1].body, {
    Colis: [{ Tracking: order.orderNumber }],
  });
});

test("explicit provider rejection on HTTP success remains a recoverable error", async (t) => {
  const f = await courierFixture(t, (_req, res) =>
    jsonReply(res, 200, {
      Colis: [{ MessageRetour: "Some provider error" }],
    }),
  );
  const o = expectOk(await apiAgent.post("/api/orders").send(f.input));
  const shipment = await Shipment.findOne({ orderId: o._id }).lean();
  assert.equal(shipment.syncStatus, "ERROR");
  assert.equal(shipment.providerAccepted, false);
  assert.equal(shipment.lastError, "Some provider error");
  assert.equal(shipment.sanitizedProviderData.status, 200);
  assert.equal(shipment.sanitizedProviderData.statusText, "OK");
  assert.equal(
    shipment.sanitizedProviderData.body.Colis[0].MessageRetour,
    "Some provider error",
  );
  assert.equal(
    (await apiAgent.post(`/api/orders/${o._id}/shipment`)).status,
    409,
  );
  assert.equal(f.calls.length, 1);
});

test("uncertain parcel can be linked with documented tracking lookup and then refreshed", async (t) => {
  let externalId;
  const f = await courierFixture(t, (req, res) =>
    jsonReply(
      res,
      200,
      req.url === "/add_colis"
        ? { received: true }
        : { Colis: [{ Tracking: "LINK-001", id_Externe: externalId }] },
    ),
  );
  const o = expectOk(await apiAgent.post("/api/orders").send(f.input));
  externalId = "WRONG-ORDER";
  assert.equal(
    (
      await apiAgent
        .post(`/api/orders/${o._id}/shipment/reconcile`)
        .send({ tracking: "LINK-001" })
    ).status,
    409,
  );
  externalId = o.orderNumber;
  const linked = expectOk(
    await apiAgent
      .post(`/api/orders/${o._id}/shipment/reconcile`)
      .send({ tracking: "LINK-001" }),
  );
  assert.equal(linked.tracking, "LINK-001");
  assert.equal(linked.uncertain, false);
  assert.equal(linked.syncStatus, "SYNCED");
  expectOk(await apiAgent.post(`/api/orders/${o._id}/shipment/refresh`));
  assert.equal(f.calls.filter((c) => c.url === "/add_colis").length, 1);
  assert.ok(f.calls.slice(1).every((c) => c.url === "/lire"));
});

test("stale tracking reconciliation cannot replace a new in-flight reservation", async () => {
  const o = await createOrder(input());
  let releaseLookup,
    lookupStarted,
    releaseCreate,
    createStarted,
    calls = 0;
  const lookupReady = new Promise((resolve) => {
    lookupStarted = resolve;
  });
  const createReady = new Promise((resolve) => {
    createStarted = resolve;
  });
  const service = new DeliverySyncService({
    ensureConfigured() {},
    async createPackages() {
      calls++;
      if (calls === 1) return {};
      createStarted();
      return new Promise((resolve) => {
        releaseCreate = resolve;
      });
    },
    async readPackages() {
      lookupStarted();
      return new Promise((resolve) => {
        releaseLookup = resolve;
      });
    },
  });
  await service.create(o._id);
  const lookup = service.reconcile(o._id, "OLD-TRACKING");
  await lookupReady;
  await service.reconcile(o._id, undefined, true);
  const retry = service.create(o._id);
  await createReady;
  releaseLookup({ Tracking: "OLD-TRACKING" });
  await assert.rejects(lookup, /Shipment changed/);
  await assert.rejects(
    service.reconcile(o._id, undefined, true),
    /still in progress/,
  );
  releaseCreate({ Tracking: "CURRENT-TRACKING", MessageRetour: "Good" });
  assert.equal((await retry).tracking, "CURRENT-TRACKING");
  assert.equal(calls, 2);
});

test("delivery sync batches by agency, uses order terminal state, persists outcomes, and isolates failures", async (t) => {
  const previousMap = process.env.DELIVERY_STATUS_MAP;
  process.env.DELIVERY_STATUS_MAP = JSON.stringify({
    " delivered ": "DELIVERED",
  });
  t.after(() => {
    if (previousMap === undefined) delete process.env.DELIVERY_STATUS_MAP;
    else process.env.DELIVERY_STATUS_MAP = previousMap;
  });
  const fixture = await courierFixture(t, (req, res, _call, body) => {
      assert.equal(req.url, "/lire");
      jsonReply(res, 200, {
        Colis: body.Colis.flatMap(({ Tracking }) =>
          Tracking === "SYNC-A"
            ? [{ Tracking, Statut: "Delivered", MessageRetour: "Good" }]
            : Tracking === "SYNC-B"
              ? [
                  {
                    Tracking,
                    Statut: "  Mystery   Status  ",
                    MessageRetour: "Good",
                  },
                ]
              : [],
        ),
      });
    }),
    orders = await Promise.all([
      createOrder(fixture.input),
      createOrder(fixture.input),
      createOrder(fixture.input),
      createOrder(fixture.input),
    ]);
  await Order.updateMany(
    { _id: { $in: orders.slice(0, 3).map((order) => order._id) } },
    { $set: { status: "SHIPPED" } },
  );
  await Order.updateOne(
    { _id: orders[3]._id },
    { $set: { status: "DELIVERED" } },
  );
  await Shipment.create(
    orders.map((order, index) => ({
      orderId: order._id,
      agencyId: fixture.agency._id,
      agencyName: fixture.agency.name,
      provider: "PROCOLIS",
      tracking: ["SYNC-A", "SYNC-B", "SYNC-C", "SYNC-TERMINAL"][index],
      trackingKey: ["SYNC-A", "SYNC-B", "SYNC-C", "SYNC-TERMINAL"][index],
      // Deliberately opposite for two records: eligibility must use Order.status.
      status: index === 0 ? "DELIVERED" : "SHIPPED",
    })),
  );
  const logs = [],
    originalLog = console.log;
  console.log = (...parts) => logs.push(parts.join(" "));
  let run;
  try {
    run = await deliveryService.syncBatch({ trigger: "CRON" });
  } finally {
    console.log = originalLog;
  }
  assert.equal(fixture.calls.length, 1);
  assert.equal(fixture.calls[0].url, "/lire");
  assert.deepEqual(
    fixture.calls[0].body.Colis.map((row) => row.Tracking).sort(),
    ["SYNC-A", "SYNC-B", "SYNC-C"],
  );
  assert.equal(run.status, "PARTIAL");
  assert.deepEqual(
    {
      scanned: run.scanned,
      eligible: run.eligible,
      attempted: run.attempted,
      successful: run.successful,
      changed: run.changed,
      unchanged: run.unchanged,
      terminalReached: run.terminalReached,
      unknownStatuses: run.unknownStatuses,
      failed: run.failed,
      skipped: run.skipped,
    },
    {
      scanned: 3,
      eligible: 3,
      attempted: 3,
      successful: 2,
      changed: 2,
      unchanged: 1,
      terminalReached: 1,
      unknownStatuses: 1,
      failed: 1,
      skipped: 0,
    },
  );
  assert.deepEqual(run.skipReasons, {
    noShipment: 0,
    noTracking: 0,
    missingAgency: 0,
    manualAgency: 0,
    trackingDisabled: 0,
  });
  assert.equal(logs.length, 1);
  assert.match(logs[0], /^\[DELIVERY SYNC\] trigger=CRON/);
  assert.equal(logs[0].includes("agency-token-private"), false);
  assert.equal(logs[0].includes("agency-key-private"), false);
  const storedRun = await DeliverySyncRun.findById(run.runId),
    items = await DeliverySyncItem.find({ runId: run.runId }).sort({
      tracking: 1,
    });
  assert.equal(storedRun.status, "PARTIAL");
  assert.equal(items.length, 3);
  assert.deepEqual(
    items.map((item) => item.result),
    ["SUCCESS", "UNKNOWN_STATUS", "ERROR"],
  );
  assert.deepEqual(
    {
      beforeProviderStatus: items[0].beforeProviderStatus || null,
      afterProviderStatus: items[0].afterProviderStatus,
      beforeOrderStatus: items[0].beforeOrderStatus,
      afterOrderStatus: items[0].afterOrderStatus,
      changed: items[0].changed,
      terminalReached: items[0].terminalReached,
    },
    {
      beforeProviderStatus: null,
      afterProviderStatus: "Delivered",
      beforeOrderStatus: "SHIPPED",
      afterOrderStatus: "DELIVERED",
      changed: true,
      terminalReached: true,
    },
  );
  assert.equal(items[1].afterProviderStatus, "Mystery   Status");
  assert.equal(items[1].afterOrderStatus, "SHIPPED");
  assert.equal(items[1].error, null);
  assert.equal(
    (await Shipment.findOne({ tracking: "SYNC-B" })).syncStatus,
    "SYNCED",
  );
  assert.equal((await Shipment.findOne({ tracking: "SYNC-B" })).status, null);
  assert.equal((await Order.findById(orders[2]._id)).status, "SHIPPED");
  assert.ok((await Shipment.findOne({ tracking: "SYNC-A" })).lastSyncedAt);
  assert.ok((await Shipment.findOne({ tracking: "SYNC-B" })).lastSyncedAt);
  assert.equal(
    (await Shipment.findOne({ tracking: "SYNC-C" })).lastSyncedAt,
    undefined,
  );

  const manual = expectOk(await apiAgent.post("/api/delivery-sync/run"));
  assert.equal(manual.trigger, "MANUAL");
  assert.equal(fixture.calls.length, 2);
  assert.deepEqual(
    fixture.calls[1].body.Colis.map((row) => row.Tracking).sort(),
    ["SYNC-B", "SYNC-C"],
  );
  assert.equal(await DeliverySyncRun.countDocuments(), 2);
  const history = expectOk(await apiAgent.get("/api/delivery-sync/runs"));
  assert.equal(history.total, 2);
  const detail = expectOk(
    await apiAgent.get(`/api/delivery-sync/runs/${manual.runId}`),
  );
  assert.equal(detail.run.trigger, "MANUAL");
  assert.equal(detail.items.length, 2);

  const initial = expectOk(await apiAgent.get("/api/delivery-sync/status"));
  assert.equal(initial.cronEnabled, true);
  assert.equal(initial.loggingEnabled, true);
  assert.equal(
    (
      await apiAgent
        .put("/api/delivery-sync/settings")
        .send({ intervalMinutes: 0 })
    ).status,
    400,
  );
  const saved = expectOk(
    await apiAgent.put("/api/delivery-sync/settings").send({
      cronEnabled: false,
      intervalMinutes: 5,
      loggingEnabled: false,
    }),
  );
  assert.equal(saved.enabled, false);
  assert.equal(saved.intervalMs, 300000);
  assert.equal(saved.loggingEnabled, false);
  assert.equal(saved.nextRunAt, null);
  try {
    const silent = expectOk(await apiAgent.post("/api/delivery-sync/run"));
    assert.equal(silent.logged, false);
    assert.equal(silent.trigger, "MANUAL");
    assert.equal(await DeliverySyncRun.countDocuments(), 2);
    assert.equal(
      await DeliverySyncItem.countDocuments({ runId: silent.runId }),
      0,
    );
  } finally {
    await mongoose.connection
      .collection("deliverysyncsettings")
      .deleteMany({});
  }
});

test("delivery sync scans all non-terminal orders and reports eligibility skip reasons", async (t) => {
  const apiFixture = await courierFixture(t, (req, res, _call, body) => {
      assert.equal(req.url, "/lire");
      jsonReply(res, 200, {
        Colis: body.Colis.map(({ Tracking }) => ({
          Tracking,
          Situation: Tracking === "API-TRACK" ? "Livrée" : "Dispatcher",
        })),
      });
    }),
    manualAgency = await DeliveryAgency.create({
      name: "Sync manual courier",
      code: "SYNC_MANUAL",
      businesses: ["LOGIX"],
      integrationType: "MANUAL",
      apiProvider: "MANUAL",
      capabilities: { tracking: true },
    }),
    trackingDisabledAgency = await DeliveryAgency.create({
      name: "Sync tracking-disabled courier",
      code: "SYNC_TRACKING_DISABLED",
      businesses: ["LOGIX"],
      integrationType: "API",
      apiProvider: "PROCOLIS",
      capabilities: { tracking: false },
    }),
    manualInput = input("LOGIX_ONLY", {
      delivery: {
        agencyId: String(manualAgency._id),
        type: "HOME",
        exchange: false,
      },
      deliveryCharged: 500,
    }),
    trackingDisabledInput = input("LOGIX_ONLY", {
      delivery: {
        agencyId: String(trackingDisabledAgency._id),
        type: "HOME",
        exchange: false,
      },
      deliveryCharged: 500,
    });
  t.after(() =>
    DeliveryAgency.deleteMany({
      _id: { $in: [manualAgency._id, trackingDisabledAgency._id] },
    }),
  );

  const [imported, apiTracked, NO_SHIPMENT, noTracking, missingAgency, manual, trackingDisabled, terminal] =
    await Promise.all([
      createOrder(apiFixture.input),
      createOrder(apiFixture.input),
      createOrder(apiFixture.input),
      createOrder(apiFixture.input),
      createOrder(apiFixture.input),
      createOrder(manualInput),
      createOrder(trackingDisabledInput),
      createOrder(apiFixture.input),
    ]);
  await Promise.all([
    Order.updateOne({ _id: imported._id }, { $set: { status: "SHIPPED" } }),
    Order.updateOne(
      { _id: apiTracked._id },
      { $set: { status: "SHIPPED" } },
    ),
    Order.updateOne(
      { _id: noTracking._id },
      { $set: { status: "CONFIRMED" } },
    ),
    Order.updateOne(
      { _id: missingAgency._id },
      {
        $set: {
          status: "PREPARING",
          "delivery.agencyId": new mongoose.Types.ObjectId(),
        },
      },
    ),
    Order.updateOne(
      { _id: manual._id },
      { $set: { status: "READY_TO_SHIP" } },
    ),
    Order.updateOne(
      { _id: trackingDisabled._id },
      { $set: { status: "FAILED_DELIVERY" } },
    ),
    Order.updateOne({ _id: terminal._id }, { $set: { status: "DELIVERED" } }),
  ]);
  const missingAgencyId = (await Order.findById(missingAgency._id)).delivery
    .agencyId;
  await Shipment.create([
    {
      orderId: imported._id,
      agencyId: apiFixture.agency._id,
      agencyName: apiFixture.agency.name,
      origin: "EXCEL_IMPORT",
      provider: "PROCOLIS",
      tracking: "IMPORT-TRACK",
      trackingKey: "IMPORT-TRACK",
      status: "SHIPPED",
    },
    {
      orderId: apiTracked._id,
      agencyId: apiFixture.agency._id,
      agencyName: apiFixture.agency.name,
      provider: "PROCOLIS",
      tracking: "API-TRACK",
      trackingKey: "API-TRACK",
      status: "SHIPPED",
    },
    {
      orderId: noTracking._id,
      agencyId: apiFixture.agency._id,
      agencyName: apiFixture.agency.name,
      provider: "PROCOLIS",
      status: "CONFIRMED",
    },
    {
      orderId: missingAgency._id,
      agencyId: missingAgencyId,
      agencyName: "Missing agency",
      provider: "PROCOLIS",
      tracking: "MISSING-AGENCY",
      trackingKey: "MISSING-AGENCY",
      status: "PREPARING",
    },
    {
      orderId: manual._id,
      agencyId: manualAgency._id,
      agencyName: manualAgency.name,
      provider: "MANUAL",
      tracking: "MANUAL-SKIP",
      trackingKey: "MANUAL-SKIP",
      status: "READY_TO_SHIP",
    },
    {
      orderId: trackingDisabled._id,
      agencyId: trackingDisabledAgency._id,
      agencyName: trackingDisabledAgency.name,
      provider: "PROCOLIS",
      tracking: "TRACKING-DISABLED",
      trackingKey: "TRACKING-DISABLED",
      status: "FAILED_DELIVERY",
    },
    {
      orderId: terminal._id,
      agencyId: apiFixture.agency._id,
      agencyName: apiFixture.agency.name,
      provider: "PROCOLIS",
      tracking: "ALREADY-DELIVERED",
      trackingKey: "ALREADY-DELIVERED",
      status: "DELIVERED",
    },
  ]);

  const first = await deliveryService.syncBatch({ trigger: "CRON" });
  assert.deepEqual(
    {
      scanned: first.scanned,
      eligible: first.eligible,
      attempted: first.attempted,
      skipped: first.skipped,
    },
    { scanned: 7, eligible: 2, attempted: 2, skipped: 5 },
  );
  assert.deepEqual(first.skipReasons, {
    noShipment: 1,
    noTracking: 1,
    missingAgency: 1,
    manualAgency: 1,
    trackingDisabled: 1,
  });
  assert.equal(apiFixture.calls.length, 1);
  assert.equal(apiFixture.calls[0].url, "/lire");
  assert.deepEqual(
    apiFixture.calls[0].body.Colis.map((row) => row.Tracking).sort(),
    ["API-TRACK", "IMPORT-TRACK"],
  );
  assert.equal(
    apiFixture.calls.some((call) => call.url === "/add_colis"),
    false,
  );
  assert.ok(NO_SHIPMENT);
  assert.equal((await Order.findById(apiTracked._id)).status, "DELIVERED");
  assert.equal(
    (await Shipment.findOne({ orderId: imported._id })).syncStatus,
    "SYNCED",
  );
  const stored = await DeliverySyncRun.findById(first.runId).lean();
  assert.deepEqual(stored.skipReasons, first.skipReasons);
  const history = expectOk(await apiAgent.get("/api/delivery-sync/runs"));
  assert.deepEqual(history.items[0].skipReasons, first.skipReasons);

  const second = await deliveryService.syncBatch({ trigger: "CRON" });
  assert.deepEqual(
    {
      scanned: second.scanned,
      eligible: second.eligible,
      attempted: second.attempted,
      skipped: second.skipped,
    },
    { scanned: 6, eligible: 1, attempted: 1, skipped: 5 },
  );
  assert.equal(apiFixture.calls.length, 2);
  assert.deepEqual(apiFixture.calls[1].body.Colis, [
    { Tracking: "IMPORT-TRACK" },
  ]);
});

test("an active MongoDB delivery lease prevents concurrent cron execution", async (t) => {
  const previousMap = process.env.DELIVERY_STATUS_MAP;
  process.env.DELIVERY_STATUS_MAP = JSON.stringify({ shipped: "SHIPPED" });
  t.after(() => {
    if (previousMap === undefined) delete process.env.DELIVERY_STATUS_MAP;
    else process.env.DELIVERY_STATUS_MAP = previousMap;
  });
  let requestStarted, releaseRequest;
  const started = new Promise((resolve) => {
      requestStarted = resolve;
    }),
    blocked = new Promise((resolve) => {
      releaseRequest = resolve;
    }),
    fixture = await courierFixture(t, async (_req, res, _call, body) => {
      requestStarted();
      await blocked;
      jsonReply(res, 200, {
        Colis: body.Colis.map(({ Tracking }) => ({
          Tracking,
          Statut: "shipped",
          MessageRetour: "Good",
        })),
      });
    }),
    order = await createOrder(fixture.input);
  await Order.updateOne({ _id: order._id }, { $set: { status: "SHIPPED" } });
  await Shipment.create({
    orderId: order._id,
    agencyId: fixture.agency._id,
    agencyName: fixture.agency.name,
    provider: "PROCOLIS",
    tracking: "LOCKED-SYNC",
    trackingKey: "LOCKED-SYNC",
    status: "SHIPPED",
  });
  const first = deliveryService.syncBatch({ trigger: "CRON" });
  await started;
  const second = await deliveryService.syncBatch({ trigger: "CRON" });
  assert.equal(second.scanned, 0);
  assert.equal(second.skipped, 0);
  assert.equal(second.attempted, 0);
  releaseRequest();
  assert.equal((await first).status, "COMPLETED");
  assert.equal(fixture.calls.length, 1);
  assert.equal(await DeliverySyncRun.countDocuments(), 2);
});

test("delivery sync log permissions protect history and manual execution independently", async () => {
  const viewer = expectOk(
      await apiAgent.post("/api/users").send({
        name: "Sync viewer",
        email: "sync-viewer@example.com",
        password: "employee-password",
        businessAccess: [],
        permissions: [P.deliverySync.view],
      }),
    ),
    viewerAgent = supertest.agent(app),
    denied = supertest.agent(app);
  expectOk(
    await viewerAgent.post("/api/auth/login").send({
      email: viewer.email,
      password: "employee-password",
    }),
  );
  assert.equal(
    (await viewerAgent.get("/api/delivery-sync/status")).status,
    200,
  );
  assert.equal((await viewerAgent.get("/api/delivery-sync/runs")).status, 200);
  assert.equal((await viewerAgent.post("/api/delivery-sync/run")).status, 403);
  assert.equal(
    (
      await viewerAgent
        .put("/api/delivery-sync/settings")
        .send({ cronEnabled: false })
    ).status,
    403,
  );
  const deniedUser = expectOk(
    await apiAgent.post("/api/users").send({
      name: "No sync access",
      email: "no-sync@example.com",
      password: "employee-password",
      businessAccess: [],
      permissions: [],
    }),
  );
  expectOk(
    await denied.post("/api/auth/login").send({
      email: deniedUser.email,
      password: "employee-password",
    }),
  );
  assert.equal((await denied.get("/api/delivery-sync/status")).status, 403);
});

const abexIds = {
  city: "10f10000-0000-4000-8000-000000000001",
  district: "10f10000-0000-4000-8000-000000000002",
  hub: "10f10000-0000-4000-8000-000000000003",
  product: "10f10000-0000-4000-8000-000000000004",
  parcel: "10f10000-0000-4000-8000-000000000005",
  workflow: "10f10000-0000-4000-8000-000000000006",
  preparing: "10f10000-0000-4000-8000-000000000007",
  ready: "10f10000-0000-4000-8000-000000000008",
  returning: "10f10000-0000-4000-8000-000000000009",
  delivered: "10f10000-0000-4000-8000-000000000010",
  unknown: "10f10000-0000-4000-8000-000000000011",
};
const abexCredentials = {
  apiKey: "test-abex-api-secret",
  tenantId: "test-abex-tenant",
};
const abexTracking = "TMS-TRACKING-1";
const abexTime = (minute) =>
  new Date(Date.UTC(2026, 9, 1, 10, minute)).toISOString();
const abexPage = (items, criteria) => ({
  status: 200,
  data: {
    items,
    pageNumber: criteria.pageNumber,
    pageSize: criteria.pageSize,
    totalCount: items.length,
    totalPages: 1,
    hasPrevious: false,
    hasNext: false,
  },
});
const abexHub = (id, name, extra = {}) => ({
  id,
  name,
  type: "agency",
  isPickupPoint: true,
  isVisible: true,
  isReturnCenter: false,
  address: {
    cityTerritoryId: abexIds.city,
    districtTerritoryId: abexIds.district,
    city: "Alger",
    district: "Alger Centre",
  },
  ...extra,
});
const abexHttpError = (status) =>
  Object.assign(new Error(abexCredentials.apiKey), {
    response: { status, data: { detail: abexCredentials.apiKey } },
  });
const abexTimeout = () =>
  Object.assign(new Error(abexCredentials.apiKey), { code: "ECONNABORTED" });

async function abexFixture(
  t,
  { credentials = true, canReady = true, useConfiguredTerritory = true } = {},
) {
  const previous = {
    DELIVERY_CREDENTIALS_ENCRYPTION_KEY:
      process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY,
    ABEX_WRITES_ENABLED: process.env.ABEX_WRITES_ENABLED,
  };
  process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY = "b8".repeat(32);
  process.env.ABEX_WRITES_ENABLED = "true";
  const states = [
    {
      workflowId: abexIds.workflow,
      stateId: abexIds.preparing,
      status: "PREPARING",
    },
    {
      workflowId: abexIds.workflow,
      stateId: abexIds.ready,
      status: "READY_TO_SHIP",
    },
    {
      workflowId: abexIds.workflow,
      stateId: abexIds.returning,
      status: "RETURNING",
    },
    {
      workflowId: abexIds.workflow,
      stateId: abexIds.delivered,
      status: "DELIVERED",
    },
  ];
  const agency = expectOk(
    await apiAgent.post("/api/delivery-agencies").send({
      code: "ABEX_TEST",
      name: "ABEX contract test",
      businesses: ["LOGIX", "TAMQO"],
      integrationType: "API",
      apiProvider: "ABEX",
      config: {
        abex: {
          destinations: useConfiguredTerritory
            ? [
                {
                  wilayaId: String(wilaya._id),
                  commune: "Alger Centre",
                  cityTerritoryId: abexIds.city,
                  districtTerritoryId: abexIds.district,
                  hubId: abexIds.hub,
                },
              ]
            : [],
          products: { [String(product._id)]: abexIds.product },
          states,
        },
      },
      ...(credentials ? { credentials: abexCredentials } : {}),
    }),
  );
  t.after(async () => {
    await DeliveryAgency.deleteOne({ _id: agency._id });
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const fixture = {
    agency,
    input: input("PARTNERSHIP", {
      delivery: { agencyId: agency._id, type: "STOP_DESK", exchange: false },
      deliveryCharged: 500,
      payment: { method: "MIXED", amountPaidOnline: 1000 },
    }),
    requests: [],
    // Hub catalog reads are recorded apart from `requests`, whose exact
    // sequence the parcel tests assert on.
    hubRequests: [],
    hubs: [abexHub(abexIds.hub, "Agence Alger Centre")],
    stateId: abexIds.preparing,
    time: abexTime(1),
    tracking: abexTracking,
    parcelId: abexIds.parcel,
  };
  clearAbexCatalogCache();
  const parcel = () => ({
    id: fixture.parcelId,
    trackingNumber: fixture.tracking,
    externalId: fixture.referenceOverride ?? fixture.externalId,
    tenantId: abexCredentials.tenantId,
    amount: fixture.amountOverride ?? fixture.amount,
    state: { id: fixture.stateId, name: fixture.stateName || "ABEX state" },
    lastStateUpdateAt: fixture.time,
    createdAt: abexTime(0),
  });
  const axiosCreate = axios.create;
  t.mock.method(axios, "create", (config) => {
    if (config.baseURL !== "https://app.abex.clawdyatms.app")
      return axiosCreate(config);
    assert.equal(config.maxRedirects, 0);
    assert.equal(config.allowAbsoluteUrls, false);
    return {
      defaults: config,
      request: async (req) => {
        if (req.url === "/api/v1/hubs/search") {
          assert.equal(req.method, "POST");
          assert.equal(req.headers["X-Api-Key"], abexCredentials.apiKey);
          assert.equal(req.headers["X-Tenant"], abexCredentials.tenantId);
          fixture.hubRequests.push(req);
          if (fixture.onHubs) await fixture.onHubs(req);
          return abexPage(fixture.hubs, req.data);
        }
        fixture.requests.push(req);
        assert.equal(req.headers["X-Api-Key"], abexCredentials.apiKey);
        assert.equal(req.headers["X-Tenant"], abexCredentials.tenantId);
        assert.equal(req.headers.token, undefined);
        assert.equal(req.headers.key, undefined);
        if (fixture.rejectAuth) throw abexHttpError(401);
        if (req.url === "/api/v1/territories/search") {
          const filter = req.data.advancedFilter;
          if (fixture.onTerritories) await fixture.onTerritories(filter);
          assert.equal(filter.operator, "eq");
          if (filter.field === "code") {
            assert.equal(filter.value, 16);
            return abexPage(
              [
                {
                  id: abexIds.unknown,
                  code: 16,
                  level: "commune",
                  name: "Reggane",
                  parentId: abexIds.hub,
                },
                {
                  id: abexIds.city,
                  code: 16,
                  level: "wilaya",
                  name: "Alger",
                  parentId: null,
                },
              ],
              req.data,
            );
          }
          assert.deepEqual(filter, {
            field: "parentId",
            operator: "eq",
            value: abexIds.city,
          });
          return abexPage(
            [
              {
                id: abexIds.district,
                name: "Alger Centre",
                nameArabic: "الجزائر الوسطى",
                level: "commune",
                parentId: abexIds.city,
                delivery: { hasHomeDelivery: true, hasPickupPoint: true },
              },
              {
                id: abexIds.unknown,
                name: "Foreign commune",
                level: "commune",
                parentId: abexIds.hub,
                delivery: { hasHomeDelivery: true, hasPickupPoint: true },
              },
            ],
            req.data,
          );
        }
        if (req.url === "/api/v1/parcels" && req.method === "POST") {
          fixture.externalId = req.data.externalId;
          fixture.amount = req.data.amount;
          if (fixture.onCreate) await fixture.onCreate(req);
          return fixture.createResponse ?? {
            status: 201,
            data: {
              id: fixture.parcelId,
              trackingNumber: fixture.tracking,
              externalId: fixture.externalId,
              amount: req.data.amount,
            },
          };
        }
        if (req.url === "/api/v1/parcels/search") {
          if (req.data.keyword) {
            assert.equal(req.data.keyword, fixture.externalId);
            if (fixture.parcelAbsent) return abexPage([], req.data);
            return abexPage(
              [{ ...parcel(), externalId: "unrelated-order" }, parcel()],
              req.data,
            );
          }
          if (fixture.invalidRead)
            return { status: 200, data: { authenticated: true } };
          return abexPage([], req.data);
        }
        if (req.url === "/api/v1/delivery-pricing/rates") {
          assert.equal(req.method, "GET");
          return {
            status: 200,
            data: {
              rates: [
                {
                  toTerritoryId: abexIds.city,
                  toTerritoryName: "Alger",
                  deliveryPrices: [{ deliveryType: "home", price: 600 }],
                },
              ],
            },
          };
        }
        if (req.url === "/api/v1/workflows/search") {
          return abexPage(
            [
              {
                id: abexIds.workflow,
                states: states.map(({ stateId }) => ({
                  id: stateId,
                  requirements: [],
                  transitions:
                    canReady && stateId === abexIds.preparing
                      ? [
                          {
                            fromStateId: abexIds.preparing,
                            toStateId: abexIds.ready,
                          },
                        ]
                      : [],
                })),
              },
            ],
            req.data,
          );
        }
        if (
          req.method === "PATCH" &&
          req.url === `/api/v1/parcels/${abexIds.parcel}/state`
        ) {
          assert.deepEqual(req.data, {
            parcelId: abexIds.parcel,
            newStateId: abexIds.ready,
          });
          if (fixture.onReady) await fixture.onReady();
          else {
            fixture.stateId = abexIds.ready;
            fixture.time = abexTime(2);
          }
          return {
            status: 200,
            data: { parcelId: abexIds.parcel, newStateId: abexIds.ready },
          };
        }
        assert.equal(req.url, `/api/v1/parcels/${fixture.requestedTracking ?? abexTracking}`);
        assert.equal(req.method, "GET");
        return { status: 200, data: parcel() };
      },
    };
  });
  return fixture;
}

test("ABEX connection test validates scoped access and keeps credentials write-only", async (t) => {
  const f = await abexFixture(t, { credentials: false });
  const base = `/api/delivery-agencies/${f.agency._id}`;
  const missing = await apiAgent.post(base + "/test");
  assert.equal(missing.body.error.code, "DELIVERY_NOT_CONFIGURED");
  assert.equal(f.requests.length, 0);

  assert.equal(
    (
      await apiAgent.patch(base).send({
        credentials: { token: "old-token", key: "old-key" },
      })
    ).status,
    400,
  );
  const updated = expectOk(
    await apiAgent.patch(base).send({ credentials: abexCredentials }),
  );
  assert.equal(updated.credentialsConfigured, true);
  assert.equal("encryptedCredentials" in updated, false);
  const stored = await DeliveryAgency.findById(f.agency._id).select(
    "+encryptedCredentials",
  );
  assert.ok(stored.encryptedCredentials);
  assert.equal(
    stored.encryptedCredentials.includes(abexCredentials.apiKey),
    false,
  );
  assert.equal(expectOk(await apiAgent.post(base + "/test")).provider, "ABEX");
  f.invalidRead = true;
  assert.equal(
    (await apiAgent.post(base + "/test")).body.error.code,
    "ABEX_INVALID_RESPONSE",
  );

  f.rejectAuth = true;
  const invalid = await apiAgent.post(base + "/test");
  assert.equal(invalid.body.error.code, "ABEX_AUTHENTICATION");
  assert.equal(
    JSON.stringify(invalid.body).includes(abexCredentials.apiKey),
    false,
  );
  assert.equal(
    JSON.stringify(expectOk(await apiAgent.get(base))).includes(
      abexCredentials.tenantId,
    ),
    false,
  );
});

test("ABEX rate lookup returns effective prices and preserves manually configured rates", async (t) => {
  const f = await abexFixture(t);
  const rate = await DeliveryRate.create({
    agencyId: f.agency._id,
    wilayaId: wilaya._id,
    homePrice: 500,
    deskPrice: 400,
  });
  t.after(() => DeliveryRate.deleteOne({ _id: rate._id }));
  const base = `/api/delivery-agencies/${f.agency._id}`;
  const rates = expectOk(await apiAgent.get(base + "/provider-rates"));
  assert.equal(rates[0].territoryId, abexIds.city);
  assert.equal(rates[0].prices[0].price, 600);
  assert.equal((await DeliveryRate.findById(rate._id)).homePrice, 500);
});

test("ABEX paused writes and missing mappings leave saved orders safe to retry", async (t) => {
  const f = await abexFixture(t);
  process.env.ABEX_WRITES_ENABLED = "false";
  const paused = expectOk(await apiAgent.post("/api/orders").send(f.input));
  assert.match(paused.shipment.lastError, /writes are disabled/);
  assert.equal(paused.shipment.creationAttemptedAt, undefined);
  assert.equal(f.requests.length, 0);
  process.env.ABEX_WRITES_ENABLED = "true";
  const unmapped = expectOk(
    await apiAgent.post("/api/orders").send({
      ...f.input,
      location: { ...f.input.location, commune: "Foreign commune" },
    }),
  );
  assert.match(
    unmapped.shipment.lastError,
    /could not verify "Foreign commune" in Alger/,
  );
  assert.equal(unmapped.shipment.creationAttemptedAt, undefined);
  assert.deepEqual(
    f.requests.map((req) => req.url),
    ["/api/v1/territories/search", "/api/v1/territories/search"],
  );
  const linked = expectOk(
    await apiAgent.post(`/api/orders/${paused._id}/shipment`),
  );
  assert.equal(linked.tracking, abexTracking);
  assert.equal(
    f.requests.filter((req) => req.url === "/api/v1/parcels").length,
    1,
  );
});

test("ABEX uses the selected wilaya's live commune IDs without a configured destination", async (t) => {
  const f = await abexFixture(t, { useConfiguredTerritory: false });
  const options = expectOk(
    await apiAgent
      .get(`/api/delivery-agencies/${f.agency._id}/communes`)
      .query({ wilayaId: String(wilaya._id), deliveryType: "HOME" }),
  );
  assert.deepEqual(options.communes, [
    { name: "Alger Centre", nameArabic: "الجزائر الوسطى" },
  ]);

  f.onCreate = ({ data }) => {
    assert.equal(data.deliveryAddress.cityTerritoryId, abexIds.city);
    assert.equal(data.deliveryAddress.districtTerritoryId, abexIds.district);
  };
  const created = expectOk(
    await apiAgent.post("/api/orders").send({
      ...f.input,
      location: { ...f.input.location, commune: "الجزائر الوسطى" },
      delivery: { ...f.input.delivery, type: "HOME" },
    }),
  );
  assert.equal(created.shipment.tracking, abexTracking);
  assert.deepEqual(
    f.requests.map((req) => req.url),
    [
      "/api/v1/territories/search",
      "/api/v1/territories/search",
      "/api/v1/parcels",
    ],
  );
});

test("ABEX refuses to reserve creation when the address changes during catalog lookup", async (t) => {
  const f = await abexFixture(t, { useConfiguredTerritory: false });
  f.onTerritories = async (filter) => {
    if (filter.field !== "parentId") return;
    const pending = await Order.findOne({ "delivery.agencyId": f.agency._id });
    assert.ok(pending);
    await Order.updateOne(
      { _id: pending._id },
      {
        $set: { "location.commune": "Edited commune" },
        $inc: { revision: 1 },
      },
    );
  };
  const result = expectOk(
    await apiAgent.post("/api/orders").send({
      ...f.input,
      delivery: { ...f.input.delivery, type: "HOME" },
    }),
  );
  assert.match(
    result.shipmentSync.error,
    /order changed during ABEX address validation/,
  );
  assert.equal(result.shipment, null);
  assert.equal(
    f.requests.some((req) => req.url === "/api/v1/parcels"),
    false,
  );
  assert.equal(
    (await Order.findById(result._id)).location.commune,
    "Edited commune",
  );
});

test("ABEX saves the order before one parcel create and uses the outstanding COD amount", async (t) => {
  const f = await abexFixture(t);
  f.input.customer.phoneB = "0770 12 34 56";
  let releaseCreate;
  const held = new Promise((resolve) => {
    releaseCreate = resolve;
  });
  let enteredCreate;
  const started = new Promise((resolve) => {
    enteredCreate = resolve;
  });
  f.onCreate = async ({ data }) => {
    const saved = await Order.findOne({ orderNumber: data.externalId });
    enteredCreate(saved);
    await held;
    assert.equal(data.amount, saved.payment.amountToCollect);
    assert.equal(data.amount, saved.totalOrderValue - 1000);
    assert.equal(data.deliveryType, "pickup-point");
    assert.equal(data.hubId, abexIds.hub);
    assert.equal(data.deliveryAddress.cityTerritoryId, abexIds.city);
    assert.equal(data.deliveryAddress.districtTerritoryId, abexIds.district);
    assert.equal(data.orderedProducts.length, 1);
    assert.equal(data.orderedProducts[0].productId, abexIds.product);
    assert.equal(data.orderedProducts[0].stockType, "local");
    assert.deepEqual(data.customer.phone, {
      number1: saved.customer.normalizedPhone,
      number2: "+213770123456",
    });
    assert.equal("Colis" in data, false);
  };
  const creating = apiAgent.post("/api/orders").send(f.input).then(expectOk);
  try {
    const saved = await started;
    assert.ok(saved);
    assert.equal(
      (await apiAgent.post(`/api/orders/${saved._id}/shipment`)).status,
      409,
    );
  } finally {
    releaseCreate();
  }
  const created = await creating;
  const shipment = await Shipment.findOne({ orderId: created._id });
  assert.equal(shipment.provider, "ABEX");
  assert.equal(shipment.providerParcelId, abexIds.parcel);
  assert.equal(shipment.tracking, abexTracking);
  assert.equal(shipment.uncertain, false);
  assert.equal(created.shipmentSync.success, true);
  assert.equal(f.requests.length, 1);

  const rotation = await apiAgent
    .patch(`/api/delivery-agencies/${f.agency._id}`)
    .send({
      credentials: { ...abexCredentials, tenantId: "different-tenant" },
    });
  assert.equal(rotation.status, 409);
});

test("ABEX retries a reconciled rejection with manual parcel contents", async (t) => {
  const f = await abexFixture(t);
  process.env.ABEX_WRITES_ENABLED = "false";
  const order = expectOk(
    await apiAgent.post("/api/orders").send({
      ...f.input,
      items: [
        ...f.input.items,
        {
          business: "LOGIX",
          catalogItemId: String(stand._id),
          quantity: 3,
          specifications: "Matte finish",
        },
      ],
    }),
  );
  assert.equal(order.shipment.creationAttemptedAt, undefined);
  await Shipment.updateOne(
    { _id: order.shipment._id },
    {
      creationAttemptedAt: new Date(),
      syncStatus: "PENDING",
      uncertain: true,
      lastError: "ABEX rejected the parcel data. Review parcel contents.",
      sanitizedProviderData: {
        creation: {
          status: 400,
          code: "ABEX_VALIDATION",
          fields: ["parcel contents"],
        },
        reconciliation: { result: "NOT_FOUND" },
      },
    },
  );
  expectOk(
    await apiAgent
      .post(`/api/orders/${order._id}/shipment/reconcile`)
      .send({ absentConfirmed: true }),
  );
  assert.equal(f.requests.length, 0);
  process.env.ABEX_WRITES_ENABLED = "true";
  const shipment = expectOk(
    await apiAgent.post(`/api/orders/${order._id}/shipment`),
  );
  assert.equal(shipment._id, order.shipment._id);
  assert.equal(shipment.tracking, abexTracking);
  assert.equal(f.requests.length, 1);
  const { data } = f.requests[0];
  assert.deepEqual(data.orderedProducts, [
    { productName: product.name, quantity: 2, unitPrice: 0, stockType: "none" },
    { productName: stand.name, quantity: 3, unitPrice: 0, stockType: "none" },
  ]);
  assert.equal(data.amount, order.payment.amountToCollect);
  assert.ok(data.description.includes(`${stand.name} · Matte finish`));
});

test("ABEX verifies an incomplete create response without sending another create", async (t) => {
  const f = await abexFixture(t);
  f.createResponse = { status: 201, data: { trackingNumber: abexTracking } };
  const linked = expectOk(await apiAgent.post("/api/orders").send(f.input));
  assert.equal(linked.shipment.tracking, abexTracking);
  assert.equal(linked.shipment.providerParcelId, abexIds.parcel);
  assert.equal(linked.shipment.providerAccepted, true);
  assert.equal(linked.shipment.uncertain, false);
  assert.deepEqual(f.requests.slice(0, 3).map(({ url }) => url), [
    "/api/v1/parcels",
    "/api/v1/parcels/search",
    `/api/v1/parcels/${abexTracking}`,
  ]);

  f.parcelId = abexIds.unknown;
  f.tracking = "ABEX-SECOND-ORDER";
  f.requestedTracking = f.tracking;
  f.createResponse = { status: 200, data: null };
  f.parcelAbsent = true;
  const order = expectOk(await apiAgent.post("/api/orders").send(f.input));
  const stored = await Shipment.findById(order.shipment._id).lean();
  assert.equal(stored.syncStatus, "PENDING");
  assert.equal(stored.uncertain, true);
  assert.equal(stored.tracking, undefined);
  assert.deepEqual(stored.sanitizedProviderData, {
    creation: { status: 200, code: "ABEX_INVALID_RESPONSE" },
    reconciliation: { result: "NOT_FOUND" },
  });

  const route = `/api/orders/${order._id}/shipment/refresh`;
  f.parcelAbsent = false;
  f.amountOverride = order.payment.amountToCollect + 1;
  const mismatched = expectOk(await apiAgent.post(route));
  assert.equal(mismatched.uncertain, true);
  assert.match(mismatched.lastError, /collection amount/);
  assert.equal(mismatched.tracking, undefined);

  f.amountOverride = undefined;
  const verified = expectOk(await apiAgent.post(route));
  assert.equal(verified.tracking, f.tracking);
  assert.equal(verified.uncertain, false);
  assert.equal(
    f.requests.filter(({ url }) => url === "/api/v1/parcels").length,
    2,
  );
});

test("ABEX retains safe validation fields through reconciliation without repeating the write", async (t) => {
  const f = await abexFixture(t);
  f.parcelAbsent = true;
  f.onCreate = () => {
    const error = abexHttpError(400);
    error.response.data = {
      detail: abexCredentials.apiKey,
      errors: [
        {
          description: `The stock type is invalid for ${abexCredentials.apiKey}`,
        },
        {
          propertyName: "$.customer.phone.number1",
          description: `Invalid value ${f.input.customer.phoneA}`,
        },
      ],
    };
    throw error;
  };
  const order = expectOk(await apiAgent.post("/api/orders").send(f.input));
  assert.match(order.shipment.lastError, /Review stock type, primary phone/);
  const refreshed = expectOk(
    await apiAgent.post(`/api/orders/${order._id}/shipment/refresh`),
  );
  assert.equal(refreshed.uncertain, true);
  assert.equal(refreshed.lastError, order.shipment.lastError);
  assert.deepEqual(refreshed.sanitizedProviderData, {
    creation: {
      status: 400,
      code: "ABEX_VALIDATION",
      fields: ["stock type", "primary phone"],
    },
    reconciliation: { result: "NOT_FOUND" },
  });
  assert.equal(
    JSON.stringify(refreshed).includes(abexCredentials.apiKey),
    false,
  );
  assert.equal(
    JSON.stringify(refreshed.sanitizedProviderData).includes(
      f.input.customer.phoneA,
    ),
    false,
  );
  assert.equal(
    f.requests.filter((req) => req.url === "/api/v1/parcels").length,
    1,
  );
});

test("ABEX validation errors and timeouts preserve orders and reconciliation never repeats creation", async (t) => {
  const f = await abexFixture(t);
  for (const outcome of [422, "timeout", 409]) {
    f.tracking = abexTracking;
    f.onCreate = () => {
      throw outcome === "timeout" ? abexTimeout() : abexHttpError(outcome);
    };
    const created = expectOk(await apiAgent.post("/api/orders").send(f.input));
    const order = await Order.findById(created._id);
    assert.ok(order);
    const before = await Shipment.findOne({ orderId: order._id });
    if (outcome === 409) {
      assert.equal(before.tracking, abexTracking);
    } else {
      assert.equal(before.uncertain, true);
      assert.equal(before.tracking, undefined);
      assert.equal(
        JSON.stringify(created).includes(abexCredentials.apiKey),
        false,
      );
      const refreshed = expectOk(
        await apiAgent.post(`/api/orders/${order._id}/shipment/refresh`),
      );
      assert.equal(refreshed.tracking, abexTracking);
      assert.equal(refreshed.providerParcelId, abexIds.parcel);
      assert.equal(refreshed.uncertain, false);
    }
    await Shipment.deleteOne({ orderId: order._id });
  }
  f.tracking = null;
  f.onCreate = undefined;
  const acknowledged = expectOk(
    await apiAgent.post("/api/orders").send(f.input),
  );
  assert.equal(acknowledged.shipment.providerParcelId, abexIds.parcel);
  assert.equal(acknowledged.shipment.tracking, undefined);
  assert.equal(
    (
      await apiAgent
        .post(`/api/orders/${acknowledged._id}/shipment/reconcile`)
        .send({ absentConfirmed: true })
    ).status,
    409,
  );
  assert.equal(
    f.requests.filter((req) => req.url === "/api/v1/parcels").length,
    4,
  );
  assert.equal(
    f.requests.filter((req) => req.url === "/api/v1/parcels/search").length,
    3,
  );
});

test("ABEX rate-limited creation is released for retry instead of waiting for verification", async (t) => {
  const f = await abexFixture(t);
  const creates = () =>
    f.requests.filter((req) => req.url === "/api/v1/parcels").length;
  f.tracking = abexTracking;
  f.onCreate = () => {
    throw abexHttpError(429);
  };
  const created = expectOk(await apiAgent.post("/api/orders").send(f.input));
  const limited = await Shipment.findOne({ orderId: created._id });
  assert.equal(limited.uncertain, false);
  assert.equal(limited.creationAttemptedAt, undefined);
  assert.equal(limited.syncStatus, "ERROR");
  assert.equal(limited.lastErrorInfo.code, "ABEX_RATE_LIMIT");
  assert.equal(creates(), 1);
  // Once the quota resets the same shipment is created normally.
  f.onCreate = undefined;
  // A new client must not bypass the shared provider cooldown.
  const paused = await apiAgent.post(`/api/orders/${created._id}/shipment`);
  assert.equal(paused.body.error.code, "ABEX_RATE_LIMIT");
  assert.equal(creates(), 1);
  await AbexApiTraffic.updateMany({}, { cooldownUntil: new Date(0) });
  const retried = expectOk(
    await apiAgent.post(`/api/orders/${created._id}/shipment`),
  );
  assert.equal(retried._id, String(limited._id));
  assert.equal(retried.tracking, abexTracking);
  assert.equal(creates(), 2);
  await Shipment.deleteOne({ orderId: created._id });

  // A shipment left stuck by an earlier release is freed by Refresh tracking
  // after ABEX confirms no parcel exists, without sending a create.
  f.onCreate = () => {
    throw abexHttpError(429);
  };
  const stuckOrder = expectOk(
    await apiAgent.post("/api/orders").send(f.input),
  );
  f.onCreate = undefined;
  f.parcelAbsent = true;
  await AbexApiTraffic.updateMany({}, { cooldownUntil: new Date(0) });
  await Shipment.updateOne(
    { orderId: stuckOrder._id },
    {
      $set: {
        creationAttemptedAt: new Date(),
        syncStatus: "PENDING",
        uncertain: true,
        providerAccepted: false,
        lastError:
          "Shipment awaiting verification. Parcel existence could not be confirmed.",
        sanitizedProviderData: {
          creation: { status: 429, code: "ABEX_RATE_LIMIT" },
          reconciliation: { result: "NOT_FOUND" },
        },
      },
    },
  );
  const before = creates();
  const released = expectOk(
    await apiAgent.post(`/api/orders/${stuckOrder._id}/shipment/refresh`),
  );
  assert.equal(released.uncertain, false);
  assert.equal(released.creationAttemptedAt, undefined);
  assert.equal(released.syncStatus, "ERROR");
  assert.match(released.lastError, /No ABEX parcel exists/);
  assert.equal(creates(), before);
  f.parcelAbsent = false;
  const recreated = expectOk(
    await apiAgent.post(`/api/orders/${stuckOrder._id}/shipment`),
  );
  assert.equal(recreated.tracking, abexTracking);
  assert.equal(creates(), before + 1);
});

test("ABEX polling validates parcel identity and protects production, event ordering, and finance", async (t) => {
  const f = await abexFixture(t);
  const created = expectOk(await apiAgent.post("/api/orders").send(f.input));
  const route = `/api/orders/${created._id}/shipment/refresh`;
  expectOk(await apiAgent.post(route));
  assert.equal((await Order.findById(created._id)).status, "PREPARING");

  f.tracking = "WRONG-TRACKING";
  assert.equal(
    (await apiAgent.post(route)).body.error.code,
    "ABEX_IDENTITY_MISMATCH",
  );
  f.tracking = abexTracking;
  f.referenceOverride = "DIFFERENT-ORDER";
  assert.equal(
    (await apiAgent.post(route)).body.error.code,
    "ABEX_IDENTITY_MISMATCH",
  );
  f.referenceOverride = undefined;
  f.stateId = abexIds.delivered;
  f.time = abexTime(3);
  assert.match(
    expectOk(await apiAgent.post(route)).lastError,
    /before CRM production readiness/,
  );

  await Order.updateOne(
    { _id: created._id },
    { status: "SHIPPED", "tracking.stage": "READY_TO_SHIP" },
  );
  f.stateId = abexIds.returning;
  f.time = abexTime(4);
  expectOk(await apiAgent.post(route));
  expectOk(await apiAgent.post(route));
  assert.equal((await Order.findById(created._id)).status, "RETURNING");
  const fees = await Expense.find({
    sourceOrderId: created._id,
    systemGenerated: true,
  });
  assert.equal(
    fees.reduce((total, fee) => total + fee.amount, 0),
    150,
  );
  assert.equal(
    await OrderEvent.countDocuments({
      orderId: created._id,
      type: "ORDER_RETURNING",
    }),
    1,
  );

  f.stateId = abexIds.unknown;
  f.stateName = "Supprimée";
  f.time = abexTime(5);
  const batch = await deliveryService.syncBatch();
  assert.equal(batch.unknownStatuses, 1);
  const unknown = await Shipment.findOne({ orderId: created._id });
  assert.equal(unknown.providerStatus, "Supprimée");
  assert.equal(unknown.status, "RETURNING");
  assert.equal(unknown.providerStatusMapped, false);
  assert.equal((await Order.findById(created._id)).deletedAt, undefined);

  f.stateId = abexIds.delivered;
  f.time = abexTime(3);
  assert.match(expectOk(await apiAgent.post(route)).lastError, /Stale/);
  f.time = abexTime(6);
  expectOk(await apiAgent.post(route));
  const delivered = await Order.findById(created._id);
  assert.equal(delivered.status, "DELIVERED");
  assert.equal(delivered.payment.amountCollected, 0);
  assert.equal(
    await Expense.countDocuments({
      sourceOrderId: created._id,
      systemGenerated: true,
    }),
    0,
  );
  f.stateId = abexIds.returning;
  f.time = abexTime(7);
  assert.equal(expectOk(await apiAgent.post(route)).syncStatus, "ERROR");
  assert.equal((await Order.findById(created._id)).status, "DELIVERED");
});

test("ABEX readiness verifies production gates and reconciles a timeout without repeating PATCH", async (t) => {
  const f = await abexFixture(t);
  const created = expectOk(await apiAgent.post("/api/orders").send(f.input));
  const orderRoute = `/api/orders/${created._id}/shipment`;
  expectOk(await apiAgent.post(orderRoute + "/refresh"));
  const patches = () =>
    f.requests.filter((req) => req.method === "PATCH").length;
  const ready = async () => {
    const current = await Order.findById(created._id);
    return apiAgent
      .post(orderRoute + "/ready")
      .send({ expectedRevision: current.revision });
  };
  assert.equal((await ready()).status, 409);
  await Order.updateOne(
    { _id: created._id },
    { "tracking.stage": "AT_PRODUCTION", "tracking.blockingIssues": 1 },
  );
  assert.equal((await ready()).status, 409);
  assert.equal(patches(), 0);
  await Order.updateOne({ _id: created._id }, { "tracking.blockingIssues": 0 });
  f.onReady = async () => {
    const pending = await Shipment.findOne({ orderId: created._id });
    const current = await Order.findById(created._id);
    assert.equal(pending.pendingReadinessStateId, abexIds.ready);
    assert.equal(current.tracking.stage, "AT_PRODUCTION");
    assert.equal(
      (
        await apiAgent
          .patch(`/api/orders/${created._id}`)
          .send({ ...f.input, revision: current.revision })
      ).status,
      409,
    );
    throw abexTimeout();
  };
  assert.equal((await ready()).body.error.code, "ABEX_TIMEOUT");
  assert.equal(
    (await Order.findById(created._id)).tracking.stage,
    "AT_PRODUCTION",
  );
  assert.equal((await ready()).status, 409);
  assert.equal(patches(), 1);

  f.stateId = abexIds.ready;
  f.time = abexTime(2);
  const reconciled = expectOk(await apiAgent.post(orderRoute + "/refresh"));
  assert.equal(reconciled.uncertain, false);
  assert.equal((await Order.findById(created._id)).status, "PREPARING");
  expectOk(await ready());
  const saved = await Order.findById(created._id);
  assert.equal(saved.status, "READY_TO_SHIP");
  assert.equal(saved.tracking.stage, "READY_TO_SHIP");
  assert.equal(patches(), 1);
});

test("ABEX readiness rejects a workflow without the configured transition before sending a write", async (t) => {
  const f = await abexFixture(t, { canReady: false });
  const created = expectOk(await apiAgent.post("/api/orders").send(f.input));
  const route = `/api/orders/${created._id}/shipment`;
  expectOk(await apiAgent.post(route + "/refresh"));
  await Order.updateOne(
    { _id: created._id },
    { "tracking.stage": "AT_PRODUCTION" },
  );
  const response = await apiAgent.post(route + "/ready");
  assert.equal(response.status, 409);
  assert.match(
    response.body.error.message,
    /does not expose a verified readiness transition/,
  );
  assert.equal(f.requests.filter((req) => req.method === "PATCH").length, 0);
  assert.equal(
    (await Order.findById(created._id)).tracking.stage,
    "AT_PRODUCTION",
  );
});

test("ABEX readiness commits only after readback confirms the same parcel and target", async (t) => {
  const f = await abexFixture(t);
  const created = expectOk(await apiAgent.post("/api/orders").send(f.input));
  const route = `/api/orders/${created._id}/shipment`;
  expectOk(await apiAgent.post(route + "/refresh"));
  await Order.updateOne(
    { _id: created._id },
    { "tracking.stage": "AT_PRODUCTION" },
  );
  const confirmed = expectOk(await apiAgent.post(route + "/ready"));
  assert.equal(confirmed.providerStateId, abexIds.ready);
  assert.equal(confirmed.status, "READY_TO_SHIP");
  assert.equal(confirmed.pendingReadinessStateId, undefined);
  assert.equal(
    (await Order.findById(created._id)).tracking.stage,
    "READY_TO_SHIP",
  );
  assert.equal(f.requests.filter((req) => req.method === "PATCH").length, 1);
});

test("ABEX home delivery is never blocked by pickup-hub validation", async (t) => {
  const f = await abexFixture(t, { useConfiguredTerritory: false });
  // No pickup office exists anywhere and the hub catalog is failing.
  f.hubs = [];
  f.onHubs = () => {
    throw abexHttpError(500);
  };
  f.onCreate = ({ data }) => {
    assert.equal(data.deliveryType, "home");
    assert.equal("hubId" in data, false);
  };
  const created = expectOk(
    await apiAgent.post("/api/orders").send({
      ...f.input,
      delivery: { ...f.input.delivery, type: "HOME", pickupHubId: abexIds.hub },
    }),
  );
  assert.equal(created.shipment.tracking, abexTracking);
  assert.equal(created.shipmentSync.success, true);
  assert.equal(f.hubRequests.length, 0);
  // A pickup office is meaningless on a home order and is not stored.
  assert.equal(created.delivery.pickupHubId, undefined);
  // Repeating the request returns the linked parcel without another create.
  const again = expectOk(
    await apiAgent.post(`/api/orders/${created._id}/shipment`),
  );
  assert.equal(again.tracking, abexTracking);
  assert.equal(
    f.requests.filter((req) => req.url === "/api/v1/parcels").length,
    1,
  );
});

test("ABEX stop-desk orders resolve a verified pickup hub or explain what to do", async (t) => {
  const f = await abexFixture(t, { useConfiguredTerritory: false });
  const base = `/api/delivery-agencies/${f.agency._id}`;
  const hubQuery = { wilayaId: String(wilaya._id), commune: "Alger Centre" };
  const second = "10f10000-0000-4000-8000-000000000021";

  // 1. No compatible office: the order is saved, nothing is sent to ABEX.
  f.hubs = [abexHub(abexIds.unknown, "Centre de tri", { isPickupPoint: false })];
  const blocked = expectOk(await apiAgent.post("/api/orders").send(f.input));
  assert.equal(blocked.shipmentSync.success, false);
  assert.equal(blocked.shipmentSync.errorInfo.code, "ABEX_HUB_REQUIRED");
  assert.equal(blocked.shipment.syncStatus, "ERROR");
  assert.equal(blocked.shipment.creationAttemptedAt, undefined);
  assert.equal(blocked.shipment.lastErrorInfo.field, "pickupHubId");
  assert.equal(blocked.shipment.lastErrorInfo.message, blocked.shipment.lastError);
  const refused = await apiAgent.post(`/api/orders/${blocked._id}/shipment`);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error.code, "ABEX_HUB_REQUIRED");
  assert.equal(refused.body.error.field, "pickupHubId");
  assert.equal(refused.body.error.retryable, false);
  assert.equal(refused.body.error.alternative, "HOME");
  assert.match(refused.body.error.messageAr, /ABEX/);
  assert.equal(refused.body.error.requestId, refused.headers["x-request-id"]);
  assert.equal(
    expectOk(await apiAgent.get(base + "/pickup-hubs").query(hubQuery)).resolution,
    "NONE",
  );
  assert.equal(
    f.requests.some((req) => req.url === "/api/v1/parcels"),
    false,
  );

  // 2. Two offices in the commune: the user must choose.
  clearAbexCatalogCache();
  f.hubs = [abexHub(abexIds.hub, "Agence A"), abexHub(second, "Agence B")];
  const choice = await apiAgent.post(`/api/orders/${blocked._id}/shipment`);
  assert.equal(choice.status, 409);
  assert.equal(choice.body.error.code, "ABEX_HUB_SELECTION_REQUIRED");
  assert.equal(choice.body.error.action, "CHOOSE_PICKUP_HUB");
  const options = expectOk(
    await apiAgent.get(base + "/pickup-hubs").query(hubQuery),
  );
  assert.equal(options.resolution, "CHOICE_REQUIRED");
  assert.deepEqual(
    options.hubs.map(({ id, name, inCommune }) => [id, name, inCommune]),
    [
      [abexIds.hub, "Agence A", true],
      [second, "Agence B", true],
    ],
  );
  assert.equal(
    (await Shipment.findOne({ orderId: blocked._id })).creationAttemptedAt,
    undefined,
  );

  // 3. A chosen office is sent with its ABEX UUID and remembered.
  f.onCreate = ({ data }) => {
    assert.equal(data.deliveryType, "pickup-point");
    assert.equal(data.hubId, second);
  };
  const chosen = expectOk(
    await apiAgent.post("/api/orders").send({
      ...f.input,
      delivery: {
        ...f.input.delivery,
        pickupHubId: second.toUpperCase(),
        pickupHubName: "Agence B",
      },
    }),
  );
  assert.equal(chosen.shipment.tracking, abexTracking);
  assert.equal(chosen.delivery.pickupHubId, second);
  assert.equal(chosen.shipment.pickupHubId, second);
  assert.equal(chosen.shipment.pickupHubName, "Agence B");
  assert.equal(chosen.shipment.lastErrorInfo, undefined);

  // 4. An office that is not eligible is refused before any parcel request.
  const before = f.requests.filter((req) => req.url === "/api/v1/parcels").length;
  const invalid = expectOk(
    await apiAgent.post("/api/orders").send({
      ...f.input,
      delivery: { ...f.input.delivery, pickupHubId: abexIds.unknown },
    }),
  );
  assert.equal(invalid.shipmentSync.errorInfo.code, "ABEX_HUB_INVALID");
  assert.equal(
    f.requests.filter((req) => req.url === "/api/v1/parcels").length,
    before,
  );
  assert.equal(
    (
      await apiAgent.post("/api/orders").send({
        ...f.input,
        delivery: { ...f.input.delivery, pickupHubId: "16" },
      })
    ).status,
    400,
  );
});

test("ABEX mappings are verified against the live catalog when saved and when listed", async (t) => {
  const f = await abexFixture(t, { useConfiguredTerritory: false });
  const base = `/api/delivery-agencies/${f.agency._id}/abex-mappings`;
  const wilayaId = String(wilaya._id);
  const saved = expectOk(
    await apiAgent
      .put(base)
      .send({ wilayaId, commune: "Alger Centre", hubId: abexIds.hub }),
  );
  assert.deepEqual(saved, {
    wilayaId,
    commune: "Alger Centre",
    cityTerritoryId: abexIds.city,
    districtTerritoryId: abexIds.district,
    hubId: abexIds.hub,
  });
  const stored = await DeliveryAgency.findById(f.agency._id).lean();
  assert.deepEqual(stored.config.abex.destinations, [saved]);
  // The other ABEX settings are untouched.
  assert.equal(stored.config.abex.states.length, 4);
  assert.equal(stored.config.abex.products[String(product._id)], abexIds.product);

  const listed = expectOk(await apiAgent.get(base));
  assert.equal(listed.verified, true);
  assert.equal(listed.destinations[0].status, "OK");
  assert.equal(listed.destinations[0].hubName, "Agence Alger Centre");

  // The mapped office is used for a stop-desk parcel.
  f.onCreate = ({ data }) => assert.equal(data.hubId, abexIds.hub);
  const created = expectOk(await apiAgent.post("/api/orders").send(f.input));
  assert.equal(created.shipment.tracking, abexTracking);

  for (const [body, field] of [
    [{ wilayaId, commune: "Foreign commune" }, "commune"],
    [{ wilayaId, commune: "Alger Centre", hubId: abexIds.unknown }, "hubId"],
  ]) {
    const refused = await apiAgent.put(base).send(body);
    assert.equal(refused.status, 422);
    assert.equal(refused.body.error.code, "ABEX_MAPPING_INVALID");
    assert.equal(refused.body.error.field, field);
  }
  assert.equal(
    (
      await apiAgent
        .put(base)
        .send({ wilayaId, commune: "Alger Centre", cityTerritoryId: abexIds.unknown })
    ).status,
    400,
  );

  // The office closes at ABEX: the mapping is flagged and the next parcel is
  // refused with guidance instead of being sent with a dead hub.
  clearAbexCatalogCache();
  f.hubs = [];
  const stale = expectOk(await apiAgent.get(base));
  assert.equal(stale.destinations[0].status, "STALE");
  assert.deepEqual(stale.destinations[0].issues, ["HUB_UNAVAILABLE"]);
  const parcels = f.requests.filter((req) => req.url === "/api/v1/parcels").length;
  const refused = expectOk(await apiAgent.post("/api/orders").send(f.input));
  assert.equal(refused.shipmentSync.errorInfo.code, "ABEX_HUB_MAPPING_STALE");
  assert.equal(
    f.requests.filter((req) => req.url === "/api/v1/parcels").length,
    parcels,
  );

  // When ABEX cannot be reached the saved mappings remain readable.
  f.rejectAuth = true;
  clearAbexCatalogCache();
  f.onHubs = () => {
    throw abexHttpError(401);
  };
  const offline = expectOk(await apiAgent.get(base));
  assert.equal(offline.verified, false);
  assert.equal(offline.verificationError.code, "ABEX_AUTHENTICATION");
  assert.equal(offline.destinations[0].status, "UNVERIFIED");
  f.rejectAuth = false;
  f.onHubs = undefined;

  assert.equal(
    (await apiAgent.delete(base).send({ wilayaId, commune: "alger centre" })).status,
    204,
  );
  assert.equal(
    (await apiAgent.delete(base).send({ wilayaId, commune: "Alger Centre" })).status,
    404,
  );
  assert.deepEqual(
    (await DeliveryAgency.findById(f.agency._id).lean()).config.abex.destinations,
    [],
  );
});

test("ABEX parcel accepted remotely but not saved locally is reconciled without a second create", async (t) => {
  const f = await abexFixture(t);
  const updateOne = Shipment.updateOne.bind(Shipment);
  let outage = true;
  t.mock.method(Shipment, "updateOne", (...args) => {
    // Fail the write that records ABEX's acknowledgement, once.
    if (outage && args[1]?.$set?.providerAccepted === true) {
      outage = false;
      throw new Error("simulated database outage");
    }
    return updateOne(...args);
  });
  const created = expectOk(await apiAgent.post("/api/orders").send(f.input));
  assert.equal(outage, false);
  // The order exists, the attempt is durable, and nothing claims success.
  assert.equal(created.status, "NEW");
  assert.equal(created.shipmentSync.success, false);
  const pending = await Shipment.findOne({ orderId: created._id });
  assert.equal(pending.syncStatus, "PENDING");
  assert.equal(pending.uncertain, true);
  assert.ok(pending.creationAttemptedAt);
  assert.equal(pending.tracking, undefined);
  assert.match(pending.lastError, /local processing is incomplete/);
  // A new create is refused while the outcome is unverified.
  assert.equal(
    f.requests.filter((req) => req.url === "/api/v1/parcels").length,
    1,
  );
  // Verification finds the parcel by the stable order reference and links it.
  const verified = expectOk(
    await apiAgent.post(`/api/orders/${created._id}/shipment/refresh`),
  );
  assert.equal(verified.tracking, abexTracking);
  assert.equal(verified.providerParcelId, abexIds.parcel);
  assert.equal(verified.uncertain, false);
  assert.equal(verified.syncStatus, "SYNCED");
  assert.equal(
    f.requests.filter((req) => req.url === "/api/v1/parcels").length,
    1,
  );
  assert.equal((await Order.findById(created._id)).status, "NEW");
  assert.equal(await Shipment.countDocuments({ orderId: created._id }), 1);
});

test("ABEX cutover preserves agency ID, historical parcels, credentials and prices across repeat runs", async (t) => {
  const legacy = await DeliveryAgency.findOne({ code: "ABEX" }).lean();
  const { apiProvider, capabilities, config: originalConfig } = legacy;
  t.after(() =>
    DeliveryAgency.updateOne(
      { _id: legacy._id },
      {
        $set: {
          apiProvider,
          capabilities,
          config: originalConfig,
          credentialsConfigured: false,
        },
        $unset: {
          encryptedLegacyCredentials: 1,
          legacyTracking: 1,
          legacyBaseUrl: 1,
          encryptedCredentials: 1,
        },
      },
    ),
  );
  const created = expectOk(await apiAgent.post("/api/orders").send(input()));
  const existing = await Shipment.findOneAndUpdate(
    { orderId: created._id },
    {
      tracking: "LEGACY-CUTOVER",
      trackingKey: "LEGACY-CUTOVER",
      provider: "PROCOLIS",
    },
    { new: true },
  );
  const rates = await DeliveryRate.find({ agencyId: legacy._id }).lean();
  const previousKey = process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY;
  process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY = "e9".repeat(32);
  t.after(() => {
    if (previousKey === undefined)
      delete process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY;
    else process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY = previousKey;
  });
  const encrypted = encryptCredentials({
    token: "historic-token",
    key: "historic-key",
  });
  await DeliveryAgency.updateOne(
    { _id: legacy._id },
    {
      encryptedCredentials: encrypted,
      credentialsConfigured: true,
    },
  );
  assert.equal(await cutoverAbexAgency(), true);
  assert.equal(await cutoverAbexAgency(), false);
  await migrate();

  const agency = await DeliveryAgency.findOne({ code: "ABEX" }).select(
    "+encryptedCredentials +encryptedLegacyCredentials",
  );
  assert.equal(String(agency._id), String(legacy._id));
  assert.equal(agency.apiProvider, "ABEX");
  assert.equal(agency.credentialsConfigured, false);
  assert.equal(agency.encryptedLegacyCredentials, encrypted);
  assert.equal(agency.encryptedCredentials, undefined);
  assert.equal(await DeliveryAgency.countDocuments({ code: "ABEX" }), 1);
  assert.deepEqual(
    await DeliveryRate.find({ agencyId: legacy._id }).lean(),
    rates,
  );
  const historical = await Shipment.findById(existing._id);
  assert.equal(historical.provider, "PROCOLIS");
  assert.equal(historical.tracking, "LEGACY-CUTOVER");
  assert.equal(String(historical.agencyId), String(agency._id));
  assert.equal(
    String((await Order.findById(created._id)).delivery.agencyId),
    String(agency._id),
  );
  assert.ok(
    (await providerFor(agency._id, "tracking", historical)) instanceof
      DeliveryClient,
  );
  await assert.rejects(providerFor(agency._id, "readyToShip", historical), {
    code: "LEGACY_SHIPMENT",
  });
  const publicAgency = expectOk(
    await apiAgent.get(`/api/delivery-agencies/${agency._id}`),
  );
  assert.equal("encryptedLegacyCredentials" in publicAgency, false);
});
